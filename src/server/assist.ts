// 整理・レビュー・推敲。原稿の一部を LLM に渡し、提案や指摘にして返す。ここでは原稿に書き込まない。

import fs from "node:fs";
import path from "node:path";
import { hunks } from "../shared/diff.ts";
import { KINDS, PROMPTS, type Kind, type NewFinding, type Proposal, type RunEvent, type Task } from "../shared/types.ts";
import { chat, cleanAnswer, estimateTokens, LlmError, type LlmConfig } from "./llm.ts";
import { lexBlocks } from "./markdown.ts";

export const PROMPT_DIR = path.resolve(import.meta.dirname, "../../prompts");

/** 差分や指摘を取り出せるように、どのプロンプトの後ろにも付ける決まり */
const RULES: Record<Task, string> = {
  compose: `# 出力の形
- 整理した後の本文だけを Markdown で出力してください。前置き、説明、感想は書かないでください
- 全体をコードブロックで囲まないでください
- 原稿にある見出し、画像 ![...](...)、リンク、コードブロック、HTML のタグ（ruby など）は残してください`,
  polish: `# 出力の形
- 直した後の本文だけを出力してください。前置き、説明、感想は書かないでください
- 全体をコードブロックで囲まないでください
- 改行と段落の区切りは、できるだけ元のままにしてください
- 見出し、画像 ![...](...)、リンクの URL、コードブロック、HTML のタグ（ruby など）、★ の印は変えないでください`,
  review: `# 出力の形
次の形の JSON だけを出力してください。指摘がなければ findings を空にしてください。
{"findings": [{"quote": "...", "kind": "...", "reason": "...", "suggestion": "..."}]}
- quote: 指摘する箇所を、原稿から一字一句そのまま書き写したもの（1 文程度。改行を含めない）
- kind: structure、logic、clarity、fact、notation のどれか
- reason: なぜ直したほうがよいか
- suggestion: 直し方の案`,
};

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          quote: { type: "string" },
          kind: { type: "string", enum: Object.keys(KINDS) },
          reason: { type: "string" },
          suggestion: { type: "string" },
        },
        required: ["quote", "kind", "reason", "suggestion"],
        additionalProperties: false,
      },
    },
  },
  required: ["findings"],
  additionalProperties: false,
};

/** 応答のために空けておくトークン数 */
function answerTokens(task: Task, input: number): number {
  return task === "review" ? 2000 : Math.ceil(input * (task === "compose" ? 1.5 : 1.2)) + 100;
}

export interface Part {
  /** 先頭の行番号 */
  line: number;
  text: string;
}

/**
 * 原稿の行を、1 回に渡せる大きさに分ける。見出しの単位でまとめ、それでも大きければ段落で分ける。
 * fits は、その文字を 1 回で渡せるかを返す
 */
export function splitParts(lines: string[], firstLine: number, fits: (text: string) => boolean): Part[] {
  const join = (start: number, end: number) => lines.slice(start - 1, end).join("\n");
  const blocks = lexBlocks(lines.join("\n")).filter((b) => b.token.type !== "space");
  const groups: { start: number; end: number }[][] = [];
  for (const b of blocks) {
    if (b.token.type === "heading" || groups.length === 0) groups.push([]);
    groups.at(-1)!.push({ start: b.line, end: b.end });
  }
  const units = groups.flatMap((g) => {
    const [first, second, ...rest] = g;
    if (fits(join(first!.start, g.at(-1)!.end))) return [{ start: first!.start, end: g.at(-1)!.end }];
    // 見出しだけが前の部分に残らないよう、次の段落と一緒にする
    return second && fits(join(first!.start, second.end)) ? [{ start: first!.start, end: second.end }, ...rest] : g;
  });
  const parts: { start: number; end: number }[] = [];
  for (const u of units) {
    const last = parts.at(-1);
    if (last && fits(join(last.start, u.end))) last.end = u.end;
    else if (fits(join(u.start, u.end))) parts.push({ ...u });
    else throw new LlmError(`The paragraph at line ${firstLine + u.start - 1} is too long for the context. Load the model with a longer context and raise contextTokens`);
  }
  return parts.map((p) => ({ line: firstLine + p.start - 1, text: join(p.start, p.end) }));
}

/** 取り込む前に確かめてほしいこと: 消えた画像・リンク・コード・★ と、元の文章にない数字 */
export function cautionsFor(original: string, replacement: string): string[] {
  const out: string[] = [];
  const all = (s: string, re: RegExp) => [...new Set([...s.matchAll(re)].map((m) => m[1]!))];
  const lost = (re: RegExp) => all(original, re).filter((x) => !replacement.includes(x));
  const links = lost(/\]\(([^)\s]+)[^)]*\)/g);
  if (links.length) out.push(`Images or links were removed: ${links.join(", ")}`);
  if (lost(/^(```[^\n]*\n[\s\S]*?^```)/gm).length) out.push("A code block was changed or removed");
  if (original.includes("★") && !replacement.includes("★")) out.push("The ★ mark was removed");
  const digits = (s: string) => s.normalize("NFKC").replace(/(\d),(?=\d{3})/g, "$1");
  const known = new Set(digits(original).match(/\d+/g) ?? []);
  const added = [...new Set(digits(replacement).replace(/^\s*\d+\.\s/gm, "").match(/\d+/g) ?? [])].filter((n) => !known.has(n));
  if (added.length) out.push(`Numbers that are not in the original: ${added.join(", ")}`);
  return out;
}

/** 決まった形でなければ undefined */
export function parseFindings(answer: string): NewFinding[] | undefined {
  try {
    const s = cleanAnswer(answer);
    const data = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)) as { findings?: unknown };
    if (!Array.isArray(data.findings)) return undefined;
    return data.findings.map((f: Record<string, unknown>) => {
      const text = (k: string) => {
        if (typeof f[k] !== "string") throw new Error(`${k} is missing`);
        return f[k].trim();
      };
      const kind = text("kind");
      return { quote: text("quote"), reason: text("reason"), suggestion: text("suggestion"), kind: Object.hasOwn(KINDS, kind) ? (kind as Kind) : "clarity" };
    });
  } catch {
    return undefined;
  }
}

/** 引用した箇所の行番号。空白と記法の違いは無視する。見つからなければ null */
export function locateQuote(source: string, quote: string): number | null {
  const strip = (s: string) => s.replace(/<[^>]*>|[\s*`]/g, "");
  const want = strip(quote);
  if (want === "") return null;
  const lines = source.split("\n").map(strip);
  const at = lines.join("").indexOf(want);
  if (at < 0) return null;
  let end = 0;
  return lines.findIndex((l) => (end += l.length) > at) + 1;
}

export interface AssistInput {
  prompt: (typeof PROMPTS)[number];
  instructions: string;
  /** 改行を LF にそろえた本文の全体 */
  source: string;
  start: number;
  end: number;
  bookTitle: string;
  /** 目次の行。いま扱う節には印を付けておく */
  toc: string[];
  style: string;
}

/** 提案・指摘を返す。途中の文字は emit で渡す */
export async function runAssist(
  cfg: LlmConfig,
  input: AssistInput,
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
): Promise<{ proposals: Proposal[] } | { findings: NewFinding[] } | { raw: string }> {
  const { task } = input.prompt;
  const lines = input.source.split("\n");
  let { start, end } = input;
  const blank = (n: number) => lines[n - 1]!.trim() === "";
  while (start < end && blank(start)) start++;
  while (end > start && blank(end)) end--;
  // 整理では先頭の見出しを渡さずに残す（題名を変えたり消したりさせない）
  let heading = "";
  if (task === "compose" && /^#{1,6}\s/.test(lines[start - 1]!)) {
    heading = lines[start - 1]!;
    start++;
    while (start < end && blank(start)) start++;
  }
  if (start > end || lines.slice(start - 1, end).every((l) => l.trim() === "")) throw new LlmError("There is no text to work on in the target");
  const target = lines.slice(start - 1, end);

  const system = (withToc: boolean) =>
    [
      fs.readFileSync(path.join(PROMPT_DIR, `${input.prompt.id}.md`), "utf8").trim(),
      `# 本について\n書名: ${input.bookTitle}${heading ? `\nこの原稿の見出し（出力には書かない）: ${heading}` : ""}`,
      input.style && `# この本の文体・表記の決まり\n${input.style}`,
      withToc && input.toc.length > 1 && `# 本の目次（参考。▶ がいまの原稿）\n${input.toc.join("\n")}`,
      input.instructions.trim() && `# 今回の追加の指示（優先してください）\n${input.instructions.trim()}`,
      RULES[task],
    ]
      .filter(Boolean)
      .join("\n\n");
  const fitsWith = (sys: string) => {
    const room = cfg.contextTokens - estimateTokens(sys) - 100;
    return (text: string) => {
      const n = estimateTokens(text);
      return n + answerTokens(task, n) <= room;
    };
  };

  // 収まらなければ、目次を外し、それでも足りなければ分ける
  let sys = system(true);
  let parts: Part[] = [{ line: start, text: target.join("\n") }];
  if (!fitsWith(sys)(parts[0]!.text)) {
    sys = system(false);
    emit({ type: "notice", message: "The table of contents was left out to fit the context" });
    if (!fitsWith(sys)(parts[0]!.text)) {
      parts = splitParts(target, start, fitsWith(sys));
      emit({ type: "notice", message: `The target was split into ${parts.length} parts to fit the context` });
    }
  }

  const ask = (user: string, schema?: object) => chat(cfg, { system: sys, user, ...(schema ? { schema } : {}) }, signal, (text) => emit({ type: "text", text }));

  if (task === "review") {
    const findings: NewFinding[] = [];
    let schema: object | undefined = REVIEW_SCHEMA;
    for (const part of parts) {
      const review = async (): Promise<string> => {
        try {
          return await ask(part.text, schema);
        } catch (e) {
          // 出力の形の指定に対応していないサーバーでは、指定なしで頼む
          if (!schema || !(e instanceof LlmError) || e.status !== 400) throw e;
          schema = undefined;
          return await ask(part.text);
        }
      };
      let answer = await review();
      let found = parseFindings(answer);
      if (!found) {
        emit({ type: "notice", message: "The answer was not in the expected form. Trying once more" });
        answer = await review();
        found = parseFindings(answer);
      }
      if (!found) return { raw: cleanAnswer(answer) };
      findings.push(...found);
    }
    return { findings };
  }

  const answers: string[] = [];
  for (const part of parts) {
    const answer = cleanAnswer(await ask(part.text), part.text);
    if (answer === "") throw new LlmError("The LLM returned an empty answer");
    answers.push(answer);
    emit({ type: "text", text: "\n\n" });
  }
  if (task === "compose") {
    const original = target.join("\n");
    const replacement = answers.join("\n\n");
    return { proposals: [{ line: start, original, replacement, cautions: cautionsFor(original, replacement) }] };
  }
  return {
    proposals: parts.flatMap((part, i) =>
      hunks(part.text.split("\n"), answers[i]!.split("\n"), part.line).map((h) => ({ ...h, cautions: cautionsFor(h.original, h.replacement) })),
    ),
  };
}
