// EPUB・PDF の出力。
// 1. 原稿を番号順に作業用のディレクトリへ写す（assembleBook、writeWork）。元の原稿には触らない
// 2. 専用の Docker コンテナーで pandoc を動かす（runDocker）。コンテナーは変換のあいだだけ動く
// 見出しの階層やルビなどは、コンテナーの中で export/book.lua が整える。

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ExportFormat, ExportInfo } from "../shared/types.ts";
import { listFiles } from "./book.ts";
import { HttpError } from "./errors.ts";
import { parseManuscript } from "./markdown.ts";
import { rewriteLinks } from "./outline.ts";
import { resolveImageFile, resolveRef } from "./refs.ts";
import { normalize } from "./source.ts";

/** export/Dockerfile を変えたら、番号を上げる */
export const IMAGE = "manuscript-export:1";
export const EXPORT_DIR = path.resolve(import.meta.dirname, "../../export");
const TIMEOUT_MS = 20 * 60 * 1000;
const PAPERS = ["a4", "a5"];

/** 数式（$）、絵文字（:smile:）、YAML の読み替えは、画面のプレビューにないので使わない */
const READER = "gfm-tex_math_dollars-emoji-yaml_metadata_block";

export interface ExportSettings {
  title: string;
  author: string;
  rights: string;
  /** 本のディレクトリからのパス */
  cover: string;
  identifier: string;
  paper: string;
  /** 章・節・項の番号を付ける */
  numbering: boolean;
  /** 目次に入れる階層 */
  tocDepth: number;
}

type Warning = ExportInfo["warnings"][number];

/** book.json のうち、出力に使うもの。おかしな値は使わずに知らせる */
export function readSettings(bookDir: string, bookId: string, warnings: Warning[]): ExportSettings {
  const s: ExportSettings = { title: path.basename(bookDir), author: "", rights: "", cover: "", identifier: "", paper: "a5", numbering: true, tocDepth: 2 };
  let raw: Record<string, unknown> = {};
  try {
    const data: unknown = JSON.parse(normalize(fs.readFileSync(path.join(bookDir, "book.json"), "utf8")));
    if (typeof data === "object" && data !== null) raw = data as Record<string, unknown>;
  } catch (e) {
    warnings.push({ message: (e as NodeJS.ErrnoException).code === "ENOENT" ? "There is no book.json, so the directory name is used as the title" : "book.json could not be read, so the defaults are used", path: "book.json" });
  }
  const bad = (key: string, message: string) => warnings.push({ message: `book.json: ${key} ${message}`, path: "book.json" });
  for (const key of ["title", "author", "rights", "cover", "identifier"] as const) {
    const v = raw[key];
    if (typeof v === "string" && v.trim()) s[key] = v.trim();
    else if (v !== undefined && typeof v !== "string") bad(key, "must be a string");
  }
  // 作り直しても、読書アプリで同じ本として扱われるようにする
  if (!s.identifier) {
    const h = crypto.createHash("sha256").update(`manuscript/${bookId}`).digest("hex");
    s.identifier = `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  }
  const options = typeof raw.export === "object" && raw.export !== null ? (raw.export as Record<string, unknown>) : {};
  if (options.paper !== undefined) {
    if (PAPERS.includes(options.paper as string)) s.paper = options.paper as string;
    else bad("export.paper", `must be ${PAPERS.map((p) => `"${p}"`).join(" or ")}`);
  }
  if (options.numbering !== undefined) {
    if (typeof options.numbering === "boolean") s.numbering = options.numbering;
    else bad("export.numbering", "must be true or false");
  }
  if (options.tocDepth !== undefined) {
    if ([1, 2, 3].includes(options.tocDepth as number)) s.tocDepth = options.tocDepth as number;
    else bad("export.tocDepth", "must be 1, 2 or 3");
  }
  return s;
}

/** 並び順から、章・節・項の番号を決める。前書き（00）と後書き（90 以降）には付けず、付録は A、B… とする */
export function bookNumbers(files: { code: string; name: string }[]): string[] {
  let chapter = 0;
  let appendix = 0;
  let label = "";
  let section = 0;
  let item = 0;
  return files.map(({ code, name }) => {
    const cc = Number(code.slice(0, 2));
    if (code.slice(2) === "0000") {
      section = item = 0;
      label = "";
      if (cc >= 1 && cc < 90) {
        label = String(++chapter);
        return `第${label}章`;
      }
      if (cc >= 90 && /^appendix/i.test(name)) {
        label = String.fromCharCode(64 + ++appendix);
        return `付録${label}`;
      }
      return "";
    }
    if (code.slice(4) === "00") {
      section++;
      item = 0;
      return label && `${label}.${section}`;
    }
    item++;
    return label && `${label}.${section}.${item}`;
  });
}

const WRITTEN_NUMBER = /^(?:第[ \u3000]*[0-9０-９一二三四五六七八九十]+[ \u3000]*章|[0-9０-９]+(?:[.．](?:[0-9０-９]+|x))+[.．]?(?=[ \u3000]|$)|[0-9０-９]+[.．](?=[ \u3000]))[ \u3000]*/i;

/**
 * 先頭の見出しを、番号のない # の題名にそろえる。題名がなければ fallback を使う。
 * 題名が ## などで始まるファイルでは、中の見出しも同じだけ上げる
 */
export function normalizeTitle(source: string, fallback: string): string {
  const parsed = parseManuscript(source);
  const first = parsed.headings[0];
  const lines = source.split("\n");
  const atx = first && /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(lines[first.line - 1]!);
  if (!parsed.startsWithHeading || !atx) return `# ${fallback}\n\n${source}`;
  const title = (atx[2] ?? "").replace(WRITTEN_NUMBER, "").trim();
  lines[first.line - 1] = `# ${title || fallback}`;
  const up = first.depth - 1;
  if (up > 0) {
    for (const h of parsed.headings.slice(1)) {
      lines[h.line - 1] = lines[h.line - 1]!.replace(/^( {0,3})(#{1,6})/, (_, sp: string, marks: string) => sp + "#".repeat(Math.max(2, marks.length - up)));
    }
  }
  return lines.join("\n");
}

export interface Assembled {
  settings: ExportSettings;
  /** 順番に並べた原稿。先頭に、フィルターが読む印が付いている */
  sources: { name: string; text: string }[];
  /** 写す画像: 本の中の実体のパス → 作業用のディレクトリでの名前 */
  images: { file: string; name: string }[];
  warnings: Warning[];
}

export function assembleBook(bookDir: string, bookId: string): Assembled {
  const warnings: Warning[] = [];
  const settings = readSettings(bookDir, bookId, warnings);
  const problems: { message: string; path?: string }[] = [];
  const listed = listFiles(bookDir, problems as Parameters<typeof listFiles>[1]);
  warnings.push(...problems.map((p) => ({ message: p.message, ...(p.path ? { path: p.path } : {}) })));

  const items: { code: string; name: string; path: string; source: string }[] = [];
  const nameOf = (p: string) => path.posix.basename(p, ".md").slice(7);
  let chapter = "";
  for (const f of listed) {
    const dir = path.posix.dirname(f.path);
    // 章の扉のファイルがない章にも、章の見出しを作る
    if (dir !== chapter && f.code.slice(2) !== "0000") items.push({ code: `${f.code.slice(0, 2)}0000`, name: dir.slice(7), path: `${dir}/`, source: "" });
    chapter = dir;
    items.push({ ...f, name: nameOf(f.path), source: normalize(fs.readFileSync(path.join(bookDir, f.path), "utf8")) });
  }

  const images = new Map<string, string>();
  const addImage = (file: string): string => {
    const name = images.get(file) ?? `${String(images.size + 1).padStart(4, "0")}${path.extname(file).toLowerCase()}`;
    images.set(file, name);
    return `img/${name}`;
  };
  // 印の id。同じ番号のファイルがあっても重ならないようにする
  const ids = new Map(items.map((x, i) => [x.path, String(i + 1).padStart(4, "0")]));
  const numbers = settings.numbering ? bookNumbers(items) : items.map(() => "");
  const sources = items.map((x, i) => {
    const level = x.code.slice(4) !== "00" ? 3 : x.code.slice(2, 4) !== "00" ? 2 : 1;
    const parsed = parseManuscript(x.source);
    if (parsed.todos.length) warnings.push({ message: `★ marks are left: ${parsed.todos.length}`, path: x.path });
    for (const img of parsed.images) {
      const ref = resolveRef(bookDir, x.path, img.href);
      if (ref.kind === "external") warnings.push({ message: `An image on the web is not included: ${img.href}`, path: x.path });
      else if (!("rel" in ref) || !resolveImageFile(bookDir, ref.rel)) warnings.push({ message: `Image not found: ${img.href}`, path: x.path });
    }
    const text = rewriteLinks(normalizeTitle(x.source, x.name), (href) => {
      const ref = resolveRef(bookDir, x.path, href);
      if (!("rel" in ref)) return undefined;
      const id = ids.get(ref.rel);
      if (id) return `book:${id}`;
      const file = resolveImageFile(bookDir, ref.rel);
      return file && addImage(file);
    });
    // 使える文字が限られるコメントの中なので、番号の空白は入れない
    return { name: `${ids.get(x.path)}.md`, text: `<!--manuscript id=${ids.get(x.path)} level=${level} number=${numbers[i] || "-"}-->\n\n${text.trim()}\n` };
  });

  if (settings.cover) {
    const file = /\.(jpe?g|png)$/i.test(settings.cover) ? resolveImageFile(bookDir, path.posix.normalize(settings.cover)) : undefined;
    if (!file) {
      warnings.push({ message: `The cover must be a jpg or png file in the book: ${settings.cover}`, path: "book.json" });
      settings.cover = "";
    } else settings.cover = file;
  }
  return { settings, sources, images: [...images].map(([file, name]) => ({ file, name })), warnings };
}

/** pandoc の設定（defaults file）。JSON は YAML としても読める */
export function pandocDefaults(book: Assembled, format: ExportFormat): object {
  const s = book.settings;
  const cover = s.cover && `cover${path.extname(s.cover).toLowerCase()}`;
  const common = {
    from: READER,
    "file-scope": true,
    "input-files": book.sources.map((x) => `src/${x.name}`),
    "output-file": `out.${format}`,
    filters: ["book.lua"],
    standalone: true,
    toc: true,
    "toc-depth": s.tocDepth,
    "top-level-division": "chapter",
  };
  const metadata = { title: s.title, ...(s.author ? { author: s.author } : {}) };
  if (format === "epub") {
    return {
      ...common,
      to: "epub3",
      metadata: { ...metadata, lang: "ja", identifier: s.identifier, "toc-title": "目次", ...(s.rights ? { rights: s.rights } : {}) },
      css: ["epub.css"],
      ...(cover ? { "epub-cover-image": cover } : {}),
    };
  }
  return {
    ...common,
    to: "latex",
    "pdf-engine": "lualatex",
    metadata,
    // lang は指定しない。pandoc が babel を読み込み、日本語の組版（LuaTeX-ja）とぶつかるため
    variables: { documentclass: "jlreq", classoption: ["book", "oneside", "openany"], papersize: s.paper, fontsize: "10pt", indent: true, colorlinks: true },
    "include-in-header": ["header.tex", ...(cover ? ["cover.tex"] : [])],
  };
}

export function writeWork(dir: string, book: Assembled, format: ExportFormat): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "img"));
  for (const f of ["build.sh", "book.lua", "header.tex", "cover.tex", "epub.css"]) fs.copyFileSync(path.join(EXPORT_DIR, f), path.join(dir, f));
  for (const s of book.sources) fs.writeFileSync(path.join(dir, "src", s.name), s.text);
  for (const i of book.images) fs.copyFileSync(i.file, path.join(dir, "img", i.name));
  if (book.settings.cover) fs.copyFileSync(book.settings.cover, path.join(dir, `cover${path.extname(book.settings.cover).toLowerCase()}`));
  fs.writeFileSync(path.join(dir, `${format}.json`), JSON.stringify(pandocDefaults(book, format), null, 2));
}

/** コンテナーで変換する。出力は dir の out.<format>。失敗したら、記録の終わりのほうを付けて知らせる */
export async function runDocker(docker: string, dir: string, format: ExportFormat, signal: AbortSignal): Promise<void> {
  const name = `manuscript-export-${crypto.randomBytes(6).toString("hex")}`;
  const user = process.getuid && process.getgid ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
  const args = [
    "run", "--rm", "--init", "--name", name, "--pull", "never", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    ...user, "--env", "HOME=/tmp", "--mount", `type=bind,source=${dir},target=/work`, IMAGE, "sh", "build.sh", format,
  ];
  let log = "";
  let stopped: "timeout" | "abort" | undefined;
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(docker, args, { stdio: ["ignore", "pipe", "pipe"] });
    const add = (c: Buffer) => (log = (log + c.toString("utf8")).slice(-20_000));
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const stop = (why: "timeout" | "abort") => {
      stopped ??= why;
      // docker run を止めるだけでは、コンテナーが残ることがある
      spawn(docker, ["kill", name], { stdio: "ignore" }).on("error", () => {});
      child.kill();
    };
    const onAbort = () => stop("abort");
    const timer = setTimeout(() => stop("timeout"), TIMEOUT_MS);
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort);
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    child.on("error", (e: NodeJS.ErrnoException) => {
      done();
      reject(new HttpError(500, e.code === "ENOENT" ? "Docker was not found. Install Docker, or check that the user running this app can use it" : `Cannot run Docker: ${e.message}`));
    });
    child.on("close", (c) => {
      done();
      resolve(c);
    });
  });
  if (stopped === "timeout") throw new HttpError(500, `The conversion did not finish within ${TIMEOUT_MS / 60_000} minutes`);
  if (stopped) throw new HttpError(500, "Stopped");
  if (code !== 0) {
    if (/no such image|unable to find image/i.test(log)) throw new HttpError(500, "The Docker image for exporting is not ready. Run: npm run export-image");
    if (/permission denied.*docker|docker daemon/is.test(log)) throw new HttpError(500, `This app cannot use Docker. Check that Docker is running and that the user is in the docker group.\n\n${log.trim().slice(-500)}`);
    throw new HttpError(500, `The conversion failed:\n\n${log.trim().slice(-3000)}`);
  }
}

export class Exporter {
  readonly #root: string;
  readonly #docker: string;

  /** root は、作業用のディレクトリとできたファイルを置く場所 */
  constructor(root: string, docker = "docker") {
    this.#root = root;
    this.#docker = docker;
  }

  file(bookId: string, format: ExportFormat): string {
    return path.join(this.#root, bookId, `book.${format}`);
  }

  info(bookDir: string, bookId: string): ExportInfo {
    const files = (["epub", "pdf"] as const).flatMap((format) => {
      const st = fs.statSync(this.file(bookId, format), { throwIfNoEntry: false });
      return st ? [{ format, size: st.size, mtimeMs: st.mtimeMs }] : [];
    });
    return { files, warnings: assembleBook(bookDir, bookId).warnings };
  }

  /** 失敗したら、前にできたファイルと、調べるための作業用のディレクトリを残す */
  async run(bookDir: string, bookId: string, format: ExportFormat, signal: AbortSignal): Promise<void> {
    const book = assembleBook(bookDir, bookId);
    if (book.sources.length === 0) throw new HttpError(409, "The book has no manuscript files");
    const work = path.join(this.#root, bookId, "work");
    writeWork(work, book, format);
    await runDocker(this.#docker, work, format, signal);
    const out = path.join(work, `out.${format}`);
    if (!fs.existsSync(out)) throw new HttpError(500, "The conversion finished, but no file was made");
    fs.renameSync(out, this.file(bookId, format));
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export const EXPORT_TYPES: Record<ExportFormat, string> = { epub: "application/epub+zip", pdf: "application/pdf" };
