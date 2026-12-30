// 原稿のファイルの行を置き換える。変えない行は、改行コード（CRLF・LF）や BOM も含めて 1 バイトも変えない。

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** ファイルの中身を見分ける値。画面が見ている内容と、いまのファイルが同じかを確かめる */
export function versionOf(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

/** BOM を除き、改行を LF にそろえた本文。画面と LLM にはこれを渡す */
export function normalize(raw: string): string {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n|\r/g, "\n");
}

export type Replaced = { raw: string; line: number; /** 指定された行で見つかった */ exact: boolean };

/**
 * original（行の並び）を replacement に置き換えた中身を返す。見つからない、または 1 か所に決まらなければ undefined。
 * line があれば、まずその行を確かめる。なければ（外で変わっていれば）全体から 1 か所だけのときに限る
 */
export function replaceLines(raw: string, original: string, replacement: string, line?: number): Replaced | undefined {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const parts = raw.slice(bom.length).split(/(\r\n|\r|\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0).map((text, i) => ({ text, eol: parts[i * 2 + 1] ?? "" }));
  const want = original.split("\n");
  if (original.trim() === "") return undefined;
  const matches = (at: number) => at >= 0 && at + want.length <= lines.length && want.every((s, i) => lines[at + i]!.text === s);

  let at = line === undefined ? -1 : line - 1;
  const exact = matches(at);
  if (!exact) {
    const found = lines.flatMap((_, i) => (matches(i) ? [i] : []));
    if (found.length !== 1) return undefined;
    at = found[0]!;
  }
  const eol = lines.find((l) => l.eol)?.eol ?? "\n";
  const lastEol = lines[at + want.length - 1]!.eol;
  const next = replacement === "" ? [] : replacement.split("\n");
  const added = next.map((text, i) => ({ text, eol: i === next.length - 1 ? lastEol : eol }));
  lines.splice(at, want.length, ...added);
  return { raw: bom + lines.map((l) => l.text + l.eol).join(""), line: at + 1, exact };
}

/** 一時ファイルに書いてから名前を変える */
export function writeFileAtomic(file: string, text: string): void {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  const mode = fs.statSync(file, { throwIfNoEntry: false })?.mode;
  try {
    fs.writeFileSync(tmp, text, mode === undefined ? {} : { mode });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
