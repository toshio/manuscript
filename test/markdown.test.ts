import assert from "node:assert/strict";
import fs from "node:fs";
import { after, test } from "node:test";
import { parseManuscript, renderMarkdown } from "../src/server/markdown.ts";
import { makeBook } from "./fixture.ts";

const bookDir = makeBook();
after(() => fs.rmSync(bookDir, { recursive: true, force: true }));
const render = (src: string) => renderMarkdown(src, { bookId: "b", bookDir, path: "030000_Document/030100_Paper.md" });

test("文字数は記法・ルビの読み・コードブロック・空白を除く", () => {
  assert.equal(parseManuscript("# 見出し\n\n**太字** と [リンク](https://example.com)\n\n- <ruby>本<rt>ほん</rt></ruby>\n\n| 表 | b |\n| - | - |\n| c | d |\n\n```\ncode\n```\n").chars, 3 + 2 + 1 + 3 + 1 + 4);
});

test("CRLF や BOM でも行番号がずれない", () => {
  const p = parseManuscript("\uFEFF# 題\r\n\r\n\r\n- a\r\n- ![](x.jpg) `★`\r\n\r\n文\r\n★ここ\r\n");
  assert.equal(p.title, "題");
  assert.deepEqual(p.images, [{ href: "x.jpg", line: 5 }]);
  assert.deepEqual(p.todos, [{ line: 8, text: "★ここ" }]);
});

test("ruby・u・br だけを有効にし、ほかの HTML は文字にする", () => {
  assert.match(render("<ruby><u>注</u><rt>ちゅう</rt></ruby><br>"), /<ruby><u>注<\/u><rt>ちゅう<\/rt><\/ruby><br>/);
  for (const src of ["<script>alert(1)</script>", "a <img src=x onerror=alert(1)> b", '<u onclick="x()">a</u>', "<code><img src=x onerror=alert(1)//", "<u><b>\n"]) {
    assert.doesNotMatch(render(src), /<(script|img|b|u )/, src);
  }
  assert.doesNotMatch(render("[a](javascript:alert(1)) ![b](javascript:alert(1))"), /(href|src)="/);
  assert.match(render("A &amp; B < C &copy;"), /A &amp; B &lt; C &copy;/);
});

test("画像と、ほかの節へのリンク", () => {
  assert.match(render("![図](030100_Paper/scan.jpg)"), /src="\/files\/b\/030000_Document\/030100_Paper\/scan.jpg" alt="図"/);
  assert.match(render("![](scan.jpg)"), /src="\/files\/b\/030000_Document\/030100_Paper\/scan.jpg"/);
  assert.match(render("![](../../secret.jpg)"), /missing-image/);
  assert.match(render("[x](030101_Scanner.md)"), /href="#\/books\/b\/030000_Document\/030101_Scanner.md"/);
  assert.doesNotMatch(render("[x](#top)"), /<a/);
});

test("ブロックに行番号が付く。参照形式のリンクも使える", () => {
  const html = render("# a\n\n文\n\n[x][1]\n\n[1]: https://example.com\n");
  assert.deepEqual([...html.matchAll(/data-line="(\d+)"/g)].map((m) => m[1]), ["1", "3", "5"]);
  assert.match(html, /href="https:\/\/example.com"/);
});
