import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { parseConfig } from "../src/server/config.ts";
import { Db } from "../src/server/db.ts";
import { assembleBook, bookNumbers, Exporter, normalizeTitle, pandocDefaults, runDocker } from "../src/server/export.ts";
import { createServer } from "../src/server/server.ts";
import { makeBook } from "./fixture.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-export-"));
const dirs = [tmp];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const book = (files?: Record<string, string>) => {
  const dir = makeBook(files);
  dirs.push(dir);
  return dir;
};

/** docker のまねをするコマンド。引数を記録し、run のときだけ script を動かす（$dir は作業用のディレクトリ） */
let count = 0;
function fakeDocker(script: string): { command: string; log: string } {
  const command = path.join(tmp, `docker${++count}`);
  const log = `${command}.log`;
  fs.writeFileSync(
    command,
    `#!/bin/sh
echo "$@" >> '${log}'
[ "$1" = run ] || exit 0
for a in "$@"; do case "$a" in type=bind,source=*) dir="\${a#type=bind,source=}"; dir="\${dir%,target=*}";; esac; done
${script}
`,
    { mode: 0o755 },
  );
  return { command, log };
}
const never = new AbortController().signal;

test("章・節・項の番号", () => {
  const files = ["000000 Preface", "010000 A", "010100 B", "010101 C", "010103 D", "010500 E", "030000 F", "030100 G", "900000 Afterword", "900100 X", "910000 Appendix", "910100 Y", "920000 AppendixTools"];
  assert.deepEqual(
    bookNumbers(files.map((f) => ({ code: f.slice(0, 6), name: f.slice(7) }))),
    ["", "第1章", "1.1", "1.1.1", "1.1.2", "1.2", "第2章", "2.1", "", "", "付録A", "A.1", "付録B"],
  );
});

test("題名をそろえ、手で書いた番号を除く", () => {
  assert.equal(normalizeTitle("## 第3章 形式\n\n### 中\n", "X"), "# 形式\n\n## 中\n");
  assert.equal(normalizeTitle("# 3.1 書類\n\n## 中\n", "X"), "# 書類\n\n## 中\n");
  assert.equal(normalizeTitle("# 3 つの方法\n", "X"), "# 3 つの方法\n");
  assert.equal(normalizeTitle("# 2026年の話\n", "X"), "# 2026年の話\n");
  assert.equal(normalizeTitle("# 第7章\n\n文\n", "Legacy"), "# Legacy\n\n文\n");
  assert.equal(normalizeTitle("本文だけ\n", "Name"), "# Name\n\n本文だけ\n");
});

test("原稿をまとめる", () => {
  const dir = book();
  const before = fs.readFileSync(path.join(dir, "030000_Document/030100_Paper.md"), "utf8");
  const b = assembleBook(dir, "b");
  assert.equal(b.settings.title, "データを遺す");
  assert.deepEqual(b.sources.map((s) => /level=(\d) number=(\S+?)-->/.exec(s.text)!.slice(1).join(" ")), ["1 -", "1 第1章", "2 1.1", "3 1.1.1", "1 第2章"]);
  assert.deepEqual(b.images.map((i) => [path.relative(fs.realpathSync(dir), fs.realpathSync(i.file)), i.name]), [["030000_Document/030100_Paper/scan.jpg", "0001.jpg"]]);
  assert.match(b.sources[2]!.text, /!\[正しい\]\(img\/0001\.jpg\)/);
  assert.match(b.sources[3]!.text, /\[書類\]\(book:0003\)/);
  const messages = b.warnings.map((w) => w.message);
  assert.ok(messages.includes("Image not found: none.jpg"));
  assert.ok(messages.includes("★ marks are left: 1"));
  assert.equal(fs.readFileSync(path.join(dir, "030000_Document/030100_Paper.md"), "utf8"), before);
});

test("book.json の設定。おかしな値は知らせて、既定の値を使う", () => {
  // 030000 は、画像のフォルダーをいつも作る makeBook に合わせたもの
  const files = { "030000_Document/030000_Document.md": "# 章\n" };
  const good = assembleBook(book({ ...files, "book.json": '{"title":"題","export":{"paper":"a4","numbering":false,"tocDepth":3}}' }), "b");
  assert.deepEqual([good.settings.paper, good.settings.numbering, good.settings.tocDepth, good.warnings], ["a4", false, 3, []]);
  assert.match(good.sources[0]!.text, /number=--->/);
  const bad = assembleBook(book({ ...files, "book.json": '{"title":"題","cover":"../x.png","export":{"paper":"b5","tocDepth":9}}' }), "b");
  assert.deepEqual([bad.settings.paper, bad.settings.tocDepth, bad.settings.cover, bad.warnings.length], ["a5", 2, "", 3]);
  // 書名の記号が、オプションや記法として読まれない
  const odd = assembleBook(book({ ...files, "book.json": '{"title":"--x: *a*"}' }), "b");
  assert.equal((pandocDefaults(odd, "epub") as { metadata: { title: string } }).metadata.title, "--x: *a*");
});

test("docker の起動と、できたファイル", async () => {
  const dir = book();
  const { command, log } = fakeDocker('ls "$dir" "$dir/src" "$dir/img" > "$dir/out.epub"');
  const root = path.join(tmp, "ok");
  const e = new Exporter(root, command);
  assert.deepEqual(e.info(dir, "b").files, []);
  await e.run(dir, "b", "epub", never);
  const made = fs.readFileSync(e.file("b", "epub"), "utf8");
  for (const name of ["build.sh", "book.lua", "epub.json", "0001.md", "0001.jpg"]) assert.ok(made.includes(name), name);
  assert.deepEqual(fs.readdirSync(path.join(root, "b")), ["book.epub"]);
  assert.equal(e.info(dir, "b").files[0]!.format, "epub");
  const args = fs.readFileSync(log, "utf8");
  for (const a of ["--rm", "--network none", "--cap-drop ALL", "--pull never", "sh build.sh epub"]) assert.ok(args.includes(a), a);
});

test("変換の失敗を知らせ、前のファイルを残す", async () => {
  const dir = book();
  const root = path.join(tmp, "ng");
  const run = (script: string) => new Exporter(root, fakeDocker(script).command).run(dir, "b", "pdf", never);
  await run('echo old > "$dir/out.pdf"');
  await assert.rejects(run('echo "! LaTeX Error: x" >&2; exit 43'), /The conversion failed:[^]*LaTeX Error: x/);
  await assert.rejects(run('echo "docker: Error response from daemon: No such image: manuscript-export:1" >&2; exit 125'), /npm run export-image/);
  await assert.rejects(run('echo "permission denied while trying to connect to the Docker daemon socket" >&2; exit 126'), /docker group/);
  await assert.rejects(run("exit 0"), /no file was made/);
  await assert.rejects(new Exporter(root, path.join(tmp, "none")).run(dir, "b", "pdf", never), /Docker was not found/);
  assert.equal(fs.readFileSync(path.join(root, "b/book.pdf"), "utf8"), "old\n");
});

test("止めるとコンテナーも止める", async () => {
  const { command, log } = fakeDocker("exec sleep 30");
  const stop = new AbortController();
  const done = assert.rejects(runDocker(command, tmp, "pdf", stop.signal), /Stopped/);
  while (!fs.existsSync(log)) await new Promise((r) => setTimeout(r, 10));
  stop.abort();
  await done;
  for (let i = 0; i < 200 && !/^kill /m.test(fs.readFileSync(log, "utf8")); i++) await new Promise((r) => setTimeout(r, 10));
  const lines = fs.readFileSync(log, "utf8").split("\n");
  assert.equal(lines[1], `kill ${/--name (\S+)/.exec(lines[0]!)![1]}`);
});

test("出力の API（LLM の設定はいらない）", async () => {
  const dir = book({ "010000_A/010000_A.md": "# 章\n", "book.json": '{"title":"題/名 (1)"}' });
  const { command } = fakeDocker('[ -e "$dir/../hold" ] && sleep 0.5; echo made > "$dir/out.pdf"');
  const root = path.join(tmp, "api");
  const server = createServer({ config: parseConfig({ books: [{ id: "b", dir }] }, "/"), db: new Db(":memory:"), exporter: new Exporter(root, command) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (format: string) => fetch(`${base}/api/books/b/export`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ format }) });
  try {
    assert.equal((await fetch(`${base}/api/books/b/download/pdf`)).status, 404);
    assert.equal((await post("docx")).status, 400);
    assert.equal((await post("constructor")).status, 400);
    fs.mkdirSync(path.join(root, "b"), { recursive: true });
    fs.writeFileSync(path.join(root, "b/hold"), "");
    const first = await post("pdf");
    assert.equal((await post("pdf")).status, 409);
    assert.equal(await first.text(), '{"type":"exported"}\n');
    assert.equal(((await (await fetch(`${base}/api/books/b/export`)).json()) as { files: unknown[] }).files.length, 1);
    const file = await fetch(`${base}/api/books/b/download/pdf`);
    assert.equal(file.headers.get("content-type"), "application/pdf");
    assert.equal(file.headers.get("content-disposition"), `attachment; filename="book.pdf"; filename*=UTF-8''${encodeURIComponent("題_名 ")}%281%29.pdf`);
    assert.equal(await file.text(), "made\n");
  } finally {
    (server as http.Server).close();
  }
});
