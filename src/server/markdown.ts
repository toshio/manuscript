// Markdown の解析（題名・文字数・画像・★ など）と、プレビュー用の HTML への変換（marked）。
// - 生の HTML は ruby・rt・rp・u（属性なし）と br だけを有効にし、ほかは文字として表示する
// - 最上位のブロックごとに行番号（data-line）を付け、指摘からその場所へ移れるようにする

import path from "node:path";
import { Marked, type Token, type Tokens } from "marked";
import type { HeadingRange } from "../shared/types.ts";
import { IMAGE_TYPES, resolveRef } from "./refs.ts";

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 本文の文字。&copy; のような文字参照はそのまま生かす */
function escapeText(s: string): string {
  return s
    .split(/(&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]*);)/i)
    .map((part, i) => (i % 2 ? part : escapeHtml(part)))
    .join("");
}

const ALLOWED_TAG = /(<\/?(?:ruby|rt|rp|u)>|<br\s*\/?>)/i;

function filterHtml(s: string): string {
  return s
    .split(ALLOWED_TAG)
    .map((part, i) => (i % 2 ? part.toLowerCase() : escapeHtml(part)))
    .join("");
}

/** 最上位のブロックと、その先頭・最後の行番号 */
export function lexBlocks(src: string): { token: Token; line: number; end: number }[] {
  const tokens = new Marked({ gfm: true }).lexer(src.replace(/^\uFEFF/, ""));
  let line = 1;
  return tokens.map((token) => {
    const at = { token, line, end: line + token.raw.replace(/\n+$/, "").split("\n").length - 1 };
    line += token.raw.split("\n").length - 1;
    return at;
  });
}

function childrenOf(token: Token): Token[] {
  if (token.type === "table") {
    const t = token as Tokens.Table;
    return [...t.header, ...t.rows.flat()].flatMap((c) => c.tokens);
  }
  if (token.type === "list") return (token as Tokens.List).items;
  return "tokens" in token && token.tokens ? token.tokens : [];
}

/** 記法を除いた文字。コードブロックとルビの読み（rt・rp）は含めない */
export function plainText(tokens: Token[]): string {
  let out = "";
  let reading = false;
  const addHtml = (html: string) => {
    for (const part of html.split(/(<[^>]*>)/)) {
      const tag = /^<(\/?)(?:rt|rp)>$/i.exec(part);
      if (tag) reading = tag[1] === "";
      else if (!part.startsWith("<") && !reading) out += part;
    }
  };
  const walk = (list: Token[]) => {
    for (const t of list) {
      if (t.type === "code" || t.type === "image" || t.type === "def") continue;
      if (t.type === "html") {
        addHtml(t.raw);
        continue;
      }
      const kids = childrenOf(t);
      if (kids.length) walk(kids);
      else if (["text", "codespan", "escape"].includes(t.type) && !reading) out += (t as Tokens.Text).text;
    }
  };
  walk(tokens);
  return out;
}

export interface Parsed {
  title: string;
  chars: number;
  /** text は記法を除いた文字。empty は、次の同じか上の階層の見出しまで中身がない */
  headings: { depth: number; text: string; line: number; empty: boolean }[];
  /** 最初の見出しより前に本文がある、または見出しがない */
  startsWithHeading: boolean;
  images: { href: string; line: number }[];
  todos: { line: number; text: string }[];
}

export function parseManuscript(src: string): Parsed {
  const blocks = lexBlocks(src);
  const content = blocks.filter((b) => b.token.type !== "space");
  const headings = content.flatMap((b, i) => {
    if (b.token.type !== "heading") return [];
    const h = b.token as Tokens.Heading;
    const next = content[i + 1]?.token;
    const empty = !next || (next.type === "heading" && (next as Tokens.Heading).depth <= h.depth);
    return [{ depth: h.depth, text: plainText(h.tokens).trim(), line: b.line, empty }];
  });

  const images: Parsed["images"] = [];
  const todos: Parsed["todos"] = [];
  for (const { token, line } of content) {
    if (token.type === "code") continue;
    let from = 0;
    const walk = (list: Token[]) => {
      for (const t of list) {
        if (t.type === "image") {
          const at = Math.max(token.raw.indexOf(t.raw, from), from);
          from = at + 1;
          images.push({ href: (t as Tokens.Image).href, line: line + token.raw.slice(0, at).split("\n").length - 1 });
        }
        walk(childrenOf(t));
      }
    };
    walk([token]);
    token.raw.split("\n").forEach((text, i) => {
      if (text.replace(/`[^`]*`/g, "").includes("★")) todos.push({ line: line + i, text: text.trim() });
    });
  }

  return {
    title: headings[0]?.text ?? "",
    chars: [...plainText(content.map((b) => b.token)).replace(/\s/g, "")].length,
    headings,
    startsWithHeading: content[0]?.token.type === "heading",
    images,
    todos,
  };
}

/** 見出しごとの範囲。LLM に渡す対象を選ぶのに使う */
export function headingRanges(src: string): HeadingRange[] {
  const blocks = lexBlocks(src).filter((b) => b.token.type !== "space");
  return blocks.flatMap((b, i) => {
    if (b.token.type !== "heading") return [];
    const { depth, tokens } = b.token as Tokens.Heading;
    const next = blocks.findIndex((x, j) => j > i && x.token.type === "heading" && (x.token as Tokens.Heading).depth <= depth);
    const last = blocks[(next < 0 ? blocks.length : next) - 1]!;
    return [{ title: plainText(tokens).trim(), depth, start: b.line, end: last.end }];
  });
}

export interface RenderContext {
  bookId: string;
  bookDir: string;
  /** Markdown ファイルの、本のディレクトリからのパス */
  path: string;
}

export function encodePath(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

export function renderMarkdown(src: string, ctx: RenderContext): string {
  const marked = new Marked({
    gfm: true,
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag): string {
        return filterHtml(text);
      },
      text(token: Tokens.Text | Tokens.Escape): string {
        return "tokens" in token && token.tokens ? this.parser.parseInline(token.tokens) : escapeText(token.text);
      },
      image({ href, title, text }: Tokens.Image): string {
        const ref = resolveRef(ctx.bookDir, ctx.path, href);
        const t = title ? ` title="${escapeHtml(title)}"` : "";
        let url: string | undefined;
        if (ref.kind === "external") url = /^https?:/i.test(href) ? href : undefined;
        else if ("rel" in ref && path.extname(ref.rel).toLowerCase() in IMAGE_TYPES) url = `/files/${ctx.bookId}/${encodePath(ref.rel)}`;
        if (!url) return `<span class="missing-image">Image not available: ${escapeHtml(href)}</span>`;
        return `<img src="${escapeHtml(url)}" alt="${escapeHtml(text)}" loading="lazy"${t}>`;
      },
      link({ href, tokens }: Tokens.Link): string {
        const inner = this.parser.parseInline(tokens);
        if (/^(https?|mailto):/i.test(href)) return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
        // ほかの章・節へのリンクは、アプリの中でそのページを開く。#... は画面の URL と重なるのでリンクにしない
        const ref = href.startsWith("#") ? undefined : resolveRef(ctx.bookDir, ctx.path, href);
        if (ref?.kind === "ok" && ref.rel.endsWith(".md")) return `<a href="#/books/${ctx.bookId}/${encodePath(ref.rel)}">${inner}</a>`;
        return inner;
      },
    },
  });
  return lexBlocks(src)
    .filter((b) => b.token.type !== "space" && b.token.type !== "def")
    .map((b) => `<div data-line="${b.line}" data-end="${b.end}">${marked.parser([b.token])}</div>`)
    .join("\n");
}
