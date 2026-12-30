// 本文の中の相対パス（画像など）を、本のディレクトリの中のファイルに対応させる。検査とプレビューの両方で使う。

import fs from "node:fs";
import path from "node:path";

export const IMAGE_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

export type Ref =
  /** https: など、本の外の URL */
  | { kind: "external" }
  | { kind: "ok"; rel: string }
  /** Markdown と同名のディレクトリを省いた書き方。rel は見つかったファイル */
  | { kind: "short"; rel: string }
  | { kind: "missing" }
  /** 本のディレクトリの外、絶対パス、. で始まる名前 */
  | { kind: "outside" };

function isFile(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** mdRel は Markdown ファイルの、本のディレクトリからのパス */
export function resolveRef(bookDir: string, mdRel: string, href: string): Ref {
  const s = href.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith("//")) return { kind: "external" };
  let p = s.replace(/[?#].*$/, "");
  try {
    p = decodeURIComponent(p);
  } catch {
    // % を含むファイル名はそのまま扱う
  }
  if (p === "" || p.includes("\0")) return { kind: "missing" };
  if (p.startsWith("/")) return { kind: "outside" };
  const dir = path.posix.dirname(mdRel);
  const inside = (rel: string) => !rel.split("/").some((seg) => seg.startsWith("."));
  const rel = path.posix.normalize(path.posix.join(dir, p));
  if (!inside(rel)) return { kind: "outside" };
  if (isFile(path.join(bookDir, rel))) return { kind: "ok", rel };
  const short = path.posix.normalize(path.posix.join(dir, path.posix.basename(mdRel, ".md"), p));
  if (inside(short) && isFile(path.join(bookDir, short))) return { kind: "short", rel: short };
  return { kind: "missing" };
}

/** 画面に返してよいファイルなら実体のパス。シンボリックリンクで本の外に出るものは返さない */
export function resolveImageFile(bookDir: string, rel: string): string | undefined {
  if (rel.includes("\0") || rel.split("/").some((seg) => seg === "" || seg.startsWith("."))) return undefined;
  if (!(path.extname(rel).toLowerCase() in IMAGE_TYPES)) return undefined;
  try {
    const file = fs.realpathSync(path.join(bookDir, rel));
    if (!file.startsWith(fs.realpathSync(bookDir) + path.sep) || !isFile(file)) return undefined;
    return file;
  } catch {
    return undefined;
  }
}
