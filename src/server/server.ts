// HTTP サーバー（node:http のみ）。
// - 既定では 0.0.0.0 で待ち受ける。外部からの接続は Windows 側で遮る前提
// - DNS rebinding への対策として、Host が localhost のときだけ応じる。POST は Origin も確かめる
// - LLM の処理（/run、/chat、/suggest、/check、/sort、/concept-draft）は結果を返すだけで、原稿に書くのは /apply、/undo、/outline-apply だけ
// - /export は原稿の写しから EPUB・PDF を作り、dataDir に置く。原稿には書かない

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  PROMPTS, STATUSES,
  type ApplyRequest, type ApplyResponse, type Book, type BookCheck, type BooksResponse, type ExportFormat, type NewIssue, type FindingStatus, type RunEvent, type Note, type OutlinePlan, type RunRequest, type Section, type Status,
} from "../shared/types.ts";
import { CONCEPT, OUTLINE, readConcept, TOPICS } from "../shared/notes.ts";
import { locateQuote, runAssist } from "./assist.ts";
import type { BasicAuth } from "./auth.ts";
import { BookReader } from "./book.ts";
import { MIN_CHARS, runCheck } from "./check.ts";
import type { AppConfig } from "./config.ts";
import type { Db } from "./db.ts";
import { HttpError } from "./errors.ts";
import { EXPORT_TYPES, Exporter, readSettings } from "./export.ts";
import { runChat, runConcept, runOutline, runSort } from "./ideas.ts";
import { LlmError, type LlmConfig } from "./llm.ts";
import { headingRanges, renderMarkdown } from "./markdown.ts";
import { listNotes, readNote } from "./notes.ts";
import { applyPlan, outlineFromBook, planOutline } from "./outline.ts";
import { IMAGE_TYPES, resolveImageFile } from "./refs.ts";
import { confirmStage, placeIdeas, readStages, readTopics, saveNote, updateIdea } from "./stages.ts";
import { normalize, replaceLines, versionOf } from "./source.ts";
import { findTerms, proseLines, spellingVariants, type Prose } from "./words.ts";

export const WEB_DIR = path.resolve(import.meta.dirname, "../../dist/web");
const WEB_FILES: Record<string, string> = {
  "index.html": "text/html; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "app.js.map": "application/json; charset=utf-8",
  "styles.css": "text/css; charset=utf-8",
};

const MAX_BODY = 4 * 1024 * 1024;

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(data));
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Unsupported content type");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "The request is too large");
    chunks.push(chunk);
  }
  try {
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof data === "object" && data !== null && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // 下でまとめて断る
  }
  throw new HttpError(400, "Bad JSON");
}

/** 要求の項目の型を確かめる */
function check<T>(data: Record<string, unknown>, types: { [K in keyof T]: "string" | "number" }): T {
  for (const [key, type] of Object.entries(types)) {
    if (typeof data[key] !== type || (type === "number" && !Number.isInteger(data[key]))) throw new HttpError(400, `Bad request: ${key}`);
  }
  return data as T;
}

async function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, type: string, csp: string, extra: Record<string, string> = {}): Promise<void> {
  const st = await fs.promises.stat(file);
  const headers = {
    "Content-Type": type,
    "Cache-Control": "no-cache",
    ETag: `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": csp,
    ...extra,
  };
  if (req.headers["if-none-match"] === headers.ETag) {
    res.writeHead(304, headers).end();
    return;
  }
  const body = await fs.promises.readFile(file);
  res.writeHead(200, { ...headers, "Content-Length": body.length }).end(req.method === "HEAD" ? undefined : body);
}

export function createServer(deps: { config: AppConfig; db: Db; auth?: BasicAuth; webDir?: string; exporter?: Exporter }): http.Server {
  const { config, db, auth, webDir = WEB_DIR, exporter = new Exporter(path.join(config.dataDir, "export")) } = deps;
  const readers = new Map(config.books.map((b) => [b.id, new BookReader(b)]));

  const readerOf = (id: string): BookReader => {
    const r = readers.get(id);
    if (!r) throw new HttpError(404, "Unknown book");
    return r;
  };
  const sourceOf = (reader: BookReader, rel: string): string => {
    const raw = reader.readSection(rel);
    if (raw === undefined) throw new HttpError(404, "File not found");
    return raw;
  };
  /** LLM の処理と EPUB・PDF の出力は、それぞれ同時に 1 つだけ */
  const running = new Set<"llm" | "export">();

  function section(reader: BookReader, rel: string): Section {
    const { id, dir } = reader.config;
    const raw = sourceOf(reader, rel);
    const source = normalize(raw);
    return {
      path: rel,
      html: renderMarkdown(source, { bookId: id, bookDir: dir, path: rel }),
      source,
      version: versionOf(raw),
      headings: headingRanges(source),
      findings: db.findings(id, rel).map((f) => ({ ...f, line: locateQuote(source, f.quote) })),
      history: db.history(id, rel),
    };
  }

  /** 時間のかかる処理を 1 つ動かし、途中の様子を 1 行に 1 つの JSON で返す。画面が切れたら処理も止める */
  async function streamTask(res: http.ServerResponse, kind: "llm" | "export", work: (signal: AbortSignal, emit: (e: RunEvent) => void) => Promise<RunEvent>): Promise<void> {
    running.add(kind);
    try {
      const stop = new AbortController();
      res.on("close", () => stop.abort());
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.flushHeaders();
      const emit = (e: RunEvent) => void (stop.signal.aborted || res.write(JSON.stringify(e) + "\n"));
      try {
        emit(await work(stop.signal, emit));
      } catch (e) {
        if (stop.signal.aborted) return;
        const known = e instanceof LlmError || e instanceof HttpError;
        if (known) console.warn(`[${kind}] ${e.message}`);
        else console.error(`[error] ${kind}:`, e);
        emit({ type: "error", message: known ? e.message : "Internal server error. See the server log for details." });
      }
      res.end();
    } finally {
      running.delete(kind);
    }
  }

  async function stream(res: http.ServerResponse, work: (cfg: LlmConfig, signal: AbortSignal, emit: (e: RunEvent) => void) => Promise<RunEvent>): Promise<void> {
    const cfg = config.llm;
    if (!cfg) throw new HttpError(404, 'The LLM is not configured. Add "llm" to config.json');
    if (running.has("llm")) throw new HttpError(409, "The LLM is busy with another request. Wait for it to finish");
    await streamTask(res, "llm", (signal, emit) => work(cfg, signal, emit));
  }

  async function exportBook(reader: BookReader, body: Record<string, unknown>, res: http.ServerResponse): Promise<void> {
    const { format } = check<{ format: string }>(body, { format: "string" });
    if (!Object.hasOwn(EXPORT_TYPES, format)) throw new HttpError(400, "Bad request: format");
    if (running.has("export")) throw new HttpError(409, "Another export is running. Wait for it to finish");
    await streamTask(res, "export", async (signal) => {
      await exporter.run(reader.config.dir, reader.config.id, format as ExportFormat, signal);
      return { type: "exported" };
    });
  }

  async function download(req: http.IncomingMessage, res: http.ServerResponse, reader: BookReader, format: ExportFormat): Promise<void> {
    const { dir, id } = reader.config;
    const file = exporter.file(id, format);
    if (!fs.existsSync(file)) throw new HttpError(404, "Not exported yet");
    const name = encodeURIComponent(readSettings(dir, id, []).title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    await sendFile(req, res, file, EXPORT_TYPES[format], "default-src 'none'; sandbox", { "Content-Disposition": `attachment; filename="book.${format}"; filename*=UTF-8''${name}.${format}` });
  }

  async function run(reader: BookReader, body: Record<string, unknown>, res: http.ServerResponse): Promise<void> {
    const r = check<RunRequest>(body, { path: "string", version: "string", prompt: "string", instructions: "string", start: "number", end: "number" });
    const prompt = PROMPTS.find((p) => p.id === r.prompt);
    if (!prompt) throw new HttpError(400, "Unknown prompt");
    const book = await reader.read(false);
    const raw = sourceOf(reader, r.path);
    if (versionOf(raw) !== r.version) throw new HttpError(409, "The file was changed. The page now shows the new text; choose the target again");
    const source = normalize(raw);
    if (r.start < 1 || r.end < r.start || r.end > source.split("\n").length) throw new HttpError(400, "Bad target");
    // 前後の節の要約。古くなったものは使わない
    const summaries = db.summaries(reader.config.id);
    const at = book.entries.findIndex((e) => e.path === r.path);
    const neighbors = [["前", at - 1], ["次", at + 1]].flatMap(([label, i]) => {
      const e = at < 0 ? undefined : book.entries[i as number];
      const s = e && summaries.get(e.path);
      const text = s && reader.readSection(e.path);
      return text !== undefined && versionOf(text) === s!.version ? [`- ${label}の節「${e!.title}」: ${s!.summary.summary}`] : [];
    });
    await stream(res, async (cfg, signal, emit) => {
      const result = await runAssist(
        cfg,
        {
          prompt,
          instructions: r.instructions,
          source,
          start: r.start,
          end: r.end,
          bookTitle: book.title,
          toc: book.entries.map((e) => `${"  ".repeat(e.level - 1)}${e.path === r.path ? "▶" : "-"} ${e.title}`),
          neighbors,
          style: reader.readStyle(),
        },
        signal,
        emit,
      );
      if ("raw" in result) return { type: "raw", text: result.raw };
      if ("proposals" in result) return { type: "proposals", proposals: result.proposals };
      const id = reader.config.id;
      const old = db.findings(id, r.path);
      // 同じ範囲の、まだ対応していない前の指摘は入れ替える。「対応しない」とした指摘は出し直さない
      const stale = old.filter((f) => {
        const line = locateQuote(source, f.quote);
        return f.status === "open" && (line === null || (line >= r.start && line <= r.end));
      });
      const fresh = result.findings.filter((f) => !old.some((o) => o.status === "dismissed" && o.quote === f.quote && o.kind === f.kind));
      db.saveFindings(id, r.path, stale.map((f) => f.id), fresh);
      return { type: "findings", count: fresh.length };
    });
  }

  function note(reader: BookReader, name: string): Note {
    return { name, ...readNote(reader.config.dir, name), messages: db.messages(reader.config.id, name) };
  }

  async function chatAbout(reader: BookReader, body: Record<string, unknown>, res: http.ServerResponse): Promise<void> {
    const r = check<{ name: string; message: string }>(body, { name: "string", message: "string" });
    if (r.message.trim() === "") throw new HttpError(400, "The message is empty");
    const { text } = readNote(reader.config.dir, r.name);
    const { id } = reader.config;
    const book = await reader.read(false);
    const toc = book.entries.map((e) => `${"  ".repeat(e.level - 1)}- ${e.title}`).join("\n");
    await stream(res, async (cfg, signal, emit) => {
      const answer = await runChat(cfg, { book: { ...book, toc }, note: text, ...(r.name === CONCEPT ? { topics: readNote(reader.config.dir, TOPICS).text } : {}), history: db.messages(id, r.name), message: r.message }, signal, emit);
      db.addMessage(id, r.name, "user", r.message);
      db.addMessage(id, r.name, "assistant", answer);
      return { type: "answer", text: answer };
    });
  }

  async function suggestOutline(reader: BookReader, body: Record<string, unknown>, res: http.ServerResponse): Promise<void> {
    const { instructions } = check<{ instructions: string }>(body, { instructions: "string" });
    const names = body.notes;
    if (!Array.isArray(names) || !names.every((n) => typeof n === "string")) throw new HttpError(400, "Bad request: notes");
    const notes = names.map((name) => ({ name, text: readNote(reader.config.dir, name).text }));
    const book = await reader.read(false);
    const { dir, id } = reader.config;
    // 案があれば、まだファイルにしていない章も含めて、それを土台にする
    const saved = readNote(dir, OUTLINE).text;
    const current = saved.trim() ? { brief: saved.split("\n").filter((l) => /^#{1,3}[ \t]/.test(l)).join("\n"), details: saved } : { brief: outlineFromBook(reader), details: outlineFromBook(reader, true) };
    const text = readNote(dir, CONCEPT).text;
    const concept = [...readConcept(text).values()].some(Boolean) ? text : "";
    const { changes } = readStages(dir, id, db).outline;
    await stream(res, async (cfg, signal, emit) => ({
      type: "answer",
      text: await runOutline(cfg, { book: { ...book, toc: "" }, notes, concept, changes, current, instructions }, signal, emit),
    }));
  }

  async function sortIdeas(reader: BookReader, res: http.ServerResponse): Promise<void> {
    const { dir, id } = reader.config;
    const { fresh } = readStages(dir, id, db).topics;
    if (fresh.length === 0) throw new HttpError(409, "There are no new ideas to sort");
    const topics = readTopics(readNote(dir, TOPICS).text);
    const book = await reader.read(false);
    await stream(res, async (cfg, signal, emit) => ({ type: "topics", groups: await runSort(cfg, { book: { ...book, toc: "" }, ideas: fresh, topics }, signal, emit) }));
  }

  async function draftConcept(reader: BookReader, res: http.ServerResponse): Promise<void> {
    const { dir, id } = reader.config;
    const book = await reader.read(false);
    const input = { book: { ...book, toc: "" }, note: readNote(dir, CONCEPT).text, topics: readNote(dir, TOPICS).text, history: db.messages(id, CONCEPT) };
    await stream(res, async (cfg, signal, emit) => ({ type: "concept", fields: await runConcept(cfg, input, signal, emit) }));
  }

  function place(reader: BookReader, body: Record<string, unknown>): void {
    const { version } = check<{ version: string }>(body, { version: "string" });
    const isKeys = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
    const { adds, leave } = body;
    if (!isKeys(leave)) throw new HttpError(400, "Bad request: leave");
    if (!Array.isArray(adds) || !adds.every((a: { topic?: unknown; keys?: unknown } | null) => typeof a?.topic === "string" && isKeys(a.keys))) throw new HttpError(400, "Bad request: adds");
    placeIdeas(reader.config.dir, reader.config.id, db, { version, adds: adds as { topic: string; keys: string[] }[], leave });
  }

  /** 本全体の確認に使う、いまの原稿と要約 */
  function manuscript(reader: BookReader, book: Book) {
    const summaries = db.summaries(reader.config.id);
    return book.entries.flatMap((e) => {
      const raw = reader.readSection(e.path);
      if (raw === undefined) return [];
      const source = normalize(raw);
      return [{ entry: e, version: versionOf(raw), source, saved: summaries.get(e.path), prose: { path: e.path, lines: proseLines(source) } satisfies Prose }];
    });
  }

  async function bookCheck(reader: BookReader): Promise<BookCheck> {
    const files = manuscript(reader, await reader.read(false));
    const prose = files.map((f) => f.prose);
    const sources = new Map(files.map((f) => [f.entry.path, f.source]));
    return {
      summaries: files.map((f) => ({
        path: f.entry.path,
        title: f.entry.title,
        state: f.entry.chars < MIN_CHARS ? "short" : !f.saved ? "none" : f.saved.version === f.version ? "fresh" : "stale",
        ...(f.saved ? { summary: f.saved.summary } : {}),
      })),
      issues: db.issues(reader.config.id).map(({ id, status, data }) => ({
        ...data,
        id,
        status,
        sides: data.sides.map((s) => ({ ...s, line: s.quote ? locateQuote(sources.get(s.path) ?? "", s.quote) : null })),
        terms: findTerms(prose, data.terms),
      })),
      variants: spellingVariants(prose),
    };
  }

  async function checkBook(reader: BookReader, res: http.ServerResponse): Promise<void> {
    const { id } = reader.config;
    const files = manuscript(reader, await reader.read(false));
    const versions = new Map(files.map((f) => [f.entry.path, f.version]));
    const targets = files
      .filter((f) => f.entry.chars >= MIN_CHARS)
      .map((f) => ({ path: f.entry.path, title: f.entry.title, source: f.source, summary: f.saved?.version === f.version ? f.saved.summary : undefined }));
    await stream(res, async (cfg, signal, emit) => {
      const found = await runCheck(cfg, targets, files.map((f) => f.prose), (file, s) => db.saveSummary(id, file, versions.get(file)!, s), signal, emit);
      // 「対応しない」とした、同じ節どうし（同じ用語）の問題は出し直さない
      const keyOf = (x: NewIssue) => x.kind + JSON.stringify(x.kind === "term" ? [...x.terms].sort() : x.sides.map((s) => s.path).sort());
      const dismissed = new Set(db.issues(id).filter((x) => x.status === "dismissed").map((x) => keyOf(x.data)));
      const fresh = found.filter((x) => !dismissed.has(keyOf(x)));
      db.replaceIssues(id, fresh);
      return { type: "checked", count: fresh.length };
    });
  }

  async function applyOutline(reader: BookReader, body: Record<string, unknown>): Promise<void> {
    const { token } = check<{ token: string }>(body, { token: "string" });
    const plan = await planOutline(reader);
    if (plan.token !== token) throw new HttpError(409, "The outline or the files were changed after the check. Check the changes again");
    if (plan.errors.length) throw new HttpError(409, plan.errors[0]!);
    applyPlan(reader, plan, (renames) => db.renamePaths(reader.config.id, renames));
  }

  function apply(reader: BookReader, body: Record<string, unknown>): ApplyResponse {
    const r = check<ApplyRequest>(body, { path: "string", version: "string", line: "number", original: "string", replacement: "string", tool: "string" });
    if (!["compose", "polish", "edit"].includes(r.tool)) throw new HttpError(400, "Bad request: tool");
    const before = sourceOf(reader, r.path);
    const done = replaceLines(before, r.original, normalize(r.replacement), versionOf(before) === r.version ? r.line : undefined);
    if (!done) throw new HttpError(409, "The original text was changed or appears more than once, so nothing was written. Edit the file by hand");
    reader.writeSection(r.path, done.raw);
    const historyId = db.addHistory(reader.config.id, r.path, r.tool, { original: r.original, replacement: normalize(r.replacement), before, after: done.raw });
    return { version: versionOf(done.raw), line: done.line, exact: done.exact, historyId };
  }

  /** 取り込みを戻す。そのあとで変わっていなければ元の中身に、変わっていれば取り込んだ箇所だけを戻す */
  function undo(reader: BookReader, body: Record<string, unknown>): { version: string } {
    const { id } = check<{ id: number }>(body, { id: "number" });
    const h = db.historyRow(reader.config.id, id);
    if (!h || h.undone) throw new HttpError(404, "Nothing to undo");
    const now = sourceOf(reader, h.path);
    const raw = now === h.after ? h.before : replaceLines(now, h.replacement, h.original)?.raw;
    if (raw === undefined) throw new HttpError(409, "The text was changed after that, so it was not undone. Edit the file by hand");
    reader.writeSection(h.path, raw);
    db.markUndone(id);
    return { version: versionOf(raw) };
  }

  async function handlePost(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> {
    if (req.headers.origin !== `http://${req.headers.host}`) throw new HttpError(403, "Forbidden origin");
    const m = /^\/api\/books\/([^/]+)\/(run|apply|undo|finding|issue|status|note|check|chat|chat-clear|suggest|outline-apply|export|sort|place|idea|concept-draft|stage-ok)$/.exec(pathname);
    if (!m) throw new HttpError(404, "Not found");
    const reader = readerOf(m[1]!);
    const body = await readJson(req);
    switch (m[2]) {
      case "run":
        return await run(reader, body, res);
      case "apply":
        return sendJson(res, 200, apply(reader, body));
      case "undo":
        return sendJson(res, 200, undo(reader, body));
      case "finding":
      case "issue": {
        const r = check<{ id: number; status: string }>(body, { id: "number", status: "string" });
        if (!["open", "done", "dismissed"].includes(r.status)) throw new HttpError(400, "Bad request: status");
        const set = m[2] === "issue" ? db.setIssueStatus.bind(db) : db.setFindingStatus.bind(db);
        if (!set(reader.config.id, r.id, r.status as FindingStatus)) throw new HttpError(404, "Unknown finding");
        return sendJson(res, 200, {});
      }
      case "note": {
        const r = check<{ name: string; text: string; version: string }>(body, { name: "string", text: "string", version: "string" });
        return sendJson(res, 200, { version: saveNote(reader.config.dir, reader.config.id, db, r.name, r.text, r.version) });
      }
      case "check":
        return await checkBook(reader, res);
      case "chat":
        return await chatAbout(reader, body, res);
      case "chat-clear":
        db.clearMessages(reader.config.id, check<{ name: string }>(body, { name: "string" }).name);
        return sendJson(res, 200, {});
      case "suggest":
        return await suggestOutline(reader, body, res);
      case "export":
        return await exportBook(reader, body, res);
      case "sort":
        return await sortIdeas(reader, res);
      case "concept-draft":
        return await draftConcept(reader, res);
      case "place":
        place(reader, body);
        return sendJson(res, 200, {});
      case "idea": {
        const r = check<{ key: string; action: string }>(body, { key: "string", action: "string" });
        updateIdea(reader.config.dir, reader.config.id, db, r.key, r.action);
        return sendJson(res, 200, {});
      }
      case "stage-ok": {
        const r = check<{ stage: string; token: string }>(body, { stage: "string", token: "string" });
        confirmStage(reader.config.dir, reader.config.id, db, r.stage, r.token);
        return sendJson(res, 200, {});
      }
      case "outline-apply":
        await applyOutline(reader, body);
        return sendJson(res, 200, {});
      default: {
        const r = check<{ path: string; status: string }>(body, { path: "string", status: "string" });
        if (r.status !== "" && !STATUSES.includes(r.status as Status)) throw new HttpError(400, "Bad request: status");
        sourceOf(reader, r.path);
        try {
          reader.setStatus(r.path, r.status as Status | "");
        } catch (e) {
          throw new HttpError(409, (e as Error).message);
        }
        return sendJson(res, 200, {});
      }
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, "Bad URL");
    }
    if (req.method === "POST") return await handlePost(req, res, pathname);
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");

    if (pathname === "/api/books") {
      const books = await Promise.all([...readers.values()].map((r) => r.summary()));
      return sendJson(res, 200, { books, syncIntervalSec: config.syncIntervalSec, llm: config.llm !== undefined } satisfies BooksResponse);
    }
    const api = /^\/api\/books\/([^/]+)(?:\/(section|check|notes|note|outline|outline-plan|export|stages))?$/.exec(pathname);
    if (api) {
      const reader = readerOf(api[1]!);
      switch (api[2]) {
        case "section":
          return sendJson(res, 200, section(reader, url.searchParams.get("path") ?? ""));
        case "check":
          return sendJson(res, 200, await bookCheck(reader));
        case "notes":
          return sendJson(res, 200, listNotes(reader.config.dir));
        case "note":
          return sendJson(res, 200, note(reader, url.searchParams.get("name") ?? ""));
        case "stages":
          return sendJson(res, 200, readStages(reader.config.dir, reader.config.id, db));
        case "export":
          return sendJson(res, 200, exporter.info(reader.config.dir, reader.config.id));
        case "outline":
          // 今の原稿から作った案（まだ保存していない）
          return sendJson(res, 200, { text: outlineFromBook(reader) });
        case "outline-plan": {
          const { errors, warnings, creates, renames, links, token } = await planOutline(reader);
          return sendJson(res, 200, { errors, warnings, renames, links, token, creates: creates.map((c) => ({ path: c.path, title: c.title })) } satisfies OutlinePlan);
        }
        default:
          return sendJson(res, 200, await reader.read());
      }
    }

    const made = /^\/api\/books\/([^/]+)\/download\/(epub|pdf)$/.exec(pathname);
    if (made) return await download(req, res, readerOf(made[1]!), made[2] as ExportFormat);

    const image = /^\/files\/([^/]+)\/(.+)$/s.exec(pathname);
    if (image) {
      const file = resolveImageFile(readerOf(image[1]!).config.dir, image[2]!);
      if (!file) throw new HttpError(404, "Not found");
      // SVG の中のスクリプトを動かさない
      return await sendFile(req, res, file, IMAGE_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }

    const name = pathname === "/" ? "index.html" : pathname.slice(1);
    const type = Object.hasOwn(WEB_FILES, name) ? WEB_FILES[name] : undefined;
    if (!type) throw new HttpError(404, "Not found");
    const file = path.join(webDir, name);
    if (!fs.existsSync(file)) throw new HttpError(503, "The web page is not built. Run: npm run build");
    await sendFile(req, res, file, type, "default-src 'self'; img-src 'self' https: http: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  }

  const server = http.createServer(async (req, res) => {
    try {
      const port = (server.address() as { port: number } | null)?.port ?? config.server.port;
      if (![`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(req.headers.host ?? "")) {
        throw new HttpError(403, `Forbidden: open this page as http://localhost:${port}/`);
      }
      if (auth && !(await auth.check(req))) return auth.reject(res);
      await handle(req, res);
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error(`[error] ${req.method} ${req.url}:`, e);
      if (res.headersSent) return void res.destroy();
      sendJson(res, known ? e.status : 500, { error: known ? e.message : "Internal server error. See the server log for details." });
    }
  });
  return server;
}
