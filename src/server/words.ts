// 言葉の拾い出し。コード、リンク先、ルビの読みは数えない。

import type { Place, WordForm } from "../shared/types.ts";
import { lexBlocks } from "./markdown.ts";

/** 本文の行（記法を除いたもの）と行番号 */
export function proseLines(source: string): { line: number; text: string }[] {
  return lexBlocks(source)
    .filter((b) => b.token.type !== "code" && b.token.type !== "space" && b.token.type !== "def")
    .flatMap((b) => {
      let fence = false;
      return b.token.raw.split("\n").flatMap((raw, i) => {
        // 箇条書きの中のコードブロック
        if (/^\s*(```|~~~)/.test(raw)) {
          fence = !fence;
          return [];
        }
        if (fence) return [];
        const text = raw
          .replace(/`+[^`]*`+/g, " ")
          .replace(/<rt>.*?<\/rt>|<rp>.*?<\/rp>/gi, "")
          .replace(/<[^>]*>/g, "")
          .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
          .replace(/\]\([^)]*\)/g, "]")
          .replace(/https?:\/\/\S+/g, " ");
        return [{ line: b.line + i, text }];
      });
    });
}

export interface Prose {
  path: string;
  lines: { line: number; text: string }[];
}

const WORD = /[ァ-ヺー・ｦ-ﾟ]{3,}|(?<![A-Za-zＡ-Ｚａ-ｚ0-9./@_-])[A-Za-zＡ-Ｚａ-ｚ][A-Za-zＡ-Ｚａ-ｚ0-9-]+/g;

/** 同じ言葉とみなす形: 全角・半角、大文字・小文字、語の最後の長音、中黒、ハイフンの違いを除く */
function keyOf(word: string): string {
  return word.normalize("NFKC").toLowerCase().replace(/[・-]/g, "").replace(/ー+$/, "");
}

/** 表記だけが違う言葉を集める。多く使われている形を先にする */
export function spellingVariants(files: Prose[]): WordForm[][] {
  const groups = new Map<string, Map<string, Place[]>>();
  for (const f of files) {
    for (const { line, text } of f.lines) {
      for (const m of text.matchAll(WORD)) {
        const word = m[0].replace(/^[・ー-]+|[・-]+$/g, "");
        const key = keyOf(word);
        if (key.length < 3) continue;
        const forms = groups.get(key) ?? new Map<string, Place[]>();
        groups.set(key, forms.set(word, [...(forms.get(word) ?? []), { path: f.path, line }]));
      }
    }
  }
  return [...groups.values()]
    .filter((forms) => forms.size > 1)
    .map((forms) => [...forms].map(([text, places]) => ({ text, places })).sort((a, b) => b.places.length - a.places.length))
    .sort((a, b) => b.flatMap((f) => f.places).length - a.flatMap((f) => f.places).length);
}

/** 言葉が使われている場所。「サーバー」の中の「サーバ」は、「サーバー」も terms にあれば数えない */
export function findTerms(files: Prose[], terms: string[]): WordForm[] {
  const found = new Map(terms.map((t) => [t, [] as Place[]]));
  const longFirst = [...terms].sort((a, b) => b.length - a.length);
  for (const f of files) {
    for (const { line, text } of f.lines) {
      let rest = text;
      for (const t of longFirst) {
        const parts = rest.split(t);
        for (let i = 1; i < parts.length; i++) found.get(t)!.push({ path: f.path, line });
        rest = parts.join("\0");
      }
    }
  }
  return terms.map((text) => ({ text, places: found.get(text)! }));
}

export function sameSpelling(terms: string[]): boolean {
  return new Set(terms.map(keyOf)).size === 1;
}
