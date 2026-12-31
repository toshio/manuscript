import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { BookReader } from "../src/server/book.ts";
import { applyPlan, assignNumbers, outlineFromBook, parseOutline, planOutline, rewriteLinks, slugOf } from "../src/server/outline.ts";
import { makeBook } from "./fixture.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function newBook(files: Record<string, string>, outline = ""): { dir: string; reader: BookReader } {
  const dir = makeBook({ ...files, "notes/04_outline.md": outline });
  dirs.push(dir);
  // fixture が作る 030000_Document の画像は、使うテストだけに残す
  if (!Object.keys(files).some((f) => f.startsWith("030000_Document/"))) fs.rmSync(path.join(dir, "030000_Document"), { recursive: true });
  return { dir, reader: new BookReader({ id: "b", dir }) };
}
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const p = path.join(d.parentPath, d.name);
    out[path.relative(dir, p)] = d.isFile() ? fs.readFileSync(p, "utf8") : "<dir>";
  }
  return out;
}
const setOutline = (dir: string, text: string) => fs.writeFileSync(path.join(dir, "notes/04_outline.md"), text);
async function apply(reader: BookReader, onRenamed: (r: { from: string; to: string }[]) => void = () => {}) {
  const plan = await planOutline(reader);
  assert.deepEqual(plan.errors, []);
  applyPlan(reader, plan, onRenamed);
  return plan;
}
const files = (dir: string) => Object.entries(tree(dir)).filter(([p, t]) => t !== "<dir>" && !p.startsWith("notes")).map(([p]) => p).sort();

const SAMPLE = {
  "book.json": '{"title": "本", "status": {"030000_Document/030100_Paper.md": "draft"}}',
  "000000_Preface/000000_Preface.md": "# はじめに\n\n[書類](../030000_Document/030100_Paper.md)\n",
  "010000_Data/010000_Data.md": "# 第1章 データ\n\nあ\n",
  "010000_Data/010100_Format.md": "# 1.1 形式\n\nあ\n",
  "030000_Document/030000_Document.md": "# 文書\r\n\r\n![図](030100_Paper/scan.jpg)\r\n",
  "030000_Document/030100_Paper.md": "# 書類\n\n![図](030100_Paper/scan.jpg) ![短い](scan.jpg) [本](https://example.com/030100_Paper/scan.jpg)\n\n```\n![図](030100_Paper/scan.jpg)\n```\n\n[a]: <../010000_Data/010100_Format.md>\n",
  "030000_Document/030200_Diary.md": "# 日記\n\nあ\n",
  "030000_Document/memo.txt": "残す",
};

test("何もない本から、案のとおりにファイルを作る", async () => {
  const { dir, reader } = newBook({}, "前置き\n\n# はじめに {Preface}\n\n# データ {Data}\n\n- 要点1\n  - 細かい点\n\n## 形式 {Data Format}\n### 画像\n- ★例\n\n# 付録 {Appendix}\n");
  const plan = await apply(reader);
  assert.deepEqual(plan.renames, []);
  assert.deepEqual(files(dir), [
    "000000_Preface/000000_Preface.md",
    "010000_Data/010000_Data.md",
    "010000_Data/010100_Data_Format.md",
    "010000_Data/010101_画像.md",
    "900000_Appendix/900000_Appendix.md",
  ]);
  assert.equal(tree(dir)["010000_Data/010000_Data.md"], "# データ\n\n- 要点1\n  - 細かい点\n");
  assert.match(tree(dir)["notes/04_outline.md"]!, /^前置き\n\n# はじめに \{000000_Preface\}[\s\S]*### 画像 \{010101_画像\}/);
  // もう一度確かめると、することがない
  const again = await planOutline(reader);
  assert.deepEqual([again.creates, again.renames, again.errors], [[], [], []]);
});

test("今の原稿から案を作ると、何も変わらない（番号が飛んでいても）", async () => {
  const { dir, reader } = newBook(SAMPLE);
  const text = outlineFromBook(reader);
  assert.match(text, /^# はじめに \{000000_Preface\}\n\n# データ \{010000_Data\}\n\n## 形式 \{010100_Format\}/);
  setOutline(dir, text);
  const plan = await planOutline(reader);
  assert.deepEqual([plan.errors, plan.warnings, plan.creates, plan.renames, plan.dirMoves], [[], [], [], [], []]);
});

test("章を入れ替えると、ファイル・画像・リンク・状態をまとめて変える", async () => {
  const { dir, reader } = newBook(
    SAMPLE,
    "# はじめに {000000_Preface}\n# 文書 {030000_Document}\n## 日記 {030200_Diary}\n## 書類 {030100_Paper}\n# データ {010000_Data}\n## 新しい節 {New}\n## 形式 {010100_Format}\n",
  );
  let renamed: { from: string; to: string }[] = [];
  const plan = await apply(reader, (r) => (renamed = r));
  assert.deepEqual(files(dir), [
    "000000_Preface/000000_Preface.md",
    "010000_Document/010000_Document.md",
    "010000_Document/010100_Diary.md",
    "010000_Document/010200_Paper.md",
    "010000_Document/010200_Paper/scan.jpg",
    "010000_Document/memo.txt",
    "020000_Data/020000_Data.md",
    "020000_Data/020100_New.md",
    "020000_Data/020200_Format.md",
    "book.json",
  ]);
  const t = tree(dir);
  assert.equal(t["000000_Preface/000000_Preface.md"], "# はじめに\n\n[書類](../010000_Document/010200_Paper.md)\n");
  assert.equal(t["010000_Document/010000_Document.md"], "# 文書\r\n\r\n![図](010200_Paper/scan.jpg)\r\n");
  assert.equal(
    t["010000_Document/010200_Paper.md"],
    "# 書類\n\n![図](010200_Paper/scan.jpg) ![短い](scan.jpg) [本](https://example.com/030100_Paper/scan.jpg)\n\n```\n![図](030100_Paper/scan.jpg)\n```\n\n[a]: <../020000_Data/020200_Format.md>\n",
  );
  assert.deepEqual(JSON.parse(t["book.json"]!).status, { "010000_Document/010200_Paper.md": "draft" });
  assert.ok(renamed.some((r) => r.from === "010000_Data/010100_Format.md" && r.to === "020000_Data/020200_Format.md"));
  assert.ok(plan.warnings.some((w) => /Git/.test(w)));
  assert.equal(fs.existsSync(path.join(dir, ".manuscript-move")), false);
  const book = await reader.read();
  assert.deepEqual(book.problems.filter((p) => p.code === "image-missing"), []);
});

test("節を別の章に移す、章を節にする", async () => {
  const { dir, reader } = newBook(SAMPLE, "# はじめに {000000_Preface}\n# データ {010000_Data}\n## 書類 {030100_Paper}\n### 文書 {030000_Document}\n## 形式 {010100_Format}\n### 日記 {030200_Diary}\n");
  await apply(reader);
  assert.deepEqual(files(dir).filter((f) => f.startsWith("0")), [
    "000000_Preface/000000_Preface.md",
    "010000_Data/010000_Data.md",
    "010000_Data/010100_Paper.md",
    "010000_Data/010100_Paper/scan.jpg",
    "010000_Data/010101_Document.md",
    "010000_Data/010200_Format.md",
    "010000_Data/010201_Diary.md",
    // 原稿でないファイルが残っているので、元のディレクトリは消さない
    "030000_Document/memo.txt",
  ]);
  assert.match(tree(dir)["010000_Data/010101_Document.md"]!, /\(010100_Paper\/scan.jpg\)/);
});

test("途中で失敗したら、すべて元に戻す", async () => {
  const { dir, reader } = newBook(SAMPLE, "# 文書 {030000_Document}\n## 日記 {030200_Diary}\n## 書類 {030100_Paper}\n## 新 {New}\n# データ {010000_Data}\n## 形式 {010100_Format}\n# はじめに {000000_Preface}\n# 新章 {NewChapter}\n");
  const before = tree(dir);
  const plan = await planOutline(reader);
  assert.deepEqual(plan.errors, []);
  assert.throws(() => applyPlan(reader, plan, () => { throw new Error("boom"); }), /put back as it was: boom/);
  assert.deepEqual(tree(dir), before);
  // 計画のあとに、行き先に別のファイルができていた
  fs.mkdirSync(path.join(dir, "010000_Document"));
  assert.throws(() => applyPlan(reader, plan, () => {}), /already exists/);
  fs.rmdirSync(path.join(dir, "010000_Document"));
  assert.deepEqual(tree(dir), before);
});

test("どの並べ替えでも、中身を失わず、リンクも切れない（ランダム）", async () => {
  let seed = 3;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const src: Record<string, string> = {};
  for (const c of [1, 2, 4]) {
    const cd = `0${c}0000_C${c}`;
    for (const [code, name] of [[`0${c}0000`, `C${c}`], [`0${c}0100`, `S${c}a`], [`0${c}0300`, `S${c}b`], [`0${c}0301`, `I${c}`]]) {
      src[`${cd}/${code}_${name}.md`] = `# ${name}\n\n![](${code}_${name}/x.jpg) [前](../010000_C1/010300_S1b.md)\n`;
      src[`${cd}/${code}_${name}/x.jpg`] = `image ${name}`;
    }
  }
  const { dir, reader } = newBook(src);
  for (let n = 0; n < 60; n++) {
    const nodes = parseOutline(outlineFromBook(reader));
    for (let i = nodes.length - 1; i > 0; i--) {
      const j = rnd(i + 1);
      [nodes[i], nodes[j]] = [nodes[j]!, nodes[i]!];
    }
    let level = 0;
    const text = nodes.map((x) => `${"#".repeat((level = 1 + rnd(Math.min(level + 1, 3))))} ${x.title} {${x.ref}}`).join("\n");
    setOutline(dir, text);
    await apply(reader);
    const book = await reader.read();
    assert.deepEqual(book.entries.map((e) => e.title), nodes.map((x) => x.title), text);
    assert.deepEqual(book.problems, []);
    for (const e of book.entries) {
      const s = reader.readSection(e.path)!;
      assert.equal(fs.readFileSync(path.join(dir, e.path.slice(0, -3), "x.jpg"), "utf8"), `image ${e.title}`);
      const link = /\[前\]\(([^)]*)\)/.exec(s)![1]!;
      assert.match(fs.readFileSync(path.join(dir, path.dirname(e.path), link), "utf8"), /^# S1b/);
    }
  }
});

test("できないことは、理由を出して止める", async () => {
  const { dir, reader } = newBook(SAMPLE);
  const errors = async (text: string) => {
    setOutline(dir, text);
    return (await planOutline(reader)).errors.join("\n");
  };
  assert.match(await errors("- 箇条書きだけ"), /no headings/);
  assert.match(await errors("## 節 {A}"), /needs a "#"/);
  assert.match(await errors("# 章 {A}\n### 項 {B}"), /needs a "##"/);
  assert.match(await errors("# a {010000_Data}\n# b {010000_Data}"), /used twice/);
  assert.match(await errors("# 文書 {030000_Document}\n# データ {010000_Data}"), /not in the outline.*000000_Preface/);
  assert.match(await errors("# 新 {New}"), /same number as 010000_Data/);
  assert.match(await errors("# 章 {A}\n## 節 {B}\n## 節 {060200_C}\n# {X}"), /no title/);
  fs.mkdirSync(path.join(dir, ".manuscript-move"));
  assert.match(await errors(outlineFromBook(reader)), /left over/);
});

test("番号、名前、リンクの小さな決まり", () => {
  assert.deepEqual(assignNumbers([1, 2, 7], 1), [1, 2, 7]);
  assert.deepEqual(assignNumbers([1, 2, undefined], 1), [1, 2, 3]);
  assert.deepEqual(assignNumbers([1, undefined, 2], 1), [1, 2, 3]);
  assert.deepEqual(assignNumbers([1, undefined, 5], 1), [1, 2, 5]);
  assert.deepEqual(assignNumbers([3, 1], 1), [1, 2]);
  assert.equal(slugOf("../a/b: c?"), "a_b_c");
  assert.equal(slugOf("..."), "Untitled");
  assert.equal(rewriteLinks("[a](x(1).md) `[a](x.md)` ![b](<x y.md> \"t\")", () => "z"), "[a](z) `[a](x.md)` ![b](<z> \"t\")");
});
