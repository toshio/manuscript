import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { parseConfig } from "../src/server/config.ts";
import { Db } from "../src/server/db.ts";
import { createServer } from "../src/server/server.ts";
import type { ApplyResponse, Note, OutlinePlan, Proposal, RunEvent, Section } from "../src/shared/types.ts";
import { fakeLlm, type Reply } from "./fake-llm.ts";
import { makeBook } from "./fixture.ts";

const FILE = "010000_A/010000_A.md";
const TEXT = "# 題\r\n\r\n今日はは晴れ。\r\n\r\n文。\r\n\r\n明日わ雨。\r\n\r\n文。\r\n";
const dir = makeBook({ "book.json": '{"title": "本", "memo": 1}', "style.md": "です・ます調にする", [FILE]: TEXT });
const file = path.join(dir, FILE);
const reply: { fn: Reply } = { fn: () => "" };
let llm: Awaited<ReturnType<typeof fakeLlm>>;
let server: http.Server;
let base: string;

before(async () => {
  llm = await fakeLlm(reply);
  const config = parseConfig({ books: [{ id: "b", dir }], llm: { baseUrl: llm.url, model: "m", contextTokens: 4096 } }, "/");
  server = createServer({ config, db: new Db(":memory:") });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
  llm.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => fs.writeFileSync(file, TEXT));

const post = (action: string, body: object, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  fetch(`${base}/api/books/b/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify(body), ...(signal ? { signal } : {}),
  });
const section = async () => (await (await fetch(`${base}/api/books/b/section?path=${FILE}`)).json()) as Section;
const run = async (prompt: string, extra: object = {}): Promise<RunEvent[]> => {
  const s = await section();
  const res = await post("run", { path: FILE, version: s.version, prompt, instructions: "短く", start: 1, end: s.source.split("\n").length, ...extra });
  assert.equal(res.status, 200, res.status === 200 ? "" : await res.text());
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as RunEvent);
};
const proposals = (events: RunEvent[]): Proposal[] => {
  const last = events.at(-1)!;
  assert.equal(last.type, "proposals", JSON.stringify(last));
  return last.type === "proposals" ? last.proposals : [];
};

test("推敲: 提案では書き込まず、取り込んだ箇所だけを書き、戻せる", async () => {
  let system = "";
  reply.fn = (b) => {
    system = b.messages[0]!.content;
    assert.equal(b.model, "m");
    return b.messages[1]!.content.replace("はは", "は").replace("明日わ", "明日は");
  };
  const { version } = await section();
  const list = proposals(await run("polish-proofread"));
  assert.match(system, /です・ます調にする[\s\S]*短く[\s\S]*出力の形/);
  assert.deepEqual(list.map((p) => [p.line, p.original, p.replacement]), [[3, "今日はは晴れ。", "今日は晴れ。"], [7, "明日わ雨。", "明日は雨。"]]);
  assert.equal(fs.readFileSync(file, "utf8"), TEXT);

  const res = (await (await post("apply", { path: FILE, version, ...list[0], tool: "polish" })).json()) as ApplyResponse;
  assert.equal(res.exact, true);
  assert.equal(fs.readFileSync(file, "utf8"), TEXT.replace("はは", "は"));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["010000_A.md"]);

  // 外で変わったあとは、1 か所だけ一致すれば取り込み、なければ書かない
  fs.writeFileSync(file, "# 新しい題\r\n\r\n追記\r\n" + TEXT);
  const moved = (await (await post("apply", { path: FILE, version: res.version, ...list[1], tool: "polish" })).json()) as ApplyResponse;
  assert.deepEqual([moved.exact, moved.line], [false, 10]);
  assert.equal((await post("apply", { path: FILE, version: res.version, ...list[1], tool: "polish" })).status, 409);
  const now = fs.readFileSync(file, "utf8");
  assert.equal((await post("apply", { path: FILE, version: "", line: 8, original: "文。", replacement: "x", tool: "edit" })).status, 409);
  assert.equal(fs.readFileSync(file, "utf8"), now);

  assert.equal((await post("undo", { id: moved.historyId })).status, 200);
  assert.equal(fs.readFileSync(file, "utf8"), "# 新しい題\r\n\r\n追記\r\n" + TEXT);
  assert.equal((await post("undo", { id: moved.historyId })).status, 404);
});

test("整理: 見出しを残し、注意を付ける", async () => {
  reply.fn = (b) => {
    assert.doesNotMatch(b.messages[1]!.content, /# 題/);
    return "2026年の今日は晴れ、明日は雨です。";
  };
  const [p] = proposals(await run("compose"));
  assert.equal(p!.line, 3);
  assert.deepEqual(p!.cautions, ["Numbers that are not in the original: 2026"]);
  const { version } = await section();
  await post("apply", { path: FILE, version, ...p, tool: "compose" });
  assert.equal(fs.readFileSync(file, "utf8"), "# 題\r\n\r\n2026年の今日は晴れ、明日は雨です。\r\n");
});

test("レビュー: 指摘を保存し、状態を変えられる。形の指定が使えないサーバーでも動く", async () => {
  const finding = { quote: "明日わ雨。", kind: "notation", reason: "誤字", suggestion: "明日は雨。" };
  reply.fn = (b) => (b.response_format ? { status: 400, body: "unsupported" } : JSON.stringify({ findings: [finding] }));
  assert.deepEqual((await run("review-technical")).at(-1), { type: "findings", count: 1 });
  await run("review-technical");
  let { findings } = await section();
  assert.deepEqual(findings.map((f) => [f.line, f.status, f.reason]), [[7, "open", "誤字"]]);
  await post("finding", { id: findings[0]!.id, status: "dismissed" });
  assert.deepEqual((await run("review-technical")).at(-1), { type: "findings", count: 0 });
  fs.writeFileSync(file, TEXT.replace("明日わ", "明日は"));
  ({ findings } = await section());
  assert.deepEqual(findings.map((f) => [f.line, f.status]), [[null, "dismissed"]]);

  reply.fn = () => "とくにありません";
  assert.deepEqual((await run("review-essay")).at(-1), { type: "raw", text: "とくにありません" });
});

test("長い原稿は分けて頼み、行番号を合わせる", async () => {
  const body = (n: number) => `## 節${n}\n\n${"あ".repeat(900)}\n\n誤字${n}`;
  fs.writeFileSync(file, `# 題\n\n${[1, 2, 3].map(body).join("\n\n")}\n`);
  let calls = 0;
  reply.fn = (b) => (calls++, b.messages[1]!.content.replaceAll("誤字", "正字"));
  const list = proposals(await run("polish-proofread"));
  assert.ok(calls > 1);
  assert.deepEqual(list.map((p) => [p.line, p.original]), [[7, "誤字1"], [13, "誤字2"], [19, "誤字3"]]);
});

test("LLM の失敗を知らせる", async () => {
  const message = async () => JSON.stringify((await run("polish-proofread")).at(-1));
  reply.fn = () => ({ text: "途中", finish: "length" });
  assert.match(await message(), /cut off/);
  reply.fn = () => ({ text: "途中", finish: null });
  assert.match(await message(), /ended early/);
  reply.fn = () => ({ status: 500, body: "boom" });
  assert.match(await message(), /500. boom/);
});

test("同時に 1 つだけ動かし、画面が切れたら LLM も止める", async () => {
  let closed!: () => void;
  const stopped = new Promise<void>((r) => (closed = r));
  let started!: () => void;
  const running = new Promise<void>((r) => (started = r));
  reply.fn = (_b, req) => {
    req.socket.on("close", closed);
    started();
    return new Promise(() => {});
  };
  const { version } = await section();
  const body = { path: FILE, version, prompt: "compose", instructions: "", start: 1, end: 3 };
  const abort = new AbortController();
  const first = post("run", body, {}, abort.signal).then((r) => r.text());
  await running;
  assert.equal((await post("run", body)).status, 409);
  abort.abort();
  await assert.rejects(first);
  await stopped;
  reply.fn = () => "整理した";
  // 止めた処理の後始末を待つ
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(proposals(await run("compose")).length, 1);
});

test("節の状態を book.json に書き、ほかの項目を残す", async () => {
  assert.equal((await post("status", { path: FILE, status: "draft" })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "book.json"), "utf8")), { title: "本", memo: 1, status: { [FILE]: "draft" } });
  const book = (await (await fetch(`${base}/api/books/b`)).json()) as { entries: { status: string }[] };
  assert.equal(book.entries[0]!.status, "draft");
  assert.equal((await post("status", { path: FILE, status: "x" })).status, 400);
  fs.writeFileSync(path.join(dir, "book.json"), "{");
  assert.equal((await post("status", { path: FILE, status: "" })).status, 409);
  assert.equal(fs.readFileSync(path.join(dir, "book.json"), "utf8"), "{");
});

test("ほかのサイトからの書き込みと、原稿でないファイルへの書き込みを断る", async () => {
  const body = { path: FILE, version: "", line: 1, original: "# 題", replacement: "x", tool: "edit" };
  assert.equal((await post("apply", body, { Origin: "http://evil.example" })).status, 403);
  assert.equal((await post("apply", body, { "Content-Type": "text/plain" })).status, 415);
  for (const p of ["style.md", "book.json", "../x/010000_A.md", "010000_A/../../x.md"]) {
    assert.equal((await post("apply", { ...body, path: p, original: "です・ます調にする" })).status, 404, p);
  }
  assert.equal((await post("apply", { ...body, line: "1" })).status, 400);
  assert.equal(fs.readFileSync(file, "utf8"), TEXT);
});

test("構想: メモの保存と対話。対話はメモごとに残り、メモには書かない", async () => {
  const get = async (name: string) => (await (await fetch(`${base}/api/books/b/note?name=${encodeURIComponent(name)}`)).json()) as Note;
  assert.deepEqual(await get("ideas.md"), { name: "ideas.md", text: "", version: "", messages: [] });
  const { version } = (await (await post("note", { name: "ideas.md", text: "- 案\n", version: "" })).json()) as { version: string };
  assert.equal((await post("note", { name: "ideas.md", text: "x", version: "" })).status, 409);
  assert.equal(fs.readFileSync(path.join(dir, "notes/ideas.md"), "utf8"), "- 案\n");
  for (const name of ["../book.json", "a/b.md", ".x.md", "..md", "x.txt", "../style.md"]) assert.equal((await post("note", { name, text: "x", version: "" })).status, 400, name);

  reply.fn = (b) => `${b.messages.length}: ${b.messages.at(-1)!.content}`;
  const talk = async (message: string) => (await (await post("chat", { name: "ideas.md", message })).text()).trim().split("\n").at(-1)!;
  assert.deepEqual(JSON.parse(await talk("一")), { type: "answer", text: "2: 一" });
  assert.deepEqual(JSON.parse(await talk("二")), { type: "answer", text: "4: 二" });
  // 長い対話は、古いものから外す
  assert.match(await talk("あ".repeat(1200)), /"4|"6/);
  const answer = await talk("い".repeat(1200));
  assert.match(answer, /"text":"[24]: い/);
  reply.fn = () => ({ text: "途中", finish: null });
  assert.match(await talk("失敗"), /ended early/);
  const note = await get("ideas.md");
  assert.equal(note.messages.length, 8);
  assert.equal(note.version, version);
  await post("chat-clear", { name: "ideas.md" });
  assert.equal((await get("ideas.md")).messages.length, 0);
});

test("章構成: 提案を受け、確かめた内容のときだけ実行し、指摘の記録も移す", async () => {
  fs.writeFileSync(path.join(dir, "book.json"), '{"title": "本"}');
  fs.rmSync(path.join(dir, "030000_Document"), { recursive: true, force: true });
  let system = "";
  reply.fn = (b) => ((system = b.messages[0]!.content), assert.match(b.messages[1]!.content, /メモ: ideas.md/), "```markdown\n# 新しい章 {New}\n\n- 要点\n\n# 題 {010000_A}\n```");
  const events = (await (await post("suggest", { notes: ["ideas.md"], instructions: "" })).text()).trim().split("\n").map((l) => JSON.parse(l) as RunEvent);
  const last = events.at(-1)!;
  assert.ok(last.type === "answer");
  assert.match(system, /# 題 \{010000_A\}/);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /^\d/.test(f)), ["010000_A"]);

  await post("note", { name: "04_outline.md", text: last.text, version: "" });
  const plan = async () => (await (await fetch(`${base}/api/books/b/outline-plan`)).json()) as OutlinePlan;
  const first = await plan();
  assert.deepEqual([first.errors, first.renames, first.creates], [[], [{ from: FILE, to: "020000_A/020000_A.md" }], [{ path: "010000_New/010000_New.md", title: "新しい章" }]]);
  const findings = (await section()).findings.length;
  assert.ok(findings > 0);
  fs.mkdirSync(path.join(dir, "050000_X"));
  fs.writeFileSync(path.join(dir, "050000_X/050000_X.md"), "# X\n");
  assert.equal((await post("outline-apply", { token: first.token })).status, 409);
  assert.ok(fs.existsSync(file));
  fs.rmSync(path.join(dir, "050000_X"), { recursive: true });
  assert.equal((await post("outline-apply", { token: (await plan()).token })).status, 200);
  assert.equal(fs.readFileSync(path.join(dir, "020000_A/020000_A.md"), "utf8"), TEXT);
  const moved = (await (await fetch(`${base}/api/books/b/section?path=020000_A/020000_A.md`)).json()) as Section;
  assert.equal(moved.findings.length, findings);
});
