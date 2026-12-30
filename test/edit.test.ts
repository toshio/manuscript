import assert from "node:assert/strict";
import { test } from "node:test";
import { diff, hunks } from "../src/shared/diff.ts";
import { cautionsFor, locateQuote, parseFindings, splitParts } from "../src/server/assist.ts";
import { cleanAnswer } from "../src/server/llm.ts";
import { normalize, replaceLines } from "../src/server/source.ts";

test("行の置き換え: ほかの行の改行コードと BOM を変えない", () => {
  const raw = "\uFEFFa\r\nb\r\nc\nd";
  assert.deepEqual(replaceLines(raw, "b", "x\ny", 2), { raw: "\uFEFFa\r\nx\r\ny\r\nc\nd", line: 2, exact: true });
  assert.equal(replaceLines(raw, "d", "z", 4)!.raw, "\uFEFFa\r\nb\r\nc\nz");
  assert.equal(replaceLines(raw, "b\nc", "", 2)!.raw, "\uFEFFa\r\nd");
});

test("行の置き換え: 行がずれていれば探し、1 か所に決まらなければ書かない", () => {
  assert.deepEqual(replaceLines("new\na\nb\n", "b", "x", 1), { raw: "new\na\nx\n", line: 3, exact: false });
  assert.equal(replaceLines("b\na\nb\n", "b", "x"), undefined);
  assert.equal(replaceLines("b\na\nb\n", "b", "x", 3)!.raw, "b\na\nx\n");
  assert.equal(replaceLines("a\n", "b", "x", 1), undefined);
  assert.equal(replaceLines("abc\n", "b", "x"), undefined);
  assert.equal(replaceLines("a\n\nb\n", "", "x", 2), undefined);
});

test("差分は、del を除くと後、add を除くと前になる", () => {
  const a = [..."今日はは良い天気です。"];
  const b = [..."今日は、とても良い天気でした。"];
  const ops = diff(a, b);
  assert.equal(ops.filter((o) => o.type !== "add").flatMap((o) => o.items).join(""), a.join(""));
  assert.equal(ops.filter((o) => o.type !== "del").flatMap((o) => o.items).join(""), b.join(""));
});

test("箇所ごとの差分", () => {
  assert.deepEqual(hunks(["a", "", "b", "", "c"], ["a", "", "B", "", "c"], 10), [{ line: 12, original: "b", replacement: "B" }]);
  // 追加だけなら、近くの空でない行を含める
  assert.deepEqual(hunks(["a", "", "c"], ["a", "", "b", "", "c"], 1), [{ line: 1, original: "a\n", replacement: "a\n\nb\n" }]);
  assert.deepEqual(hunks(["a"], ["x", "", "a"], 1), [{ line: 1, original: "a", replacement: "x\n\na" }]);
  // 空行だけの違いは出さない
  assert.deepEqual(hunks(["a", "b"], ["a", "", "b"], 1), []);
});

test("差分をすべて取り込むと、空行を除いて提案どおりになる（ランダム）", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const text = () => Array.from({ length: 1 + rnd(12) }, () => ["", "", "a", "b", "c", "d"][rnd(6)]!);
  for (let n = 0; n < 5000; n++) {
    const a = ["head", ...text()];
    const b = text();
    let raw = a.join("\n");
    let shift = 0;
    for (const h of hunks(a, b, 1)) {
      const done = replaceLines(raw, h.original, h.replacement, h.line + shift);
      assert.ok(done?.exact, JSON.stringify({ a, b, h }));
      raw = done.raw;
      shift += (h.replacement === "" ? 0 : h.replacement.split("\n").length) - h.original.split("\n").length;
    }
    const words = (s: string[]) => s.filter(Boolean).join();
    assert.equal(words(raw.split("\n")), words(b), JSON.stringify({ a, b }));
  }
});

test("大きい原稿を、見出し、段落の順に分ける", () => {
  const lines = "# 題\n\nああ\n\n## 一\n\nいい\n\nうう\n\n## 二\n\nええ".split("\n");
  const parts = splitParts(lines, 11, (t) => t.length <= 9);
  assert.deepEqual(parts.map((p) => [p.line, p.text]), [[11, "# 題\n\nああ"], [15, "## 一\n\nいい"], [19, "うう"], [21, "## 二\n\nええ"]]);
  assert.throws(() => splitParts(["長い段落です"], 5, () => false), /line 5/);
});

test("取り込む前の注意", () => {
  assert.deepEqual(cautionsFor("![](a/b.jpg) 2,000円 ★", "2000円です。★"), ["Images or links were removed: a/b.jpg"]);
  assert.deepEqual(cautionsFor("昔のこと", "1998年のこと"), ["Numbers that are not in the original: 1998"]);
  assert.equal(cautionsFor("```js\na\n```", "```js\nb\n```").length, 1);
  assert.deepEqual(cautionsFor("- a\n- b", "1. a\n2. b"), []);
});

test("LLM の応答の読み取り", () => {
  assert.equal(cleanAnswer("<think>\n考え\n</think>\n```markdown\n本文\n```"), "本文");
  assert.equal(cleanAnswer("```js\na\n```", "```js\nb\n```"), "```js\na\n```");
  const one = { quote: "q", kind: "logic", reason: "r", suggestion: "s" };
  assert.deepEqual(parseFindings("```json\n" + JSON.stringify({ findings: [one] }) + "\n```"), [one]);
  assert.equal(parseFindings("指摘はありません"), undefined);
  assert.equal(parseFindings('{"findings": [{"quote": "q"}]}'), undefined);
});

test("引用した箇所の行", () => {
  const src = "# 題\n\n<ruby>Git<rt>ギット</rt></ruby>は**便利**です。\n次の行。\n";
  assert.equal(locateQuote(src, "便利です。"), 3);
  assert.equal(locateQuote(src, "次の行"), 4);
  assert.equal(locateQuote(src, "ない文"), null);
  assert.equal(normalize("\uFEFFa\r\nb\rc"), "a\nb\nc");
});
