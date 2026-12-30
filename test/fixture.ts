// テスト用の小さな本。書きかけの原稿によくある乱れをわざと入れてある

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const FILES: Record<string, string> = {
  "book.json": '{"title": "データを遺す", "author": "著者", "kind": "technical"}',
  "README.md": "# 本文ではない\n",
  "notes/ideas.md": "- 本文ではない ★\n",
  "000000_Preface/000000_Preface.md": "# はじめに\n\n本文です。\n",
  "030000_Document/030000_Document.md": "## 第3章 ドキュメント\n\n章の扉。\n",
  "030000_Document/030100_Paper.md":
    "# 書類\n\n<ruby>Git<rt>ギット</rt></ruby>と`code`。\n\n1 枚目\n![](scan.jpg)\n\n![正しい](030100_Paper/scan.jpg)\n\n![](none.jpg)\n\n★あとで書く\n\n```\n★これは数えない\n```\n",
  "030000_Document/030101_Scanner.md": "# スキャナー\n\n[書類](030100_Paper.md)を参照。\n\n## 空の節\n\n## 次の節\n\n文。\n",
  "030000_Document/memo.md": "読まないファイル\n",
  "080000_Legacy/080000_Legacy.md": "# 第7章 \n",
};

export function makeBook(files: Record<string, string> = FILES): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-test-"));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const images = path.join(dir, "030000_Document/030100_Paper");
  fs.mkdirSync(images, { recursive: true });
  fs.writeFileSync(path.join(images, "scan.jpg"), "jpg");
  return dir;
}
