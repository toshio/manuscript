// 構想のメモ（本のディレクトリの notes/*.md）の読み書き。本文には入らない。

import fs from "node:fs";
import path from "node:path";
import type { NoteInfo } from "../shared/types.ts";
import { HttpError } from "./errors.ts";
import { normalize, versionOf, writeFileAtomic } from "./source.ts";

function noteFile(bookDir: string, name: string): string {
  if (!/^[^./\\:*?"<>|\0-\x1f][^/\\:*?"<>|\0-\x1f]{0,99}\.md$/.test(name)) throw new HttpError(400, 'A note name must be like "ideas.md" and must not contain / \\ : * ? " < > |');
  const dir = path.join(bookDir, "notes");
  // シンボリックリンクで本の外に出ないようにする
  for (const [p, kind] of [[dir, "isDirectory"], [path.join(dir, name), "isFile"]] as const) {
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    if (st && !st[kind]()) throw new HttpError(409, `Cannot use ${path.relative(bookDir, p)}: it is not a normal file or directory`);
  }
  return path.join(dir, name);
}

export function listNotes(bookDir: string): NoteInfo[] {
  const dir = path.join(bookDir, "notes");
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".md") && !d.name.startsWith("."))
    .map((d) => ({ name: d.name, mtimeMs: fs.statSync(path.join(dir, d.name)).mtimeMs }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** まだないメモは、空の本文と空の version を返す */
export function readNote(bookDir: string, name: string): { text: string; version: string } {
  const file = noteFile(bookDir, name);
  if (!fs.existsSync(file)) return { text: "", version: "" };
  const raw = fs.readFileSync(file, "utf8");
  return { text: normalize(raw), version: versionOf(raw) };
}

/** version は、画面が読んだときの内容のもの。外で変わっていたら書かない */
export function writeNote(bookDir: string, name: string, text: string, version: string): string {
  const file = noteFile(bookDir, name);
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
  if ((raw === undefined ? "" : versionOf(raw)) !== version) throw new HttpError(409, "The note was changed outside this page, so it was not saved");
  let next = normalize(text);
  if (raw?.includes("\r\n")) next = next.replace(/\n/g, "\r\n");
  if (raw?.startsWith("\uFEFF")) next = "\uFEFF" + next;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, next);
  return versionOf(next);
}
