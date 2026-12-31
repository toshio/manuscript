// 構想の工程（素材 → 整理 → 本の核 → 章構成の案）のつながり。LLM は使わない。
// - 素材の 1 項目ずつに、整理したか、使わないとしたかを記録し、増えたもの・消えたものを見分ける
// - 後の工程を確かめたときの前の工程の中身を覚えておき、変わったところを出す
// 記録は SQLite に置く。消えても、整理したファイルに同じ文があれば、整理したものとみなす。

import crypto from "node:crypto";
import { diff } from "../shared/diff.ts";
import { CONCEPT, CONCEPT_FIELDS, isMaterial, OPTIONAL_FIELD, OUTLINE, readConcept, TOPICS } from "../shared/notes.ts";
import type { Idea, StageInfo, Stages, UpstreamChange } from "../shared/types.ts";
import type { Db } from "./db.ts";
import { HttpError } from "./errors.ts";
import { listNotes, readNote, writeNote } from "./notes.ts";

export type Stage = "concept" | "outline";
const FILES = { concept: CONCEPT, outline: OUTLINE } as const;
const UPSTREAM: Record<Stage, string[]> = { concept: [TOPICS], outline: [TOPICS, CONCEPT] };

const hash = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);

export interface Item extends Idea {
  /** 段落なら false */
  list: boolean;
  /** 行の範囲（0 から。end は次の行） */
  start: number;
  end: number;
}

/** メモを、いちばん上の箇条書きの 1 つ（中の箇条書きを含む）と、段落に分ける */
export function splitItems(text: string): Item[] {
  const lines = text.split("\n");
  const out: Item[] = [];
  let heading = "";
  /** まだ中身のない見出し */
  let bare: { line: number; text: string } | undefined;
  let cur: { list: boolean; start: number; end: number } | undefined;
  let fence = "";
  const add = (list: boolean, start: number, end: number, first: string) => {
    const body = [first, ...lines.slice(start + 1, end)].join("\n").trimEnd();
    if (/[^\s\-*_=]/.test(body)) out.push({ key: hash(body.replace(/\s+/g, " ").trim()), text: body, heading, list, start, end });
  };
  const close = () => {
    if (cur) add(cur.list, cur.start, cur.end, cur.list ? lines[cur.start]!.replace(/^([-*+]|\d+[.)])[ \t]+/, "") : lines[cur.start]!.trimStart());
    cur = undefined;
  };
  const closeHeading = () => {
    // 見出しだけで中身のないものは、見出しの文を 1 項目とする
    if (bare) add(false, bare.line, bare.line + 1, bare.text);
    bare = undefined;
  };
  lines.forEach((line, i) => {
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1]?.slice(0, 3);
    if (fence) {
      cur!.end = i + 1;
      if (mark === fence) fence = "";
      return;
    }
    if (line.trim() === "") {
      if (cur && !cur.list) close();
      return;
    }
    const h = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/.exec(line);
    if (h) {
      close();
      // すぐ下が、より深い見出しのときは、分類の見出しとみなす
      if (bare && h[1]!.length > (/^#+/.exec(lines[bare.line]!)?.[0].length ?? 0)) bare = undefined;
      closeHeading();
      heading = h[2]!;
      bare = { line: i, text: h[2]! };
      return;
    }
    bare = undefined;
    const blankBefore = i > 0 && lines[i - 1]!.trim() === "";
    if (/^([-*+]|\d+[.)])[ \t]+/.test(line)) {
      close();
      cur = { list: true, start: i, end: i + 1 };
    } else if (cur && (/^[ \t]/.test(line) || !blankBefore)) cur.end = i + 1;
    else {
      close();
      cur = { list: false, start: i, end: i + 1 };
    }
    if (mark) fence = mark;
  });
  close();
  closeHeading();
  return out;
}

/** 整理したファイルの、話題の名前と項目 */
export function readTopics(text: string): { name: string; items: Item[] }[] {
  const items = splitItems(text);
  const names = text.split("\n").flatMap((l) => /^#[ \t]+(.*?)[ \t#]*$/.exec(l)?.[1] ?? []);
  // 中身のない見出しは、項目でなく空の話題
  return [...new Set(names)].map((name) => ({ name, items: items.filter((x) => x.heading === name && x.text !== name) }));
}

const bullet = (text: string, list: boolean) => {
  const [first, ...rest] = text.split("\n");
  return [`- ${first}`, ...rest.map((l) => (list || l.trim() === "" ? l : `  ${l}`))].join("\n");
};

/** 項目を、話題（# 見出し）の終わりに足す。話題がなければ作る。ほかの部分は変えない */
export function addToTopics(text: string, adds: { topic: string; items: Item[] }[]): string {
  let lines = text.trimEnd() === "" ? [] : text.trimEnd().split("\n");
  for (const { topic, items } of adds) {
    if (items.length === 0) continue;
    const added = items.map((x) => bullet(x.text, x.list));
    const at = lines.findIndex((l) => /^#[ \t]+(.*?)[ \t#]*$/.exec(l)?.[1] === topic);
    if (at < 0) {
      lines.push(...(lines.length ? [""] : []), `# ${topic}`, "", ...added);
      continue;
    }
    let end = lines.findIndex((l, i) => i > at && /^#[ \t]/.test(l));
    if (end < 0) end = lines.length;
    let last = end;
    while (last > at + 1 && lines[last - 1]!.trim() === "") last--;
    lines = [...lines.slice(0, last), ...(last === at + 1 ? [""] : []), ...added, ...(end < lines.length ? ["", ...lines.slice(end)] : [])];
  }
  return lines.join("\n") + "\n";
}

/** すべての素材の項目。同じ文は 1 つにまとめる */
export function materials(dir: string): Item[] {
  const all = listNotes(dir).filter((n) => isMaterial(n.name)).flatMap((n) => splitItems(readNote(dir, n.name).text));
  return [...new Map(all.toReversed().map((x) => [x.key, x])).values()].toReversed();
}

const conceptEmpty = (text: string) => {
  const c = readConcept(text);
  return CONCEPT_FIELDS.map((f) => f.title).filter((t) => t !== OPTIONAL_FIELD && !c.get(t));
};
/** 工程の中身。項目がどれも空の核は、まだないものとして扱う */
function content(dir: string, name: string): string {
  const { text } = readNote(dir, name);
  return text.trim() === "" || (name === CONCEPT && [...readConcept(text).values()].every((v) => v === "")) ? "" : text;
}
const upstream = (dir: string, stage: Stage) => Object.fromEntries(UPSTREAM[stage].map((n) => [n, content(dir, n)]));

function stageInfo(dir: string, stage: Stage, base: Record<string, string>): StageInfo {
  const now = upstream(dir, stage);
  const started = content(dir, FILES[stage]) !== "";
  const changes: UpstreamChange[] = [];
  for (const [name, text] of Object.entries(now)) {
    const rows = (s: string) => s.split("\n").filter((l) => l.trim() !== "");
    const ops = diff(rows(base[name] ?? ""), rows(text));
    const get = (type: string) => ops.flatMap((o) => (o.type === type ? o.items : []));
    const [added, removed] = [get("add"), get("del")];
    if (started && added.length + removed.length > 0) changes.push({ name, added, removed });
  }
  return { started, changes, token: hash(JSON.stringify(now)) };
}

export function readStages(dir: string, book: string, db: Db): Stages {
  const items = materials(dir);
  const keys = new Set(items.map((x) => x.key));
  const topics = content(dir, TOPICS);
  const inTopics = new Set(splitItems(topics).map((x) => x.key));
  // 整理したファイルを消したら、はじめから整理し直せるようにする
  const rows = db.ideas(book).filter((r) => r.state === "left" || topics !== "");
  const known = new Set(rows.map((r) => r.key));
  const concept = readNote(dir, CONCEPT).text;
  return {
    ideas: items.length,
    topics: {
      names: readTopics(topics).map((t) => t.name),
      fresh: items.filter((x) => !known.has(x.key) && !inTopics.has(x.key)).map(({ key, text, heading }) => ({ key, text, heading })),
      gone: rows.filter((r) => r.state === "placed" && !keys.has(r.key)).map((r) => ({ key: r.key, text: r.text, found: inTopics.has(r.key) })),
      left: rows.filter((r) => r.state === "left" && keys.has(r.key)).map(({ key, text }) => ({ key, text })),
    },
    concept: { ...stageInfo(dir, "concept", db.stageBase(book, "concept")), empty: conceptEmpty(concept) },
    outline: stageInfo(dir, "outline", db.stageBase(book, "outline")),
  };
}

/** 選んだ素材を、原文のまま整理したファイルに足す。使わないとしたものは記録だけする */
export function placeIdeas(dir: string, book: string, db: Db, r: { version: string; adds: { topic: string; keys: string[] }[]; leave: string[] }): void {
  const items = new Map(materials(dir).map((x) => [x.key, x]));
  const get = (key: string) => {
    const x = items.get(key);
    if (!x) throw new HttpError(409, "The ideas were changed after they were sorted, so nothing was written. Sort them again");
    return x;
  };
  const adds = r.adds.map(({ topic, keys }) => ({ topic: topic.replace(/[\s#]+/g, " ").trim(), items: keys.map(get) }));
  if (adds.some((a) => a.topic === "")) throw new HttpError(400, "A topic has no name");
  const left = r.leave.map(get);
  const { text } = readNote(dir, TOPICS);
  if (adds.some((a) => a.items.length)) writeNote(dir, TOPICS, addToTopics(text, adds), r.version);
  // 手で写してあったものも記録し、素材が変わったときに分かるようにする
  const inTopics = new Set(splitItems(text).map((x) => x.key));
  const placed = [...items.values()].filter((x) => inTopics.has(x.key));
  db.saveIdeas(book, [
    ...[...placed, ...adds.flatMap((a) => a.items)].map(({ key, text }) => ({ key, text, state: "placed" as const })),
    ...left.map(({ key, text }) => ({ key, text, state: "left" as const })),
  ]);
}

/** remove: 素材から消えたものを、整理したほうからも消す。keep: 残す。restore: 使わないとしたものを、まだ整理していないものに戻す */
export function updateIdea(dir: string, book: string, db: Db, key: string, action: string): void {
  if (!["remove", "keep", "restore"].includes(action)) throw new HttpError(400, "Bad request: action");
  if (action === "remove") {
    const { text, version } = readNote(dir, TOPICS);
    const found = splitItems(text).filter((x) => x.key === key);
    if (found.length === 0) throw new HttpError(409, "The text was changed in the topics. Edit it by hand");
    const drop = new Set(found.flatMap((x) => Array.from({ length: x.end - x.start }, (_, i) => x.start + i)));
    writeNote(dir, TOPICS, text.split("\n").filter((_, i) => !drop.has(i)).join("\n"), version);
  }
  db.deleteIdea(book, key);
}

/** 後の工程を、いまの前の工程で確かめたことにする */
export function confirmStage(dir: string, book: string, db: Db, stage: string, token?: string): void {
  if (!Object.hasOwn(UPSTREAM, stage)) throw new HttpError(400, "Bad request: stage");
  const now = upstream(dir, stage as Stage);
  if (token !== undefined && token !== hash(JSON.stringify(now))) throw new HttpError(409, "The earlier steps were changed again. Check the new changes");
  db.saveStageBase(book, stage, now);
}

/** メモを保存する。後の工程をはじめて書いたときは、いまの前の工程をもとにしたとみなす */
export function saveNote(dir: string, book: string, db: Db, name: string, text: string, version: string): string {
  const stage = (Object.keys(FILES) as Stage[]).find((s) => FILES[s] === name);
  const started = stage && content(dir, name) !== "";
  const next = writeNote(dir, name, text, version);
  if (stage && !started && content(dir, name) !== "") confirmStage(dir, book, db, stage);
  return next;
}
