// 確認用の本（export/sample）を EPUB と PDF に変換する。イメージや変換の設定を変えたときに、見た目を確かめる。

import path from "node:path";
import { EXPORT_DIR, Exporter } from "../src/server/export.ts";

const root = path.resolve(import.meta.dirname, "../data");
const exporter = new Exporter(root);
const book = path.join(EXPORT_DIR, "sample");
const id = "export-sample";
for (const w of exporter.info(book, id).warnings) console.log(`Warning: ${w.path ? `${w.path}: ` : ""}${w.message}`);
for (const format of ["epub", "pdf"] as const) {
  console.log(`Making ${format}...`);
  try {
    await exporter.run(book, id, format, new AbortController().signal);
    console.log(`  ${exporter.file(id, format)}`);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
