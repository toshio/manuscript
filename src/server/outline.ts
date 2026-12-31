// 章構成の案（notes/04_outline.md）から、原稿のファイルを作り、番号を付け替える。
//
// 案の書き方:
//   # 章の題名 {030000_Document}   ← 今あるファイル
//   ## 節の題名 {Scanner}          ← 新しいファイル（英語の名前だけ。番号は自動）
//   - 書くことの要点               ← 新しいファイルの本文に入る
//
// 手順は「計画（planOutline）→ 人が確かめる → 実行（applyPlan）」。計画は何も書き換えない。

import fs from "node:fs";
import path from "node:path";
import { OUTLINE } from "../shared/notes.ts";
import type { OutlinePlan } from "../shared/types.ts";
import type { BookReader } from "./book.ts";
import { listFiles, stripHeadingNumber } from "./book.ts";
import { HttpError } from "./errors.ts";
import { parseManuscript } from "./markdown.ts";
import { resolveRef } from "./refs.ts";
import { versionOf, writeFileAtomic } from "./source.ts";
import { readNote, writeNote } from "./notes.ts";

const STAGING = ".manuscript-move";
const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*$/;
const REF = /[ \t]*\{([^{}]*)\}$/;

export interface Node {
  level: number;
  title: string;
  /** {} の中。今あるファイルの名前（拡張子なし）か、新しいファイルの英語の名前 */
  ref: string;
  /** 見出しの下の要点 */
  body: string;
  /** 0 から始まる行番号 */
  line: number;
}

export function parseOutline(text: string): Node[] {
  const nodes: Node[] = [];
  let fence = false;
  let body: string[] = [];
  const close = () => {
    const last = nodes.at(-1);
    if (last) last.body = body.join("\n").trim();
    body = [];
  };
  text.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : HEADING.exec(line);
    if (!h) {
      body.push(line);
      return;
    }
    close();
    const ref = REF.exec(h[2]!);
    nodes.push({ level: h[1]!.length, title: h[2]!.replace(REF, "").trim(), ref: ref?.[1]!.trim() ?? "", body: "", line: i });
  });
  close();
  return nodes;
}

/** ファイル名に使えない文字と、リンクの書き方と紛らわしい文字を除く */
export function slugOf(s: string): string {
  const slug = s
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\0-\x1f\s#%()[\]{}&]+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");
  return [...slug].slice(0, 60).join("") || "Untitled";
}

const two = (n: number) => String(n).padStart(2, "0");

/**
 * 同じ階層に並ぶものの番号を決める。prefs は今の番号（新しいものは undefined）。
 * 今の番号のままで順序が合えば変えず、合わなければ first から順に振り直す
 */
export function assignNumbers(prefs: (number | undefined)[], first: number): number[] {
  const out: number[] = [];
  let prev = first - 1;
  for (const p of prefs) {
    const n = p ?? prev + 1;
    if (n <= prev) return prefs.map((_, i) => first + i);
    out.push(n);
    prev = n;
  }
  return out;
}

/** 今ある原稿から、案の形の文字を作る。details なら、章の中の見出しも要点として入れる */
export function outlineFromBook(reader: BookReader, details = false): string {
  const { dir } = reader.config;
  const out: string[] = [];
  let chapter = "";
  for (const f of listFiles(dir, [])) {
    const [chapterDir, name] = f.path.split("/") as [string, string];
    const level = f.code.slice(4) !== "00" ? 3 : f.code.slice(2, 4) !== "00" ? 2 : 1;
    // 章の扉のファイルがない章
    if (chapterDir !== chapter && level > 1) out.push(`# ${chapterDir.slice(7)} {${chapterDir}}`);
    chapter = chapterDir;
    const parsed = parseManuscript(fs.readFileSync(path.join(dir, f.path), "utf8"));
    const stem = name.slice(0, -3);
    out.push(`${"#".repeat(level)} ${stripHeadingNumber(parsed.title) || stem.slice(7)} {${stem}}`);
    if (details) {
      const points = parsed.headings.slice(1).filter((h) => h.text);
      if (points.length) out.push(points.map((h) => `- ${h.text}`).join("\n"));
    }
  }
  return out.join("\n\n") + (out.length ? "\n" : "");
}

interface Move {
  from: string;
  to: string;
}

export interface FullPlan extends OutlinePlan {
  dirMoves: Move[];
  /** 新しいパス → 中身 */
  creates: { path: string; title: string; content: string }[];
  /** リンクを直すファイル。path は新しいパス */
  edits: { path: string; before: string; after: string }[];
  /** 案の見出しごとの、新しい名前（拡張子なし） */
  stems: { line: number; stem: string }[];
}

/** 原稿の中の相対パスを、付け替えたあとの場所に合わせる。ほかの文字は変えない */
export function rewriteLinks(raw: string, resolve: (href: string) => string | undefined): string {
  const fix = (all: string, head: string, dest: string): string => {
    const angled = dest.startsWith("<");
    const href = angled ? dest.slice(1, -1) : dest;
    const next = resolve(href);
    if (next === undefined) return all;
    return head + (angled ? `<${next}>` : next.replace(/[\s()]/g, (c) => encodeURIComponent(c).replace("(", "%28").replace(")", "%29")));
  };
  let fence = "";
  return raw
    .split(/(\r\n|\r|\n)/)
    .map((line, i) => {
      if (i % 2) return line;
      const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (mark && !fence) fence = mark;
      else if (mark && mark[0] === fence[0] && mark.length >= fence.length) {
        fence = "";
        return line;
      }
      if (fence) return line;
      return line
        .split(/(`+[^`]*`+)/)
        .map((s, j) =>
          j % 2
            ? s
            : s
                .replace(/(\]\([ \t]*)(<[^<>]*>|[^\s()<]+(?:\([^\s()]*\)[^\s()]*)*)/g, fix)
                .replace(/^( {0,3}\[[^\]]+\]:[ \t]*)(<[^<>]*>|\S+)/, fix),
        )
        .join("");
    })
    .join("");
}

export async function planOutline(reader: BookReader): Promise<FullPlan> {
  const { dir } = reader.config;
  const note = readNote(dir, OUTLINE);
  const errors: string[] = [];
  const warnings: string[] = [];
  const files = listFiles(dir, []);
  const nodes = parseOutline(note.text);
  if (nodes.length === 0) errors.push('The outline has no headings. Write chapters as "# Title {Name}"');

  const stemOf = (p: string) => path.posix.basename(p, ".md");
  const existing = new Map<string, { path: string; code: string }>();
  for (const f of files) {
    const other = existing.get(stemOf(f.path));
    if (other) errors.push(`Two files have the same name: ${other.path} and ${f.path}`);
    existing.set(stemOf(f.path), f);
  }
  const isDir = (rel: string) => fs.lstatSync(path.join(dir, rel), { throwIfNoEntry: false })?.isDirectory() ?? false;

  // 木にする
  interface Item extends Node {
    old: { path: string; code: string } | undefined;
    children: Item[];
  }
  const chapters: Item[] = [];
  const used = new Set<string>();
  for (const n of nodes) {
    const where = `Line ${n.line + 1}`;
    if (!n.title) errors.push(`${where}: the heading has no title`);
    const old = existing.get(n.ref);
    if (old && used.has(n.ref)) errors.push(`${where}: {${n.ref}} is used twice`);
    if (old) used.add(n.ref);
    const item: Item = { ...n, old, children: [] };
    if (n.level === 1) chapters.push(item);
    else if (n.level === 2 && chapters.length) chapters.at(-1)!.children.push(item);
    else if (n.level === 3 && chapters.at(-1)?.children.length) chapters.at(-1)!.children.at(-1)!.children.push(item);
    else errors.push(n.level > 3 ? `${where}: use only #, ## and ###` : `${where}: "${"#".repeat(n.level)}" needs a "${"#".repeat(n.level - 1)}" heading above it`);
  }

  // 番号を決める
  const levelOf = (code: string) => (code.slice(4) !== "00" ? 3 : code.slice(2, 4) !== "00" ? 2 : 1);
  const written = (n: Node) => /^(\d{6})(?:_|$)/.exec(n.ref)?.[1];
  /** 今の番号のうち、その階層の 2 桁。親や階層が変わったものは undefined（新しく振る） */
  const pref = (n: Item, level: 1 | 2 | 3, parentCode: string | undefined): number | undefined => {
    const code = n.old?.code ?? written(n);
    if (!code || levelOf(code) !== level) return undefined;
    if (level > 1 && parentCode !== undefined && code.slice(0, (level - 1) * 2) !== parentCode.slice(0, (level - 1) * 2)) return undefined;
    return Number(code.slice((level - 1) * 2, level * 2));
  };
  const codeOf = (n: Item) => n.old?.code ?? written(n);
  const nameOf = (n: Item) => (n.old ? stemOf(n.old.path) : n.ref).replace(/^\d{6}_?/, "");
  const chapterPrefs = chapters.map((c) => pref(c, 1, undefined));
  const isFront = (i: number) => i === 0 && (chapterPrefs[0] === 0 || (chapterPrefs[0] === undefined && /^(preface|foreword)$/i.test(nameOf(chapters[0]!))));
  const isBack = (i: number) => (chapterPrefs[i] ?? 0) >= 90 || (chapterPrefs[i] === undefined && /^(afterword|appendix|colophon)/i.test(nameOf(chapters[i]!)));
  const front = chapters.length > 0 && isFront(0) ? 1 : 0;
  let back = chapters.length;
  while (back > front && isBack(back - 1)) back--;
  const within = (list: (number | undefined)[], min: number, max: number) => list.map((n) => (n !== undefined && n >= min && n <= max ? n : undefined));
  const mainNumbers = assignNumbers(within(chapterPrefs.slice(front, back), 1, 89), 1);
  const backNumbers = assignNumbers(within(chapterPrefs.slice(back), 90, 99), 90);
  if ((mainNumbers.at(-1) ?? 0) > 89) errors.push("There are too many chapters (the last number must be 89 or less)");
  if ((backNumbers.at(-1) ?? 0) > 99) errors.push("There are too many chapters after 90");
  const chapterNumbers = [...(front ? [0] : []), ...mainNumbers, ...backNumbers];

  const renames: Move[] = [];
  const creates: FullPlan["creates"] = [];
  const dirMoves: Move[] = [];
  const stems: FullPlan["stems"] = [];
  const keptDirs = new Set<string>();
  const targets = new Set<string>();
  const newDirs = new Set<string>();
  chapters.forEach((c, i) => {
    const cc = two(chapterNumbers[i]!);
    // 今の章のディレクトリ。節だったファイルを章にするときは、新しいディレクトリを作る
    let oldDir: string | undefined;
    if (c.old && levelOf(c.old.code) === 1) oldDir = path.posix.dirname(c.old.path);
    else if (!c.old && /^\d{2}0000_./.test(c.ref) && isDir(c.ref)) oldDir = c.ref;
    if (oldDir && keptDirs.has(oldDir)) oldDir = undefined;
    const slug = slugOf(nameOf(c) || c.title);
    const chapterDir = `${cc}0000_${oldDir ? oldDir.slice(7) : slug}`;
    if (oldDir) {
      keptDirs.add(oldDir);
      if (oldDir !== chapterDir) dirMoves.push({ from: oldDir, to: chapterDir });
    }
    newDirs.add(chapterDir);
    const place = (n: Item, code: string) => {
      const stem = `${code}_${slugOf(nameOf(n) || n.title)}`;
      const to = `${chapterDir}/${n.old ? `${code}_${nameOf(n)}` : stem}.md`;
      if (targets.has(to)) errors.push(`Two headings would become the same file: ${to}`);
      targets.add(to);
      stems.push({ line: n.line, stem: stemOf(to) });
      if (!n.old) creates.push({ path: to, title: n.title, content: `# ${n.title}\n${n.body ? `\n${n.body}\n` : ""}` });
      else if (n.old.path !== to) renames.push({ from: n.old.path, to });
    };
    place(c, `${cc}0000`);
    const sections = assignNumbers(c.children.map((s) => pref(s, 2, codeOf(c))), 1);
    if ((sections.at(-1) ?? 0) > 99) errors.push(`There are too many sections in "${c.title}"`);
    c.children.forEach((s, j) => {
      const ss = two(sections[j]!);
      place(s, `${cc}${ss}00`);
      const items = assignNumbers(s.children.map((x) => pref(x, 3, codeOf(s))), 1);
      if ((items.at(-1) ?? 0) > 99) errors.push(`There are too many sub-sections in "${s.title}"`);
      s.children.forEach((x, k) => place(x, `${cc}${ss}${two(items[k]!)}`));
    });
  });

  // 案にない原稿。作るだけなら残しておけるが、付け替えると番号が合わなくなるので、案に書いてもらう
  const missing = files.filter((f) => !used.has(stemOf(f.path)));
  if (missing.length && (renames.length || dirMoves.length)) {
    errors.push(`These files are not in the outline. Add them before renumbering: ${missing.map((f) => stemOf(f.path)).join(", ")}`);
  } else {
    const codes = new Map([...targets].map((t) => [stemOf(t).slice(0, 6), t]));
    for (const f of missing) {
      const t = codes.get(f.code);
      if (t) errors.push(`${t} would have the same number as ${f.path}, which is not in the outline`);
      else warnings.push(`Not in the outline, left as it is: ${f.path}`);
    }
  }
  // 移動先に、動かないものがあれば止める
  const leaving = new Set([...renames, ...dirMoves].map((m) => m.from));
  for (const to of [...dirMoves.map((m) => m.to), ...creates.map((c) => c.path), ...renames.map((m) => m.to)]) {
    if (!leaving.has(to) && fs.lstatSync(path.join(dir, to), { throwIfNoEntry: false })) errors.push(`${to} already exists`);
  }
  if (fs.existsSync(path.join(dir, STAGING))) errors.push(`${STAGING} is left over from an interrupted change. Move its contents back by hand (or use Git), then delete it`);

  // 付け替えたあとに場所が変わるファイルへのリンクを直す
  const moved = new Map(renames.map((m) => [m.from, m.to]));
  const inside = (p: string, d: string) => p.startsWith(d + "/");
  const newPath = (p: string): string => {
    const hit = moved.get(p);
    if (hit) return hit;
    for (const m of renames) if (inside(p, m.from.slice(0, -3))) return m.to.slice(0, -3) + p.slice(m.from.length - 3);
    for (const m of dirMoves) if (inside(p, m.from)) return m.to + p.slice(m.from.length);
    return p;
  };
  const edits: FullPlan["edits"] = [];
  if (errors.length === 0 && (renames.length || dirMoves.length)) {
    for (const f of files) {
      const to = newPath(f.path);
      const before = fs.readFileSync(path.join(dir, f.path), "utf8");
      const after = rewriteLinks(before, (href) => {
        const ref = resolveRef(dir, f.path, href);
        if (ref.kind !== "ok") return undefined;
        const next = path.posix.relative(path.posix.dirname(to), newPath(ref.rel));
        const old = path.posix.relative(path.posix.dirname(f.path), ref.rel);
        if (next === old) return undefined;
        const suffix = /[?#].*$/.exec(href)?.[0] ?? "";
        return (/%[0-9a-f]{2}/i.test(href) ? encodeURI(next) : next) + suffix;
      });
      if (after !== before) edits.push({ path: to, before, after });
    }
    const git = (await reader.read()).git;
    if (!git) warnings.push("This book is not managed by Git, so there is no easy way back. Make a copy first");
    else if (git.changes) warnings.push("There are uncommitted changes. Commit them first so that you can go back");
  }

  const base = { errors, warnings, creates, renames, dirMoves, edits, stems };
  return { ...base, links: edits.map((e) => e.path), token: versionOf(JSON.stringify([note.version, files, base])) };
}

/**
 * 計画を実行する。途中で失敗したら、それまでの変更を逆の順に戻してから例外を投げる。
 * onRenamed は、ファイルの変更が済んだあと、履歴などのパスを変えるために呼ぶ
 */
export function applyPlan(reader: BookReader, plan: FullPlan, onRenamed: (renames: Move[]) => void): void {
  const { dir } = reader.config;
  const abs = (rel: string) => path.join(dir, rel);
  const undo: (() => void)[] = [];
  const move = (from: string, to: string) => {
    // rename は、行き先のファイルを黙って上書きする
    if (fs.lstatSync(abs(to), { throwIfNoEntry: false })) throw new Error(`${to} already exists`);
    fs.renameSync(abs(from), abs(to));
    undo.push(() => fs.renameSync(abs(to), abs(from)));
  };
  const mkdir = (rel: string) => {
    if (fs.existsSync(abs(rel))) return;
    fs.mkdirSync(abs(rel));
    undo.push(() => fs.rmdirSync(abs(rel)));
  };
  const write = (rel: string, before: string, after: string) => {
    writeFileAtomic(abs(rel), after);
    undo.push(() => writeFileAtomic(abs(rel), before));
  };

  try {
    if (plan.renames.length || plan.dirMoves.length) {
      // 番号の入れ替えでぶつからないよう、いったん全部を別の場所に出してから、新しい名前で戻す
      mkdir(STAGING);
      const back: (() => void)[] = [];
      plan.renames.forEach((m, i) => {
        const images = m.from.slice(0, -3);
        if (fs.lstatSync(abs(images), { throwIfNoEntry: false })?.isDirectory()) {
          move(images, `${STAGING}/${i}`);
          back.push(() => move(`${STAGING}/${i}`, m.to.slice(0, -3)));
        }
        move(m.from, `${STAGING}/${i}.md`);
        back.push(() => move(`${STAGING}/${i}.md`, m.to));
      });
      plan.dirMoves.forEach((m, i) => move(m.from, `${STAGING}/chapter${i}`));
      plan.dirMoves.forEach((m, i) => move(`${STAGING}/chapter${i}`, m.to));
      for (const m of plan.renames) mkdir(path.posix.dirname(m.to));
      for (const f of back) f();
      for (const e of plan.edits) write(e.path, e.before, e.after);
      // 章でなくなって空になったディレクトリを消す（画像などが残っていれば残す）
      for (const d of new Set(plan.renames.map((m) => path.posix.dirname(m.from)))) {
        if (!fs.existsSync(abs(d)) || fs.readdirSync(abs(d)).length) continue;
        fs.rmdirSync(abs(d));
        undo.push(() => fs.mkdirSync(abs(d)));
      }
      const meta = fs.existsSync(abs("book.json")) ? fs.readFileSync(abs("book.json"), "utf8") : undefined;
      if (meta !== undefined && reader.renameStatus(plan.renames)) undo.push(() => writeFileAtomic(abs("book.json"), meta));
    }
    for (const c of plan.creates) {
      mkdir(path.posix.dirname(c.path));
      fs.writeFileSync(abs(c.path), c.content, { flag: "wx" });
      undo.push(() => fs.rmSync(abs(c.path)));
    }
    // 案の {} を、新しい名前に合わせる
    const note = readNote(dir, OUTLINE);
    const lines = note.text.split("\n");
    for (const s of plan.stems) lines[s.line] = `${lines[s.line]!.trimEnd().replace(REF, "")} {${s.stem}}`;
    const text = lines.join("\n");
    if (text !== note.text) {
      const raw = fs.readFileSync(abs(`notes/${OUTLINE}`), "utf8");
      writeNote(dir, OUTLINE, text, note.version);
      undo.push(() => writeFileAtomic(abs(`notes/${OUTLINE}`), raw));
    }
    onRenamed(plan.renames);
  } catch (e) {
    const failed: string[] = [];
    for (const f of undo.reverse()) {
      try {
        f();
      } catch (e2) {
        failed.push((e2 as Error).message);
      }
    }
    const message = (e as Error).message;
    if (failed.length) {
      console.error("[outline] rollback failed:", failed);
      throw new HttpError(500, `The change failed (${message}) and could not be fully put back. Check the book with Git. Files may be in ${STAGING}`);
    }
    throw new HttpError(409, `The change failed, and everything was put back as it was: ${message}`);
  }
  // 空になった作業用のディレクトリ。消せなければ、次の計画のときに知らせる
  try {
    if (fs.existsSync(abs(STAGING))) fs.rmdirSync(abs(STAGING));
  } catch (e) {
    console.warn(`[outline] cannot remove ${STAGING}: ${(e as Error).message}`);
  }
}
