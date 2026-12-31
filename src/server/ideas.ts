// 構想の対話と、章構成の案（LLM）。どちらも結果を返すだけで、ファイルには書かない。

import fs from "node:fs";
import path from "node:path";
import type { ChatMessage, RunEvent } from "../shared/types.ts";
import { PROMPT_DIR } from "./assist.ts";
import { chat, cleanAnswer, estimateTokens, LlmError, type LlmConfig } from "./llm.ts";

const ANSWER_TOKENS = 1500;
const OUTLINE_TOKENS = 3000;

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
  input: { book: BookContext; note: string; history: ChatMessage[]; message: string },
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<string> {
  const room = cfg.contextTokens - Math.min(ANSWER_TOKENS, Math.floor(cfg.contextTokens / 4)) - 100 - estimateTokens(input.message);
  const system = (withToc: boolean) =>
    joinParts([prompt("ideas"), aboutBook(input.book), withToc && input.book.toc !== "" && `# 今の目次\n${input.book.toc}`, `# 著者のメモ\n${input.note.trim() || "（まだ何も書かれていない）"}`]);
  let sys = system(true);
  if (estimateTokens(sys) > room) {
    sys = system(false);
    emit({ type: "notice", message: "The table of contents was left out to fit the context" });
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
    /** 今の原稿から作った案。details は章の中の見出しも含む。原稿がなければ "" */
    current: { brief: string; details: string };
    instructions: string;
  },
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<string> {
  const user = input.notes
    .filter((n) => n.text.trim())
    .map((n) => `# メモ: ${n.name}\n\n${n.text.trim()}`)
    .join("\n\n");
  if (!user && !input.current.brief) throw new LlmError("There is nothing to make an outline from. Write some notes first");
  const system = (current: string) =>
    joinParts([
      prompt("outline"),
      aboutBook(input.book),
      current !== "" && `# 今の構成\nすでに原稿があります。残すものは残し、必要なら順番を変えたり、章や節を足したりしてください。見出しを省かないでください。\n\n${current.trim()}`,
      input.instructions.trim() && `# 今回の追加の指示（優先してください）\n${input.instructions.trim()}`,
      OUTLINE_RULES,
    ]);
  const fits = (sys: string) => estimateTokens(sys) + estimateTokens(user) + Math.min(OUTLINE_TOKENS, Math.floor(cfg.contextTokens / 3)) + 100 <= cfg.contextTokens;
  let sys = system(input.current.details);
  if (!fits(sys)) {
    sys = system(input.current.brief);
    if (!fits(sys)) throw new LlmError("The notes are too long for the context. Choose fewer notes, or load the model with a longer context and raise contextTokens");
    emit({ type: "notice", message: "The headings inside each file were left out to fit the context" });
  }
  const answer = cleanAnswer(await chat(cfg, { system: sys, user: user || "今の構成を見直してください。" }, signal, (text) => emit({ type: "text", text })));
  if (!/^# /m.test(answer)) throw new LlmError("The answer has no chapters. Try again, or change the instructions");
  return answer + "\n";
}
