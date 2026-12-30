import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { BookReader, headingNumber } from "../src/server/book.ts";
import { makeBook } from "./fixture.ts";

const dirs: string[] = [];
const newBook = (files?: Record<string, string>) => {
  const dir = makeBook(files);
  dirs.push(dir);
  return { dir, reader: new BookReader({ id: "b", dir }) };
};
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

test("番号の順に並べ、章・節・項を見分ける。notes/ などは読まない", async () => {
  const book = await newBook().reader.read();
  assert.equal(book.title, "データを遺す");
  assert.equal(book.kind, "technical");
  assert.deepEqual(
    book.entries.map((e) => [e.code, e.level, e.title]),
    [
      ["000000", 1, "はじめに"],
      ["030000", 1, "第3章 ドキュメント"],
      ["030100", 2, "書類"],
      ["030101", 3, "スキャナー"],
      ["080000", 1, "第7章"],
    ],
  );
});

test("検査の結果に場所が付く", async () => {
  const book = await newBook().reader.read();
  const found = book.problems.map((p) => `${p.code} ${p.path}${p.line ? ":" + p.line : ""}`).sort();
  assert.deepEqual(found, [
    "empty-section 030000_Document/030101_Scanner.md:5",
    "empty-section 080000_Legacy/080000_Legacy.md:1",
    "file-name 030000_Document/memo.md",
    "image-missing 030000_Document/030100_Paper.md:10",
    "image-short 030000_Document/030100_Paper.md:6",
    "number-in-title 030000_Document/030000_Document.md:1",
    "number-mismatch 080000_Legacy/080000_Legacy.md:1",
    "title-level 030000_Document/030000_Document.md:1",
  ]);
  assert.match(book.problems.find((p) => p.code === "image-short")!.message, /: 030100_Paper\/scan\.jpg$/);
  assert.deepEqual(book.todoList, [{ path: "030000_Document/030100_Paper.md", line: 12, text: "★あとで書く" }]);
});

test("番号の重複、違う章の番号、章の扉のファイルがないことを知らせる", async () => {
  const { reader } = newBook({ "010000_A/010100_x.md": "# x\n\na\n", "010000_A/010100_y.md": "# y\n\na\n", "010000_A/020100_z.md": "# z\n\na\n", "1_bad/a.md": "" });
  const codes = (await reader.read()).problems.map((p) => p.code).sort();
  // 画像用のディレクトリとして 030000_Document/ だけが作られるので、その章の扉もない
  assert.deepEqual(codes, ["chapter-name", "duplicate-number", "no-chapter-file", "no-chapter-file", "wrong-chapter"]);
});

test("外で変わったファイルを読み直す", async () => {
  const { dir, reader } = newBook();
  await reader.read();
  fs.writeFileSync(path.join(dir, "000000_Preface/000000_Preface.md"), "# まえがき\n\n変えた。\n");
  assert.equal((await reader.read()).entries[0]!.title, "まえがき");
  fs.rmSync(path.join(dir, "000000_Preface"), { recursive: true });
  assert.equal((await reader.read()).entries[0]!.code, "030000");
});

test("Git の未コミットの変更（本がリポジトリの下の階層にあっても）", async () => {
  const { dir } = newBook({ "book/010000_章/010000_章.md": "# 章\n\na\n", "book/020000_B/020000_B.md": "# B\n\na\n", "other.md": "" });
  const reader = new BookReader({ id: "b", dir: path.join(dir, "book") });
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "ignore" });
  git("init", "-b", "main");
  assert.deepEqual((await reader.read()).git, { branch: "main", changes: 2 });
  git("add", ".");
  git("commit", "-m", "x");
  assert.deepEqual((await reader.read()).git, { branch: "main", changes: 0 });
  fs.appendFileSync(path.join(dir, "book/010000_章/010000_章.md"), "追記\n");
  const book = await reader.read();
  assert.deepEqual(book.entries.map((e) => e.changed), [true, false]);
});

test("本のディレクトリがない、book.json が壊れている", async () => {
  assert.match((await new BookReader({ id: "x", dir: "/nonexistent/book" }).read()).error ?? "", /Cannot read/);
  const { reader } = newBook({ "book.json": "{", "010000_A/010000_A.md": "# A\n\na\n" });
  const book = await reader.read();
  assert.equal(book.error, undefined);
  assert.ok(book.problems.some((p) => p.code === "book-json"));
});

test("見出しの番号", () => {
  assert.deepEqual(headingNumber("第5章 バージョン管理"), ["5"]);
  assert.deepEqual(headingNumber("第１２章"), ["12"]);
  assert.deepEqual(headingNumber("第二十三章"), ["23"]);
  assert.deepEqual(headingNumber("7.x 検索"), ["7", "x"]);
  assert.deepEqual(headingNumber("3.1.2　項"), ["3", "1", "2"]);
  assert.equal(headingNumber("100年後のデータ"), undefined);
  assert.equal(headingNumber("2.5倍になる"), undefined);
});
