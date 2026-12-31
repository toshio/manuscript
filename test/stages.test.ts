import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { parseConfig } from "../src/server/config.ts";
import { Db } from "../src/server/db.ts";
import { parseSorted } from "../src/server/ideas.ts";
import { createServer } from "../src/server/server.ts";
import { addToTopics, readTopics, splitItems } from "../src/server/stages.ts";
import { CONCEPT_TEMPLATE, isMaterial, readConcept, setConcept } from "../src/shared/notes.ts";
import type { Note, RunEvent, Stages } from "../src/shared/types.ts";
import { fakeLlm, type Reply } from "./fake-llm.ts";
import { makeBook } from "./fixture.ts";

const texts = (s: string) => splitItems(s).map((x) => x.text);

test("素材を、箇条書きと段落に分ける", () => {
  assert.deepEqual(texts("# 見出し\n\n- 一\n  - 中\n\n  続き\n- 二\n\n段落1\n続き\n\n段落2\n\n1. 番号\n---\n"), ["一\n  - 中\n\n  続き", "二", "段落1\n続き", "段落2", "番号\n---"]);
  assert.deepEqual(texts("```\n- コード\n\n# 中\n```\n\n文"), ["```\n- コード\n\n# 中\n```", "文"]);
  // 中身のない見出しは 1 項目。分類の見出しは項目にしない
  assert.deepEqual(texts("# 大\n## 案A\n## 案B\n- x\n"), ["案A", "x"]);
  assert.equal(splitItems("## 失敗談\n- 本を捨てた")[0]!.heading, "失敗談");
  assert.deepEqual(texts("\n\n---\n"), []);
});

test("話題に足しても、ほかの部分は変えず、同じ項目として読み戻せる", () => {
  const ideas = splitItems("- 一\n  - 中\n\n段落\n  続き\n\n```\ncode\n```\n");
  const before = "前置き\n\n# A\n\n- 手で書いた\n\n# B\n\n文\n";
  const out = addToTopics(before, [{ topic: "A", items: [ideas[0]!] }, { topic: "新", items: ideas.slice(1) }]);
  assert.equal(out, "前置き\n\n# A\n\n- 手で書いた\n- 一\n  - 中\n\n# B\n\n文\n\n# 新\n\n- 段落\n    続き\n- ```\n  code\n  ```\n");
  const keys = new Set(splitItems(out).map((x) => x.key));
  for (const x of ideas) assert.ok(keys.has(x.key), x.text);
  assert.deepEqual(readTopics("# 空\n\n# B\n\n- x\n").map((t) => [t.name, t.items.length]), [["空", 0], ["B", 1]]);
});

test("分類の応答: ない番号、重なった番号、互いに同じとしたものを正す", () => {
  const s = parseSorted('{"topics":[{"name":"# A  B","items":["N1","N9","T1","n2"]},{"name":"C","items":["N2"]}],"duplicates":[{"item":"N1","same_as":"N2"},{"item":"N2","same_as":"N1"},{"item":"N3","same_as":"T1"},{"item":"N3","same_as":"T9"}]}', 3, 1)!;
  assert.deepEqual(s.topics, [{ name: "A B", items: [0, 1] }]);
  assert.deepEqual([...s.same], [[0, { placed: false, at: 1 }], [2, { placed: true, at: 0 }]]);
  assert.equal(parseSorted("だめ", 1, 0), undefined);
});

test("本の核の項目を読み、1 つだけ入れ替える", () => {
  const a = setConcept("", "読者", "初めての人");
  assert.equal(readConcept(a).get("読者"), "初めての人");
  assert.equal(a.replace("初めての人\n\n", ""), CONCEPT_TEMPLATE.replace("## 読者\n", "## 読者\n"));
  const b = setConcept(a, "読者", "慣れた人");
  assert.equal(b, a.replace("初めての人", "慣れた人"));
  assert.match(setConcept("# 核\n", "読者", "x"), /^# 核\n\n## 読者\n\nx\n$/);
  assert.deepEqual(["01_a.md", "ideas.md", "02_topics.md", "03_concept.md", "04_outline.md"].map(isMaterial), [true, true, false, false, false]);
});

const dir = makeBook({ "book.json": '{"title": "本"}', "notes/01_ideas.md": "- 紙は燃える\n- 紙は火に弱い\n- USB は壊れる\n", "notes/01_取材.md": "写真の話\n" });
fs.rmSync(path.join(dir, "030000_Document"), { recursive: true });
const reply: { fn: Reply } = { fn: () => "" };
const file = (n: string) => path.join(dir, "notes", n);
let llm: Awaited<ReturnType<typeof fakeLlm>>;
let server: http.Server;
let base: string;
before(async () => {
  llm = await fakeLlm(reply);
  server = createServer({ config: parseConfig({ books: [{ id: "b", dir }], llm: { baseUrl: llm.url, contextTokens: 4096 } }, "/"), db: new Db(":memory:") });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
  llm.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
const post = (action: string, body: object) => fetch(`${base}/api/books/b/${action}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(body) });
const task = async (action: string, body: object = {}) => (await (await post(action, body)).text()).trim().split("\n").map((l) => JSON.parse(l) as RunEvent).at(-1)!;
const stages = async () => (await (await fetch(`${base}/api/books/b/stages`)).json()) as Stages;
const note = async (name: string) => (await (await fetch(`${base}/api/books/b/note?name=${encodeURIComponent(name)}`)).json()) as Note;
const save = async (name: string, text: string) => assert.equal((await post("note", { name, text, version: (await note(name)).version })).status, 200);

test("素材を分け、選んだものだけを原文のまま写す。素材は変えない", async () => {
  const ideas = fs.readFileSync(file("01_ideas.md"), "utf8");
  assert.deepEqual((await stages()).topics.fresh.map((x) => x.text), ["紙は燃える", "紙は火に弱い", "USB は壊れる", "写真の話"]);
  let user = "";
  reply.fn = (b) => ((user = b.messages[1]!.content), '{"topics":[{"name":"紙","items":["N1","N2"]},{"name":"機器","items":["N3"]}],"duplicates":[{"item":"N2","same_as":"N1"}]}');
  const e = await task("sort");
  assert.match(user, /N3: USB は壊れる/);
  assert.ok(e.type === "topics");
  // LLM が書き漏らした「写真の話」も出る
  assert.deepEqual(e.groups.map((g) => [g.topic, g.items.map((x) => x.text)]), [["紙", ["紙は燃える", "紙は火に弱い"]], ["機器", ["USB は壊れる"]], ["その他", ["写真の話"]]]);
  assert.equal(e.groups[0]!.items[1]!.same, "紙は燃える");
  assert.equal(fs.existsSync(file("02_topics.md")), false);

  const key = (i: number, j: number) => e.groups[i]!.items[j]!.key;
  const body = { version: "", adds: [{ topic: "紙", keys: [key(0, 0)] }, { topic: "機器", keys: [key(1, 0), key(2, 0)] }], leave: [key(0, 1)] };
  assert.equal((await post("place", { ...body, adds: [{ topic: "紙", keys: ["none"] }] })).status, 409);
  assert.equal((await post("place", { ...body, adds: [{ topic: "紙" }] })).status, 400);
  assert.equal((await post("place", body)).status, 200);
  assert.equal(fs.readFileSync(file("02_topics.md"), "utf8"), "# 紙\n\n- 紙は燃える\n\n# 機器\n\n- USB は壊れる\n- 写真の話\n");
  assert.equal((await post("place", body)).status, 409);
  assert.equal(fs.readFileSync(file("01_ideas.md"), "utf8"), ideas);
  const s = await stages();
  assert.deepEqual([s.topics.names, s.topics.fresh, s.topics.gone, s.topics.left.map((x) => x.text)], [["紙", "機器"], [], [], ["紙は火に弱い"]]);
  assert.equal((await post("sort", {})).status, 409);
});

test("素材を直すと、増えたものと消えたものが分かる", async () => {
  await save("01_ideas.md", "- 紙は燃えるし濡れる\n- 紙は火に弱い\n- USB  は壊れる\n");
  let s = await stages();
  assert.deepEqual([s.topics.fresh.map((x) => x.text), s.topics.gone.map((x) => [x.text, x.found])], [["紙は燃えるし濡れる"], [["紙は燃える", true]]]);
  // 整理したほうを手で直していたら、消さずに知らせる
  const { key } = s.topics.gone[0]!;
  await save("02_topics.md", (await note("02_topics.md")).text.replace("紙は燃える", "紙は燃えます"));
  assert.equal((await stages()).topics.gone[0]!.found, false);
  assert.equal((await post("idea", { key, action: "remove" })).status, 409);
  await save("02_topics.md", (await note("02_topics.md")).text.replace("紙は燃えます", "紙は燃える"));
  assert.equal((await post("idea", { key, action: "remove" })).status, 200);
  assert.match(fs.readFileSync(file("02_topics.md"), "utf8"), /^# 紙\n\n\n# 機器/);
  s = await stages();
  assert.deepEqual([s.topics.gone, s.topics.fresh.length], [[], 1]);
  // 2 回目は、今ある話題と整理済みのものを渡す
  let user = "";
  reply.fn = (b) => ((user = b.messages[1]!.content), '{"topics":[{"name":"紙","items":["N1"]}],"duplicates":[]}');
  const e = await task("sort");
  assert.ok(e.type === "topics");
  assert.match(user, /- 紙\n- 機器[\s\S]*T1: USB は壊れる/);
  await post("place", { version: (await note("02_topics.md")).version, adds: [{ topic: "紙", keys: [e.groups[0]!.items[0]!.key] }], leave: [] });
  assert.match(fs.readFileSync(file("02_topics.md"), "utf8"), /^# 紙\n\n- 紙は燃えるし濡れる\n\n# 機器/);
  assert.equal((await post("idea", { key: s.topics.left[0]!.key, action: "restore" })).status, 200);
  assert.deepEqual((await stages()).topics.fresh.map((x) => x.text), ["紙は火に弱い"]);
});

test("本の核: 対話と下書き。前の工程が変わると、後の工程に知らせる", async () => {
  let system = "";
  reply.fn = (b) => ((system = b.messages[0]!.content), "読者は誰ですか");
  await task("chat", { name: "03_concept.md", message: "始めよう" });
  assert.match(system, /# 整理したメモ\n# 紙[\s\S]*まだ何も書かれていない/);
  let user = "";
  reply.fn = (b) => ((user = b.messages[1]!.content), '{"fields":[{"title":"読者","text":"# 初心者"},{"title":"なぞ","text":"x"}]}');
  const d = await task("concept-draft");
  assert.ok(d.type === "concept");
  assert.match(user, /著者: 始めよう\n\n編集者: 読者は誰ですか/);
  assert.deepEqual(d.fields.filter((f) => f.text), [{ title: "読者", text: "初心者" }]);

  // 見出しだけなら、まだ始めていない
  await save("03_concept.md", CONCEPT_TEMPLATE);
  assert.equal((await stages()).concept.started, false);
  await save("03_concept.md", setConcept(CONCEPT_TEMPLATE, "読者", "初心者"));
  let s = await stages();
  assert.deepEqual([s.concept.started, s.concept.changes, s.concept.empty.includes("読者"), s.concept.empty.length], [true, [], false, 5]);
  await save("04_outline.md", "# 紙 {Paper}\n\n- 要点A\n");
  assert.deepEqual((await stages()).outline.changes, []);

  await save("02_topics.md", (await note("02_topics.md")).text.replace("- 写真の話", "- 写真の新しい話"));
  s = await stages();
  const change = { name: "02_topics.md", added: ["- 写真の新しい話"], removed: ["- 写真の話"] };
  assert.deepEqual([s.concept.changes, s.outline.changes], [[change], [change]]);
  const old = s.outline.token;
  await save("03_concept.md", (await note("03_concept.md")).text.replace("初心者", "経験者"));
  assert.equal((await post("stage-ok", { stage: "outline", token: old })).status, 409);

  // 章構成の案には、本の核、今の案、変わったところを渡す
  reply.fn = (b) => ((system = b.messages[0]!.content), "# 紙 {Paper}\n");
  await task("suggest", { notes: ["02_topics.md"], instructions: "" });
  assert.match(system, /# 本の核\n[\s\S]*経験者[\s\S]*# 今の構成\n[\s\S]*要点A[\s\S]*増えた: - 写真の新しい話/);
  s = await stages();
  assert.equal(s.outline.changes.length, 2);
  for (const stage of ["concept", "outline"] as const) assert.equal((await post("stage-ok", { stage, token: s[stage].token })).status, 200);
  s = await stages();
  assert.deepEqual([s.concept.changes, s.outline.changes], [[], []]);
  assert.equal((await post("stage-ok", { stage: "constructor", token: "" })).status, 400);
});

test("素材が多いときは分けて頼み、すべての項目が 1 回ずつ出る", async () => {
  await save("01_多い.md", Array.from({ length: 70 }, (_, i) => `- 案${i} ${"長い説明".repeat(i % 7 === 0 ? 80 : 5)}`).join("\n"));
  const fresh = (await stages()).topics.fresh.map((x) => x.key).sort();
  let calls = 0;
  reply.fn = (b) => (calls++, `{"topics":[{"name":"束${calls}","items":[${[...b.messages[1]!.content.matchAll(/^(N\d+):/gm)].slice(1).map((m) => `"${m[1]}"`).join(",")}]}],"duplicates":[]}`);
  const e = await task("sort");
  assert.ok(e.type === "topics" && calls > 2);
  assert.deepEqual(e.groups.flatMap((g) => g.items.map((x) => x.key)).sort(), fresh);
});
