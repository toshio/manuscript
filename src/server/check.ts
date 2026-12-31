// 本全体の確認（重複、矛盾、用語の揺れ）。
// 節ごとの要約 → 要約どうしを見比べて候補を出す → 候補ごとに 2 つの節の原文で確かめる、の順に行う。

import fs from "node:fs";
import path from "node:path";
import { ISSUE_KINDS, type IssueKind, type NewIssue, type RunEvent, type Summary } from "../shared/types.ts";
import { locateQuote, PROMPT_DIR, splitParts } from "./assist.ts";
import { estimateTokens, jsonChat, readJsonAnswer, type LlmConfig } from "./llm.ts";
import { findTerms, sameSpelling, type Prose } from "./words.ts";

/** これより短い節は要約しない（文字数） */
export const MIN_CHARS = 100;
/** 原文で確かめる候補の数の上限 */
const MAX_CANDIDATES = 15;
const SUMMARY_TOKENS = 900;
const CHECK_TOKENS = 1500;
const VERIFY_TOKENS = 700;

const text = { type: "string" };
const list = (items: object) => ({ type: "array", items });
const object = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

const SUMMARY_SCHEMA = object({ summary: text, points: list(text), terms: list(text) });
const SUMMARY_RULES = `# 出力の形
次の形の JSON だけを出力してください。
{"summary": "...", "points": ["..."], "terms": ["..."]}
- summary: 何について何を言っているか。100 字以内
- points: 具体的な事実、数値、主張、エピソード。1 つ 50 字以内で、多くても 6 個
- terms: この節で使っている大事な用語。原稿の表記のまま、多くても 8 個`;

const CHECK_SCHEMA = object({
  issues: list(object({ kind: { type: "string", enum: Object.keys(ISSUE_KINDS) }, sections: list(text), terms: list(text), reason: text })),
});
const CHECK_RULES = `# 出力の形
次の形の JSON だけを出力してください。なければ issues を空にしてください。
{"issues": [{"kind": "...", "sections": ["S1", "S4"], "terms": [], "reason": "..."}]}
- kind: duplicate、contradiction、term のどれか
- sections: 関係する節の番号（S1 など）。duplicate と contradiction では、必ず違う 2 つの節
- terms: term のときだけ、違う言い方を、控えの表記のまま 2 つ以上。ほかでは空
- reason: 何が重複・矛盾・不統一なのかを、具体的に 1〜2 文で`;

const VERIFY_SCHEMA = object({ confirmed: { type: "boolean" }, quoteA: text, quoteB: text, reason: text, suggestion: text });
const VERIFY_RULES = `# 出力の形
次の形の JSON だけを出力してください。
{"confirmed": true, "quoteA": "...", "quoteB": "...", "reason": "...", "suggestion": "..."}
- confirmed: 本当に問題があれば true、なければ false
- quoteA、quoteB: 問題の箇所を、A と B の原稿からそれぞれ一字一句そのまま書き写したもの（1 文程度。改行を含めない）
- reason: 何が問題か
- suggestion: 直し方の案（どちらを残すか、どう言いかえるか）`;

const prompt = (name: string, rules: string) => `${fs.readFileSync(path.join(PROMPT_DIR, `${name}.md`), "utf8").trim()}\n\n${rules}`;
const cut = (s: string, max: number) => ([...s].length > max ? [...s].slice(0, max).join("") + "…" : s);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean) : []);

function parseSummary(answer: string): Summary | undefined {
  const d = readJsonAnswer(answer);
  if (typeof d?.summary !== "string" || d.summary.trim() === "") return undefined;
  return { summary: cut(d.summary.trim(), 200), points: strings(d.points).slice(0, 8).map((p) => cut(p, 100)), terms: strings(d.terms).slice(0, 10).map((t) => cut(t, 30)) };
}

export interface Candidate {
  kind: IssueKind;
  /** 節の番号（0 から） */
  sections: number[];
  terms: string[];
  reason: string;
}

export function parseCandidates(answer: string, count: number): Candidate[] | undefined {
  const d = readJsonAnswer(answer);
  if (!Array.isArray(d?.issues)) return undefined;
  return d.issues.flatMap((x: Record<string, unknown> | null) => {
    if (typeof x?.kind !== "string" || !Object.hasOwn(ISSUE_KINDS, x.kind) || typeof x.reason !== "string") return [];
    const sections = [...new Set(strings(x.sections).map((s) => Number(/^S?(\d+)/i.exec(s)?.[1]) - 1))].filter((n) => n >= 0 && n < count);
    const terms = [...new Set(strings(x.terms))];
    // 節や言葉が足りない候補は、確かめようがないので捨てる
    if (x.kind === "term" ? terms.length < 2 : sections.length < 2) return [];
    return [{ kind: x.kind as IssueKind, sections, terms: x.kind === "term" ? terms : [], reason: x.reason.trim() }];
  });
}

function parseVerdict(answer: string): { confirmed: boolean; quoteA: string; quoteB: string; reason: string; suggestion: string } | undefined {
  const d = readJsonAnswer(answer);
  if (typeof d?.confirmed !== "boolean") return undefined;
  const get = (k: string) => (typeof d[k] === "string" ? d[k].trim() : "");
  return { confirmed: d.confirmed, quoteA: get("quoteA"), quoteB: get("quoteB"), reason: get("reason"), suggestion: get("suggestion") };
}

/**
 * 控えを 1 回に渡せる組に分ける。どの 2 つの節も、必ずどこかの組で一緒になるようにする。
 * sizes は控えごとのトークン数、room は 1 回に渡せるトークン数
 */
export function groupPairs(sizes: number[], room: number): number[][] {
  const all = sizes.map((_, i) => i);
  if (sizes.reduce((a, b) => a + b, 0) <= room) return [all];
  const groups: number[][] = [];
  let size = 0;
  for (const i of all) {
    if (groups.length === 0 || size + sizes[i]! > room / 2) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(i);
    size += sizes[i]!;
  }
  if (groups.length === 1) return groups;
  return groups.flatMap((g, i) => groups.slice(i + 1).map((h) => [...g, ...h]));
}

export interface CheckSection {
  path: string;
  title: string;
  /** 改行を LF にそろえた本文 */
  source: string;
  /** いまの原稿に合う要約。なければ作る */
  summary: Summary | undefined;
}

export async function runCheck(
  cfg: LlmConfig,
  sections: CheckSection[],
  prose: Prose[],
  /** できた要約はすぐに保存する。途中で止めても、次はその続きから始められる */
  saveSummary: (path: string, summary: Summary) => void,
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<NewIssue[]> {
  const ask = jsonChat(cfg, signal);
  const progress = (message: string) => emit({ type: "progress", message });
  const room = (system: string, answer: number) => cfg.contextTokens - estimateTokens(system) - answer - 100;

  // 1. 要約
  const summarySystem = prompt("summarize", SUMMARY_RULES);
  const summaryRoom = room(summarySystem, SUMMARY_TOKENS);
  const missing = sections.filter((s) => !s.summary).length;
  const ready: { section: CheckSection; summary: Summary }[] = [];
  let n = 0;
  for (const section of sections) {
    let summary = section.summary;
    if (!summary) {
      progress(`Summarizing ${++n} of ${missing}: ${section.title}`);
      const fits = (t: string) => estimateTokens(t) <= summaryRoom;
      const parts = fits(section.source) ? [{ text: section.source }] : splitParts(section.source.split("\n"), 1, fits);
      const got: Summary[] = [];
      for (const part of parts) {
        const { value } = await ask({ system: summarySystem, user: part.text, schema: SUMMARY_SCHEMA }, parseSummary);
        if (value) got.push(value);
      }
      if (got.length < parts.length) {
        emit({ type: "notice", message: `Could not summarize "${section.title}", so it was left out` });
        continue;
      }
      summary = { summary: got.map((g) => g.summary).join(" "), points: got.flatMap((g) => g.points), terms: [...new Set(got.flatMap((g) => g.terms))] };
      saveSummary(section.path, summary);
    }
    ready.push({ section, summary });
  }
  if (ready.length < 2) {
    emit({ type: "notice", message: "At least two written sections are needed to compare" });
    return [];
  }

  // 2. 候補
  const checkSystem = prompt("check", CHECK_RULES);
  const checkRoom = room(checkSystem, CHECK_TOKENS);
  // 2 つ並べても必ず収まる長さに切る（トークン数は、多くても文字数と同じ）
  const cards = ready.map(({ section, summary: s }, i) => cut(`## S${i + 1} ${section.title}\n${s.summary}\n${s.points.map((p) => `- ${p}`).join("\n")}\n用語: ${s.terms.join("、")}`, Math.max(100, Math.floor(checkRoom / 2) - 10)));
  const groups = groupPairs(cards.map((c) => estimateTokens(c) + 2), checkRoom);
  const candidates = new Map<string, Candidate>();
  for (const [i, group] of groups.entries()) {
    progress(`Comparing the summaries${groups.length > 1 ? ` (${i + 1} of ${groups.length})` : ""}`);
    const { value } = await ask({ system: checkSystem, user: group.map((x) => cards[x]!).join("\n\n"), schema: CHECK_SCHEMA }, (a) => parseCandidates(a, ready.length));
    if (!value) emit({ type: "notice", message: "Some summaries could not be compared because the answer was not in the expected form" });
    for (const c of value ?? []) {
      const key = c.kind + JSON.stringify(c.kind === "term" ? [...c.terms].sort() : c.sections.slice(0, 2).sort((a, b) => a - b));
      if (!candidates.has(key)) candidates.set(key, c);
    }
  }

  // 3. 確かめる
  const issues: NewIssue[] = [];
  for (const c of candidates.values()) {
    if (c.kind !== "term") continue;
    // 原稿で実際に 2 つ以上の言い方が使われているものだけ。表記だけの違いは spellingVariants に出る
    const used = findTerms(prose, c.terms).filter((t) => t.places.length > 0);
    const terms = used.map((t) => t.text);
    if (terms.length < 2 || sameSpelling(terms)) continue;
    issues.push({ kind: "term", sides: [], terms, reason: c.reason, suggestion: "", verified: true });
  }
  const pairs = [...candidates.values()].filter((c) => c.kind !== "term");
  if (pairs.length > MAX_CANDIDATES) emit({ type: "notice", message: `Only the first ${MAX_CANDIDATES} of ${pairs.length} candidates were checked` });
  const verifySystem = prompt("verify", VERIFY_RULES);
  for (const [i, c] of pairs.slice(0, MAX_CANDIDATES).entries()) {
    progress(`Checking candidate ${i + 1} of ${Math.min(pairs.length, MAX_CANDIDATES)} against the manuscript`);
    const [a, b] = c.sections.slice(0, 2).map((x) => ready[x]!.section) as [CheckSection, CheckSection];
    const unverified: NewIssue = { kind: c.kind, sides: [a, b].map((s) => ({ path: s.path, quote: "" })), terms: [], reason: c.reason, suggestion: "", verified: false };
    const user = `# 問題の候補\n種類: ${c.kind}\n内容: ${c.reason}\n\n# A: ${a.title}\n\n${a.source.trim()}\n\n# B: ${b.title}\n\n${b.source.trim()}`;
    if (estimateTokens(user) > room(verifySystem, VERIFY_TOKENS)) {
      issues.push(unverified);
      continue;
    }
    const { value: v } = await ask({ system: verifySystem, user, schema: VERIFY_SCHEMA }, parseVerdict);
    if (!v) issues.push(unverified);
    else if (v.confirmed) {
      const quotes = [locateQuote(a.source, v.quoteA) ? v.quoteA : "", locateQuote(b.source, v.quoteB) ? v.quoteB : ""];
      issues.push({
        ...unverified,
        sides: [a, b].map((s, j) => ({ path: s.path, quote: quotes[j]! })),
        reason: v.reason || c.reason,
        suggestion: v.suggestion,
        verified: quotes.every(Boolean),
      });
    }
  }
  return issues;
}
