// 本のディレクトリの読み込みと、LLM を使わない検査。
// 要求のたびにディレクトリを見て、更新日時とサイズが変わったファイルだけを読み直す。

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { STATUSES, type Book, type BookSummary, type Entry, type Problem, type Status, type Todo } from "../shared/types.ts";
import type { BookConfig } from "./config.ts";
import { parseManuscript, type Parsed } from "./markdown.ts";
import { IMAGE_TYPES, resolveRef } from "./refs.ts";
import { writeFileAtomic } from "./source.ts";

const run = promisify(execFile);
const FILE_NAME = /^(\d{2})(\d{2})(\d{2})_.+\.md$/;
const CHAPTER_DIR = /^\d{2}0000_.+$/;

/** 見出しの先頭に書かれた番号（"第3章" → ["3"]、"7.x 検索" → ["7", "x"]）。なければ undefined */
export function headingNumber(title: string): string[] | undefined {
  const s = title.normalize("NFKC");
  const chapter = /^第\s*(\d+|[一二三四五六七八九十]+)\s*章/.exec(s);
  if (chapter) return [/^\d/.test(chapter[1]!) ? chapter[1]! : String(fromKanji(chapter[1]!))];
  const m = /^(\d+(?:\.(?:\d+|x))+)\.?(?:\s|$)/i.exec(s) ?? /^(\d+)\.\s/.exec(s);
  return m ? m[1]!.split(".") : undefined;
}

/** 見出しの先頭の番号を除いた題名 */
export function stripHeadingNumber(title: string): string {
  if (!headingNumber(title)) return title;
  return title.normalize("NFKC").replace(/^(第\s*[^章]+章|[\dx.]+)\s*/i, "").trim();
}

function fromKanji(s: string): number {
  const digit = (c: string | undefined) => (c ? "一二三四五六七八九".indexOf(c) + 1 : 0);
  const i = s.indexOf("十");
  return i < 0 ? digit(s[0]) : (i === 0 ? 1 : digit(s[0])) * 10 + digit(s[i + 1]);
}

/** ファイル名の番号のうち、00 でないところまで（"030100" → ["3", "1"]） */
function codeNumber(code: string): string[] {
  const n = [code.slice(0, 2), code.slice(2, 4), code.slice(4, 6)].map((x) => String(Number(x)));
  while (n.length > 1 && n.at(-1) === "0") n.pop();
  return n;
}

function checkSection(bookDir: string, entry: { path: string; code: string }, p: Parsed): Problem[] {
  const out: Problem[] = [];
  const add = (severity: Problem["severity"], code: string, line: number, message: string) =>
    out.push({ severity, code, message, path: entry.path, line });

  const first = p.headings[0];
  if (!p.startsWithHeading) add("warning", "no-title", 1, "The file does not start with a heading");
  else if (first && first.depth !== 1) add("info", "title-level", first.line, `The title should use "#", not "${"#".repeat(first.depth)}"`);
  if (first) {
    const written = headingNumber(first.text);
    if (written) {
      const expected = codeNumber(entry.code);
      if (written.join(".") !== expected.join(".")) {
        add("warning", "number-mismatch", first.line, `The number in the title (${written.join(".")}) does not match the file name (${expected.join(".")})`);
      } else {
        add("info", "number-in-title", first.line, "Numbers are added when the book is built. Remove the number from the title");
      }
    }
  }
  p.headings.forEach((h, i) => {
    if (h.text === "") add("warning", "blank-heading", h.line, "The heading has no text");
    else if (h.empty) add("warning", "empty-section", h.line, `Nothing is written under "${h.text}"`);
    if (i > 0 && h.depth === 1) add("info", "extra-title", h.line, 'Only the title should use "#"');
  });

  for (const img of p.images) {
    const ref = resolveRef(bookDir, entry.path, img.href);
    if (ref.kind === "missing") add("warning", "image-missing", img.line, `Image not found: ${img.href}`);
    else if (ref.kind === "outside") add("warning", "image-outside", img.line, `The image is outside the book: ${img.href}`);
    else if (ref.kind === "short") {
      const rel = path.posix.relative(path.posix.dirname(entry.path), ref.rel);
      add("warning", "image-short", img.line, `The image path should be relative to the file: ${rel}`);
    }
    if ("rel" in ref && !(path.extname(ref.rel).toLowerCase() in IMAGE_TYPES)) {
      add("warning", "image-type", img.line, `This image type cannot be shown: ${img.href}`);
    }
  }
  return out;
}

interface Meta {
  title: string;
  author: string;
  kind: Book["kind"];
  status: Record<string, unknown>;
}

function readMeta(dir: string, problems: Problem[]): Meta {
  const meta: Meta = { title: path.basename(dir), author: "", kind: "", status: {} };
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, "book.json"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return meta;
  }
  const bad = (message: string) => problems.push({ severity: "warning", code: "book-json", message: `book.json: ${message}`, path: "book.json" });
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    bad(`invalid JSON (${(e as Error).message})`);
    return meta;
  }
  if (typeof raw !== "object" || raw === null) {
    bad("must be an object");
    return meta;
  }
  const { title, author, kind, status } = raw as Record<string, unknown>;
  if (typeof title === "string" && title.trim()) meta.title = title.trim();
  if (typeof author === "string") meta.author = author.trim();
  if (kind === "technical" || kind === "essay") meta.kind = kind;
  else if (kind !== undefined) bad('kind must be "technical" or "essay"');
  if (typeof status === "object" && status !== null) meta.status = status as Record<string, unknown>;
  return meta;
}

/** 章のディレクトリから本文のファイルを集める。名前の決まりに合わないものは problems に入れる */
export function listFiles(dir: string, problems: Problem[]): { path: string; code: string }[] {
  const warn = (code: string, message: string, p: string) => problems.push({ severity: "warning", code, message, path: p });
  const files: { path: string; code: string }[] = [];
  const chapters = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d/.test(d.name))
    .map((d) => d.name)
    .sort();
  for (const chapter of chapters) {
    if (!CHAPTER_DIR.test(chapter)) {
      warn("chapter-name", 'Not read: a chapter directory must be named like "030000_Name"', chapter);
      continue;
    }
    let hasChapterFile = false;
    for (const d of fs.readdirSync(path.join(dir, chapter), { withFileTypes: true })) {
      if (!d.isFile() || d.name.startsWith(".") || !d.name.toLowerCase().endsWith(".md")) continue;
      const rel = `${chapter}/${d.name}`;
      const m = FILE_NAME.exec(d.name);
      if (!m) {
        warn("file-name", 'Not read: a file must be named like "030100_Name.md"', rel);
        continue;
      }
      const code = d.name.slice(0, 6);
      if (m[1] !== chapter.slice(0, 2)) warn("wrong-chapter", `The file number does not belong to the chapter ${chapter}`, rel);
      if (m[2] === "00" && m[3] !== "00") warn("no-section", "The file has a sub-section number but no section number", rel);
      if (code === `${chapter.slice(0, 2)}0000`) hasChapterFile = true;
      files.push({ path: rel, code });
    }
    if (!hasChapterFile) warn("no-chapter-file", `The chapter has no ${chapter.slice(0, 6)}_*.md`, chapter);
  }
  files.sort((a, b) => (a.code === b.code ? (a.path < b.path ? -1 : 1) : a.code < b.code ? -1 : 1));
  files.forEach((f, i) => {
    const prev = files[i - 1];
    if (prev?.code === f.code) warn("duplicate-number", `The number ${f.code} is also used by ${prev.path}`, f.path);
  });
  return files;
}

async function gitStatus(dir: string): Promise<{ branch: string; changed: Set<string> } | null> {
  const git = async (...args: string[]) =>
    // 読むだけにする（VS Code や手元の git の操作を、index のロックで邪魔しない）
    (await run("git", ["-C", dir, ...args], { timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } })).stdout;
  try {
    const prefix = (await git("rev-parse", "--show-prefix")).trimEnd();
    const items = (await git("status", "--porcelain=v1", "--branch", "--no-renames", "--untracked-files=all", "-z", "--", ".")).split("\0").filter(Boolean);
    const head = items[0]?.startsWith("## ") ? items.shift()!.slice(3) : "";
    const branch = head.replace(/^No commits yet on /, "").replace(/\.\.\..*$/, "");
    return { branch, changed: new Set(items.map((s) => s.slice(3 + prefix.length))) };
  } catch {
    return null;
  }
}

export class BookReader {
  readonly config: BookConfig;
  #cache = new Map<string, { mtimeMs: number; size: number; parsed: Parsed }>();

  constructor(config: BookConfig) {
    this.config = config;
  }

  #parse(rel: string): { mtimeMs: number; parsed: Parsed } {
    const file = path.join(this.config.dir, rel);
    const st = fs.statSync(file);
    const hit = this.#cache.get(rel);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
    const item = { mtimeMs: st.mtimeMs, size: st.size, parsed: parseManuscript(fs.readFileSync(file, "utf8")) };
    this.#cache.set(rel, item);
    return item;
  }

  /** withGit が false なら Git は見ない（一覧用） */
  async read(withGit = true): Promise<Book> {
    const { id, dir } = this.config;
    const problems: Problem[] = [];
    const base: Book = {
      id, dir, title: path.basename(dir), author: "", kind: "", chars: 0, files: 0, mtimeMs: 0, warnings: 0, todos: 0,
      entries: [], problems, todoList: [], git: null,
    };
    let files: { path: string; code: string }[];
    let status: Record<string, unknown>;
    try {
      files = listFiles(dir, problems);
      const meta = readMeta(dir, problems);
      status = meta.status;
      Object.assign(base, { title: meta.title, author: meta.author, kind: meta.kind });
    } catch (e) {
      return { ...base, error: `Cannot read the book: ${(e as Error).message}` };
    }
    for (const rel of this.#cache.keys()) if (!files.some((f) => f.path === rel)) this.#cache.delete(rel);

    const git = withGit ? await gitStatus(dir) : null;
    const entries: Entry[] = [];
    const todoList: Todo[] = [];
    for (const f of files) {
      let item: { mtimeMs: number; parsed: Parsed };
      try {
        item = this.#parse(f.path);
      } catch (e) {
        problems.push({ severity: "warning", code: "unreadable", message: `Cannot read the file: ${(e as Error).message}`, path: f.path });
        continue;
      }
      const { parsed, mtimeMs } = item;
      problems.push(...checkSection(dir, f, parsed));
      todoList.push(...parsed.todos.map((t) => ({ path: f.path, ...t })));
      entries.push({
        path: f.path,
        code: f.code,
        level: f.code.slice(4) !== "00" ? 3 : f.code.slice(2, 4) !== "00" ? 2 : 1,
        title: parsed.title || path.basename(f.path, ".md").slice(7),
        chars: parsed.chars,
        mtimeMs,
        warnings: 0,
        todos: parsed.todos.length,
        changed: git?.changed.has(f.path) ?? false,
        status: STATUSES.find((s) => s === status[f.path]) ?? "",
      });
    }
    for (const e of entries) e.warnings = problems.filter((p) => p.path === e.path && p.severity === "warning").length;
    return {
      ...base,
      chars: entries.reduce((n, e) => n + e.chars, 0),
      files: entries.length,
      mtimeMs: Math.max(0, ...entries.map((e) => e.mtimeMs)),
      warnings: problems.filter((p) => p.severity === "warning").length,
      todos: todoList.length,
      entries,
      todoList,
      git: git && { branch: git.branch, changes: git.changed.size },
    };
  }

  async summary(): Promise<BookSummary> {
    const { entries: _e, problems: _p, todoList: _t, git: _g, ...summary } = await this.read(false);
    return summary;
  }

  /** 本文として読む形のパスだけを読む。それ以外と、ないファイルは undefined */
  readSection(rel: string): string | undefined {
    const [chapter, name, ...rest] = rel.split("/");
    if (!chapter || !name || rest.length || !CHAPTER_DIR.test(chapter) || !FILE_NAME.test(name) || /[\\\0]/.test(rel)) return undefined;
    const file = path.join(this.config.dir, rel);
    // 一覧と同じく、シンボリックリンクは読まない
    if (!fs.lstatSync(path.dirname(file), { throwIfNoEntry: false })?.isDirectory()) return undefined;
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
    return fs.readFileSync(file, "utf8");
  }

  /** readSection で読めたファイルにだけ使う */
  writeSection(rel: string, raw: string): void {
    writeFileAtomic(path.join(this.config.dir, rel), raw);
  }

  /** 文体・表記の決まり。なければ "" */
  readStyle(): string {
    try {
      return fs.readFileSync(path.join(this.config.dir, "style.md"), "utf8").trim();
    } catch {
      return "";
    }
  }

  /** ファイル名の変更に合わせて、book.json の状態の名前を変える。変えたら true */
  renameStatus(renames: { from: string; to: string }[]): boolean {
    const file = path.join(this.config.dir, "book.json");
    let raw: { status?: Record<string, unknown> } | null;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as typeof raw;
    } catch {
      // 壊れている book.json には触らない
      return false;
    }
    const map = new Map(renames.map((m) => [m.from, m.to]));
    const status = raw?.status;
    if (typeof status !== "object" || status === null || !Object.keys(status).some((k) => map.has(k))) return false;
    const next = Object.entries(status).map(([k, v]) => [map.get(k) ?? k, v] as const);
    writeFileAtomic(file, JSON.stringify({ ...raw, status: Object.fromEntries(next.sort(([a], [b]) => (a < b ? -1 : 1))) }, null, 2) + "\n");
    return true;
  }

  /** 節の状態を book.json に書く。ほかの項目は残す。"" なら状態を消す */
  setStatus(rel: string, status: Status | ""): void {
    const file = path.join(this.config.dir, "book.json");
    let raw: unknown = {};
    if (fs.existsSync(file)) {
      try {
        raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      } catch {
        raw = undefined;
      }
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("book.json is broken. Fix it first");
    const book = raw as { status?: Record<string, string> };
    const next = { ...book.status };
    if (status) next[rel] = status;
    else delete next[rel];
    writeFileAtomic(file, JSON.stringify({ ...book, status: Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1))) }, null, 2) + "\n");
  }
}
