import assert from "node:assert/strict";
import fs from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, test } from "node:test";
import { groupPairs, parseCandidates } from "../src/server/check.ts";
import { parseConfig } from "../src/server/config.ts";
import { Db } from "../src/server/db.ts";
import { createServer } from "../src/server/server.ts";
import { findTerms, proseLines, spellingVariants } from "../src/server/words.ts";
import type { BookCheck, OutlinePlan, RunEvent, Section } from "../src/shared/types.ts";
import { fakeLlm, type ChatBody, type Reply } from "./fake-llm.ts";
import { makeBook } from "./fixture.ts";

const prose = (source: string) => [{ path: "a", lines: proseLines(source) }];

test("表記の揺れ: 長音・大文字・全角だけが違う言葉を、行番号付きで見つける", () => {
  const found = spellingVariants(prose("# サーバー\n\nサーバとサーバー。GitとｇｉｔとGIT。\n\nデータとデータ。\n"));
  assert.deepEqual(found.map((g) => g.map((f) => [f.text, f.places.map((p) => p.line)])), [
    [["サーバー", [1, 3]], ["サーバ", [3]]],
    [["Git", [3]], ["ｇｉｔ", [3]], ["GIT", [3]]],
  ]);
});

test("表記の揺れ: コード・リンク先・URL・拡張子・ルビの読みは数えない", () => {
  const src = "Git `git` [x](git/a.md) https://git.example/git a.git\n\n```\ngit\n```\n\n- 箇条書き\n\n  ```\n  git\n  ```\n\n<ruby>本<rt>サーバ</rt></ruby>のサーバー\n";
  assert.deepEqual(spellingVariants(prose(src)), []);
});

test("用語の場所: 長い言葉の一部は数えない", () => {
  const found = findTerms(prose("サーバーとサーバ\n\nサーバー\n"), ["サーバ", "サーバー", "ない"]);
  assert.deepEqual(found.map((f) => f.places.map((p) => p.line)), [[1], [1, 3], []]);
});

test("控えの組: どの 2 つも一度は一緒になり、大きさを超えない", () => {
  assert.deepEqual(groupPairs([10, 10], 20), [[0, 1]]);
  for (let n = 2; n < 30; n++) {
    const sizes = Array.from({ length: n }, (_, i) => 5 + ((i * 7) % 11));
    const groups = groupPairs(sizes, 40);
    for (const g of groups) assert.ok(g.reduce((a, i) => a + sizes[i]!, 0) <= 40);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) assert.ok(groups.some((g) => g.includes(i) && g.includes(j)), `${n}: ${i}, ${j}`);
  }
});

test("候補の読み取り: ない節や、1 つの節だけの候補は捨てる", () => {
  const issues = [
    { kind: "duplicate", sections: ["S1", "S3"], terms: ["x"], reason: "a" },
    { kind: "duplicate", sections: ["S1", "S1"], terms: [], reason: "b" },
    { kind: "contradiction", sections: ["S1", "S9"], terms: [], reason: "c" },
    { kind: "term", sections: [], terms: ["ひとつ"], reason: "d" },
    { kind: "other", sections: ["S1", "S2"], terms: [], reason: "e" },
  ];
  assert.deepEqual(parseCandidates(JSON.stringify({ issues }), 3), [{ kind: "duplicate", sections: [0, 2], terms: [], reason: "a" }]);
  assert.equal(parseCandidates("なし", 3), undefined);
});

const FILLER = "これは長さを足すための文章です。".repeat(8);
const dir = makeBook({
  "010000_A/010000_A.md": `# A\n\nNASは4年前に壊れた。ホームページを作る。\n\n${FILLER}\n`,
  "020000_B/020000_B.md": `# B\n\nNASは10年前に壊れた。ウェブサイトを作る。\n\n${FILLER}\n`,
  "030000_C/030000_C.md": `# C\n\n別の話。\n\n${FILLER}\n`,
  "040000_D/040000_D.md": "# D\n\n短い。\n",
});
fs.rmSync(path.join(dir, "030000_Document"), { recursive: true });
const reply: { fn: Reply } = { fn: () => "" };
let llm: Awaited<ReturnType<typeof fakeLlm>>;
let server: http.Server;
let base: string;
before(async () => {
  llm = await fakeLlm(reply);
  server = createServer({ config: parseConfig({ books: [{ id: "b", dir }], llm: { baseUrl: llm.url } }, "/"), db: new Db(":memory:") });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/books/b`;
});
after(() => {
  server.close();
  server.closeAllConnections();
  llm.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
const post = (action: string, body: object = {}) =>
  fetch(`${base}/${action}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: new URL(base).origin }, body: JSON.stringify(body) });
const run = async () => (await (await post("check")).text()).trim().split("\n").map((l) => JSON.parse(l) as RunEvent);
const state = async () => (await (await fetch(`${base}/check`)).json()) as BookCheck;

test("要約 → 候補 → 原文での確認。変わった節だけ要約し直す", async () => {
  const calls: string[] = [];
  const answer = (b: ChatBody): string => {
    const system = b.messages[0]!.content;
    const user = b.messages[1]!.content;
    if (system.includes('"points"')) {
      calls.push("summary " + /^# (.)/.exec(user)![1]);
      return JSON.stringify({ summary: `要約${/^# (.)/.exec(user)![1]}`, points: ["p"], terms: ["t"] });
    }
    if (system.includes('"issues"')) {
      calls.push("compare");
      assert.match(user, /## S1 A\n要約A[\s\S]*## S3 C/);
      return JSON.stringify({
        issues: [
          { kind: "contradiction", sections: ["S1", "S2"], terms: [], reason: "年が違う" },
          { kind: "duplicate", sections: ["S1", "S3"], terms: [], reason: "同じ話" },
          { kind: "duplicate", sections: ["S2", "S3"], terms: [], reason: "引用が不正確" },
          { kind: "term", sections: [], terms: ["ホームページ", "ウェブサイト", "存在しない語"], reason: "言い方が違う" },
          { kind: "term", sections: [], terms: ["ホームページ", "架空"], reason: "片方しかない" },
        ],
      });
    }
    calls.push("verify");
    if (user.includes("同じ話")) return JSON.stringify({ confirmed: false, quoteA: "", quoteB: "", reason: "", suggestion: "" });
    if (user.includes("不正確")) return JSON.stringify({ confirmed: true, quoteA: "ウェブサイトを作る。", quoteB: "原稿にない文", reason: "r", suggestion: "" });
    return JSON.stringify({ confirmed: true, quoteA: "NASは4年前に壊れた。", quoteB: "NASは10年前に壊れた。", reason: "4年と10年", suggestion: "そろえる" });
  };
  reply.fn = answer;
  assert.deepEqual((await run()).at(-1), { type: "checked", count: 3 });
  assert.deepEqual(calls, ["summary A", "summary B", "summary C", "compare", "verify", "verify", "verify"]);
  let s = await state();
  assert.deepEqual(s.summaries.map((x) => x.state), ["fresh", "fresh", "fresh", "short"]);
  const [term, contradiction, doubtful] = s.issues;
  assert.deepEqual(term!.terms.map((t) => t.text), ["ホームページ", "ウェブサイト"]);
  assert.deepEqual(contradiction!.sides.map((x) => [x.path, x.line]), [["010000_A/010000_A.md", 3], ["020000_B/020000_B.md", 3]]);
  assert.equal(contradiction!.verified, true);
  assert.deepEqual([doubtful!.verified, doubtful!.sides[1]!.quote], [false, ""]);

  // 対応しないとしたものは、もう出さない。変わった節だけを要約し直す
  await post("issue", { id: contradiction!.id, status: "dismissed" });
  fs.appendFileSync(path.join(dir, "020000_B/020000_B.md"), "\n追記。\n");
  assert.equal((await state()).summaries[1]!.state, "stale");
  calls.length = 0;
  assert.deepEqual((await run()).at(-1), { type: "checked", count: 2 });
  assert.deepEqual(calls.filter((c) => c.startsWith("summary")), ["summary B"]);
  s = await state();
  assert.deepEqual(s.issues.map((x) => x.status).sort(), ["dismissed", "open", "open"]);
});

test("途中で失敗しても、できた要約は残る。形が崩れた節は飛ばして知らせる", async () => {
  for (const d of ["010000_A/010000_A.md", "020000_B/020000_B.md"]) fs.appendFileSync(path.join(dir, d), "\nさらに追記。\n");
  reply.fn = (b) => (b.messages[1]!.content.startsWith("# A") ? '{"summary": "新", "points": [], "terms": []}' : { status: 500, body: "boom" });
  assert.equal((await run()).at(-1)!.type, "error");
  const s = await state();
  assert.deepEqual(s.summaries.slice(0, 2).map((x) => x.state), ["fresh", "stale"]);
  assert.equal(s.issues.length, 3);
  reply.fn = (b) => (b.messages[1]!.content.startsWith("# B") ? "だめ" : '{"issues": []}');
  const events = await run();
  assert.ok(events.some((e) => e.type === "notice" && e.message.includes('"B"')));
  assert.deepEqual(events.at(-1), { type: "checked", count: 0 });
});

test("前後の節の要約を整理に渡す。番号を付け替えても、要約と結果が付いてくる", async () => {
  let system = "";
  reply.fn = (b) => ((system = b.messages[0]!.content), "整理した文");
  const file = "020000_B/020000_B.md";
  const sec = (await (await fetch(`${base}/section?path=${file}`)).json()) as Section;
  await (await post("run", { path: file, version: sec.version, prompt: "compose", instructions: "", start: 1, end: 3 })).text();
  assert.match(system, /前の節「A」: 新/);
  assert.match(system, /次の節「C」: 要約C/);

  const outline = "# C {030000_C}\n# A {010000_A}\n# B {020000_B}\n# D {040000_D}\n";
  await post("note", { name: "04_outline.md", text: outline, version: "" });
  const plan = (await (await fetch(`${base}/outline-plan`)).json()) as OutlinePlan;
  assert.equal((await post("outline-apply", { token: plan.token })).status, 200);
  const s = await state();
  assert.deepEqual(s.summaries.map((x) => [x.path, x.state]).slice(0, 2), [["010000_C/010000_C.md", "fresh"], ["020000_A/020000_A.md", "fresh"]]);
  assert.deepEqual(s.issues.find((x) => x.kind === "contradiction")!.sides.map((x) => [x.path, x.line]), [["020000_A/020000_A.md", 3], ["030000_B/030000_B.md", 3]]);
});
