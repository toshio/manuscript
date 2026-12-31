// 構想の対話、素材の整理、本の核の下書き、章構成の案（LLM）。どちらも結果を返すだけで、ファイルには書かない。

import fs from "node:fs";
import path from "node:path";
import { CONCEPT_FIELDS } from "../shared/notes.ts";
import type { ChatMessage, ConceptDraft, Idea, RunEvent, TopicGroup, UpstreamChange } from "../shared/types.ts";
import { PROMPT_DIR } from "./assist.ts";
import { chat, cleanAnswer, estimateTokens, jsonChat, LlmError, readJsonAnswer, type LlmConfig } from "./llm.ts";

const ANSWER_TOKENS = 1500;
const OUTLINE_TOKENS = 3000;
const CONCEPT_TOKENS = 1500;
const SORT_TOKENS = 1500;
/** 1 回に分類させる素材の数 */
const SORT_ITEMS = 30;
/** 分類のときに渡す、素材の長さの上限（文字数） */
const SORT_CHARS = 200;

const text = { type: "string" };
const list = (items: object) => ({ type: "array", items });
const object = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

const SORT_SCHEMA = object({ topics: list(object({ name: text, items: list(text) })), duplicates: list(object({ item: text, same_as: text })) });
const SORT_RULES = `# 出力の形
次の形の JSON だけを出力してください。
{"topics": [{"name": "話題の名前", "items": ["N1", "N4"]}], "duplicates": [{"item": "N4", "same_as": "N1"}]}
- name: 話題の名前。「今ある話題」に合うものがあれば、その名前を一字一句そのまま書く
- items: その話題に入れるメモの番号。N の付いた番号を、必ずすべて、どれか 1 つの話題に入れる
- duplicates: ほかのメモ（N）や、整理済みのもの（T）と、言っている内容がほとんど同じメモ。なければ空`;

const CONCEPT_SCHEMA = object({ fields: list(object({ title: text, text })) });
const CONCEPT_RULES = `# 出力の形
次の形の JSON だけを出力してください。
{"fields": [{"title": "項目の名前", "text": "中身"}]}
- title: 上の「項目」の名前を、一字一句そのまま書く
- text: 項目の中身。Markdown の短い文か箇条書き。著者の話やメモから分からない項目は、空の文字列にする`;

const OUTLINE_RULES = `# 出力の形
次の形の Markdown だけを出力してください。前置きや説明は書かず、全体をコードブロックで囲まないでください。

# 章の題名 {EnglishName}

- 要点

## 節の題名 {EnglishName}

- 要点

- 章は #、節は ##、項は ### の見出しにする。題名に「第1章」「1.1」などの番号は書かない
- 見出しの最後の {} には、ファイル名に使う短い英語の名前を書く（英数字だけ。例: {DataFormat}）
- 前書きの章は {Preface}、後書きは {Afterword}、付録は {Appendix} とする
- 「今の構成」にある見出しを残すときは、{030100_Paper} のような {} の中身を、番号も含めて一字一句そのまま書き写す。順番を変えても {} の中の番号は変えない`;

const prompt = (name: string) => fs.readFileSync(path.join(PROMPT_DIR, `${name}.md`), "utf8").trim();
/** 1 行を max 文字までに切る */
const shorten = (s: string, max: number) => s.split("\n").map((l) => ([...l].length > max ? [...l].slice(0, max).join("") + "…" : l)).join("\n");
const fieldList = CONCEPT_FIELDS.map((f) => `- ${f.title}: ${f.hint}`).join("\n");
const joinParts = (parts: (string | false)[]) => parts.filter(Boolean).join("\n\n");

export interface BookContext {
  title: string;
  kind: string;
  toc: string;
}

function aboutBook(b: BookContext): string {
  const kind = b.kind === "technical" ? "技術書" : b.kind === "essay" ? "エッセイ" : "";
  return `# 本について\n書名: ${b.title}${kind ? `\n種類: ${kind}` : ""}`;
}

export async function runChat(
  cfg: LlmConfig,
  /** topics があれば、本の核についての対話 */
  input: { book: BookContext; note: string; topics?: string; history: ChatMessage[]; message: string },
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<string> {
  const room = cfg.contextTokens - Math.min(ANSWER_TOKENS, Math.floor(cfg.contextTokens / 4)) - 100 - estimateTokens(input.message);
  const about = input.topics !== undefined;
  const system = (reference: string) =>
    joinParts([
      prompt(about ? "concept" : "ideas"),
      aboutBook(input.book),
      about && `# 本の核の項目\n${fieldList}`,
      reference !== "" && `# ${about ? "整理したメモ" : "今の目次"}\n${reference}`,
      `# ${about ? "本の核（いまの内容）" : "著者のメモ"}\n${input.note.trim() || "（まだ何も書かれていない）"}`,
    ]);
  const reference = (input.topics ?? input.book.toc).trim();
  let sys = system(reference);
  if (about && estimateTokens(sys) > room) {
    sys = system(shorten(reference, 60));
    if (estimateTokens(sys) <= room) emit({ type: "notice", message: "Long ideas were shortened to fit the context" });
  }
  if (estimateTokens(sys) > room) {
    sys = system("");
    emit({ type: "notice", message: `The ${about ? "topics were" : "table of contents was"} left out to fit the context` });
  }
  let left = room - estimateTokens(sys);
  if (left < 0) throw new LlmError("The note is too long for the context. Split the note, or load the model with a longer context and raise contextTokens");
  // 新しいやりとりから、入るだけ入れる
  const history: ChatMessage[] = [];
  for (const m of input.history.toReversed()) {
    left -= estimateTokens(m.content) + 10;
    if (left < 0) break;
    history.unshift(m);
  }
  while (history[0]?.role === "assistant") history.shift();
  if (history.length < input.history.length) emit({ type: "notice", message: "Older messages were left out to fit the context" });
  const answer = cleanAnswer(
    await chat(cfg, { system: sys, history: history.map(({ role, content }) => ({ role, content })), user: input.message }, signal, (text) => emit({ type: "text", text })),
  );
  if (answer === "") throw new LlmError("The LLM returned an empty answer");
  return answer;
}

export async function runOutline(
  cfg: LlmConfig,
  input: {
    book: BookContext;
    /** 使うメモ */
    notes: { name: string; text: string }[];
    /** 本の核。なければ "" */
    concept: string;
    /** 前の案のあとで、メモや本の核が変わったところ */
    changes: UpstreamChange[];
    /** 今の章構成。details は要点なども含む。なければ "" */
    current: { brief: string; details: string };
    instructions: string;
  },
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<string> {
  const notes = (max: number) =>
    input.notes
      .filter((n) => n.text.trim())
      .map((n) => `# メモ: ${n.name}\n\n${shorten(n.text.trim(), max)}`)
      .join("\n\n");
  let user = notes(Infinity);
  if (!user && !input.concept && !input.current.brief) throw new LlmError("There is nothing to make an outline from. Write some notes first");
  const changes = input.changes.map((c) => shorten([...c.added.map((l) => `- 増えた: ${l.trim()}`), ...c.removed.map((l) => `- 消えた: ${l.trim()}`)].slice(0, 40).join("\n"), 80)).join("\n");
  const system = (current: string) =>
    joinParts([
      prompt("outline"),
      aboutBook(input.book),
      input.concept !== "" && `# 本の核\n著者が決めた、この本の軸です。章構成は、必ずこれに沿わせてください。\n\n${input.concept.trim()}`,
      current !== "" && `# 今の構成\nすでにある章構成です。これを土台にし、残すものは残し、必要なところだけ、順番を変えたり、章や節を足したりしてください。見出しを省かないでください。\n\n${current.trim()}`,
      current !== "" && changes !== "" && `# 今の構成を作ったあとで、メモや本の核が変わったところ\nこの変更を、章構成に反映してください。\n\n${changes}`,
      input.instructions.trim() && `# 今回の追加の指示（優先してください）\n${input.instructions.trim()}`,
      OUTLINE_RULES,
    ]);
  const fits = (sys: string) => estimateTokens(sys) + estimateTokens(user) + Math.min(OUTLINE_TOKENS, Math.floor(cfg.contextTokens / 3)) + 100 <= cfg.contextTokens;
  let sys = system(input.current.details);
  if (!fits(sys)) {
    user = notes(60);
    if (fits(sys)) emit({ type: "notice", message: "Long ideas were shortened to fit the context" });
    else {
      sys = system(input.current.brief);
      if (!fits(sys)) throw new LlmError("The notes are too long for the context. Choose fewer notes, or load the model with a longer context and raise contextTokens");
      emit({ type: "notice", message: "Long ideas were shortened, and the points of the current outline were left out, to fit the context" });
    }
  }
  const answer = cleanAnswer(await chat(cfg, { system: sys, user: user || "今の構成を見直してください。" }, signal, (text) => emit({ type: "text", text })));
  if (!/^# /m.test(answer)) throw new LlmError("The answer has no chapters. Try again, or change the instructions");
  return answer + "\n";
}

export interface Sorted {
  topics: { name: string; items: number[] }[];
  /** 項目の番号 → 同じ内容の項目。整理済みのものなら placed */
  same: Map<number, { placed: boolean; at: number }>;
}

/** 分類の応答を読む。番号は 0 から。ない番号や、2 回目に出てきた番号は捨てる */
export function parseSorted(answer: string, count: number, placed: number): Sorted | undefined {
  const d = readJsonAnswer(answer);
  if (!Array.isArray(d?.topics)) return undefined;
  const label = (v: unknown) => {
    const m = typeof v === "string" ? /^\[?([NT])(\d+)\]?$/i.exec(v.trim()) : null;
    const isPlaced = m?.[1]!.toUpperCase() === "T";
    const at = Number(m?.[2]) - 1;
    return m && at >= 0 && at < (isPlaced ? placed : count) ? { placed: isPlaced, at } : undefined;
  };
  const used = new Set<number>();
  const topics = d.topics.flatMap((t: { name?: unknown; items?: unknown } | null) => {
    const name = typeof t?.name === "string" ? t.name.replace(/[\s#]+/g, " ").trim() : "";
    if (name === "" || !Array.isArray(t!.items)) return [];
    const items = t!.items.flatMap((v: unknown) => {
      const x = label(v);
      if (!x || x.placed || used.has(x.at)) return [];
      used.add(x.at);
      return [x.at];
    });
    return items.length ? [{ name, items }] : [];
  });
  const same: Sorted["same"] = new Map();
  for (const x of Array.isArray(d.duplicates) ? (d.duplicates as ({ item?: unknown; same_as?: unknown } | null)[]) : []) {
    const [a, b] = [label(x?.item), label(x?.same_as)];
    // 互いに同じとされたときに、両方とも外れないようにする
    if (a && b && !a.placed && (b.placed || (a.at !== b.at && !same.has(b.at)))) same.set(a.at, b);
  }
  return { topics, same };
}

/** まだ整理していない素材を、話題に分ける案。LLM には番号だけを答えさせ、文は変えない */
export async function runSort(
  cfg: LlmConfig,
  input: { book: BookContext; ideas: Idea[]; topics: { name: string; items: { text: string }[] }[] },
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<TopicGroup[]> {
  const ask = jsonChat(cfg, signal);
  const one = (s: string, max: number) => shorten(s.replace(/\s+/g, " ").trim(), max);
  const groups = new Map<string, TopicGroup>(input.topics.map((t) => [t.name, { topic: t.name, items: [] }]));
  const answer = Math.min(SORT_TOKENS, Math.floor(cfg.contextTokens / 4));
  const placed = input.topics.flatMap((t) => t.items.map((x) => ({ topic: t.name, text: x.text })));
  const unsorted: TopicGroup = { topic: "その他", items: [] };
  let rest = input.ideas;
  while (rest.length) {
    emit({ type: "progress", message: `Sorting ideas ${input.ideas.length - rest.length + 1}–${Math.min(input.ideas.length, input.ideas.length - rest.length + SORT_ITEMS)} of ${input.ideas.length}` });
    const base = joinParts([prompt("sort"), aboutBook(input.book), SORT_RULES]);
    let left = cfg.contextTokens - answer - 100 - estimateTokens(base);
    const names = [...groups.keys()].map((n) => `- ${n}`);
    left -= estimateTokens(names.join("\n")) + 30;
    const batch: { idea: Idea; line: string }[] = [];
    // 新しい素材を先に入れ、残りに整理済みのものを入れる
    for (const idea of rest.slice(0, SORT_ITEMS)) {
      const line = `N${batch.length + 1}: ${idea.heading && idea.heading !== idea.text ? `（${one(idea.heading, 30)}）` : ""}${one(idea.text, SORT_CHARS)}`;
      if (batch.length > 0 && estimateTokens(line) + 1 > left) break;
      left -= estimateTokens(line) + 1;
      batch.push({ idea, line });
    }
    if (left < 0) throw new LlmError("The topics are too many for the context. Load the model with a longer context and raise contextTokens");
    rest = rest.slice(batch.length);
    const shown: string[] = [];
    for (const [i, p] of placed.entries()) {
      const line = `T${i + 1}: ${one(p.text, 60)}`;
      left -= estimateTokens(line) + 1;
      if (left < 0) break;
      shown.push(line);
    }
    const user = joinParts([
      `# 今ある話題\n${names.join("\n") || "（まだない）"}`,
      shown.length > 0 && `# 整理済みのもの\n${shown.join("\n")}`,
      `# 分けるメモ\n${batch.map((b) => b.line).join("\n")}`,
    ]);
    const { value } = await ask({ system: base, user, schema: SORT_SCHEMA }, (a) => parseSorted(a, batch.length, shown.length));
    if (!value) emit({ type: "notice", message: `Some ideas could not be sorted because the answer was not in the expected form. They are under ${unsorted.topic}` });
    const add = (g: TopicGroup, i: number) => {
      const { key, text } = batch[i]!.idea;
      const same = value?.same.get(i);
      const other = same && (same.placed ? placed[same.at]!.text : batch[same.at]!.idea.text);
      g.items.push({ key, text, ...(other !== undefined ? { same: other } : {}) });
    };
    const done = new Set<number>();
    for (const t of value?.topics ?? []) {
      const g = groups.get(t.name) ?? { topic: t.name, items: [] };
      groups.set(t.name, g);
      for (const i of t.items) {
        add(g, i);
        done.add(i);
      }
    }
    // LLM が書き漏らしたものも、必ず出す
    batch.forEach((_, i) => done.has(i) || add(unsorted, i));
  }
  const other = groups.get(unsorted.topic);
  if (other) other.items.push(...unsorted.items);
  else groups.set(unsorted.topic, unsorted);
  return [...groups.values()].filter((g) => g.items.length > 0);
}

/** 対話と整理したメモから、本の核の下書きを作る。分からない項目は空のまま返す */
export async function runConcept(
  cfg: LlmConfig,
  input: { book: BookContext; note: string; topics: string; history: ChatMessage[] },
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<ConceptDraft[]> {
  if (!input.topics.trim() && input.history.length === 0) throw new LlmError("There is nothing to make a draft from. Answer some questions, or sort your ideas into topics first");
  const system = joinParts([prompt("concept-draft"), aboutBook(input.book), `# 項目\n${fieldList}`, CONCEPT_RULES]);
  let left = cfg.contextTokens - Math.min(CONCEPT_TOKENS, Math.floor(cfg.contextTokens / 4)) - 100 - estimateTokens(system) - estimateTokens(input.note) - 60;
  if (left < 0) throw new LlmError("The concept is too long for the context. Shorten it, or load the model with a longer context and raise contextTokens");
  // 対話は新しいものから半分まで、残りに整理したメモを入れる
  const talk: string[] = [];
  let half = input.topics.trim() ? left / 2 : left;
  for (const m of input.history.toReversed()) {
    const line = `${m.role === "user" ? "著者" : "編集者"}: ${m.content.trim()}`;
    half -= estimateTokens(line) + 2;
    if (half < 0) {
      emit({ type: "notice", message: "Older messages were left out to fit the context" });
      break;
    }
    talk.unshift(line);
    left -= estimateTokens(line) + 2;
  }
  let topics = input.topics.trim();
  if (estimateTokens(topics) > left) {
    topics = shorten(topics, 60);
    const fits = estimateTokens(topics) <= left;
    emit({ type: "notice", message: fits ? "Long ideas were shortened to fit the context" : "The topics were left out to fit the context" });
    if (!fits) topics = "";
  }
  const user = joinParts([`# いまの内容\n${input.note.trim() || "（まだない）"}`, topics !== "" && `# 整理したメモ\n${topics}`, talk.length > 0 && `# 著者との対話\n${talk.join("\n\n")}`]);
  const { value } = await jsonChat(cfg, signal)({ system, user, schema: CONCEPT_SCHEMA }, (a) => {
    const d = readJsonAnswer(a);
    if (!Array.isArray(d?.fields)) return undefined;
    const got = new Map(d.fields.flatMap((f: { title?: unknown; text?: unknown } | null) => (typeof f?.title === "string" && typeof f.text === "string" ? [[f.title.trim(), f.text.trim()] as const] : [])));
    // 見出しがあると、ほかの項目と混ざる
    const drafts = CONCEPT_FIELDS.map((f) => ({ title: f.title, text: (got.get(f.title) ?? "").replace(/^#+[ \t]+/gm, "") }));
    return drafts.some((x) => x.text) ? drafts : undefined;
  });
  if (!value) throw new LlmError("The LLM could not make a draft in the expected form. Answer a few more questions and try again");
  return value;
}
