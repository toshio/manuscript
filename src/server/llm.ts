// OpenAI 形式の API（LM Studio など）への接続。
// fetch は応答を 5 分までしか待たないので、時間の長いローカルの LLM のために node:http を使う。

import http from "node:http";
import https from "node:https";

export interface LlmConfig {
  /** API の URL（"http://localhost:1234/v1" など。末尾の / はなし） */
  baseUrl: string;
  /** モデル名。"" なら送らない */
  model: string;
  apiKey: string;
  temperature: number;
  /** 1 回の応答を待つ上限（秒） */
  timeoutSec: number;
  /** モデルを読み込んだときのコンテキスト長 */
  contextTokens: number;
}

export class LlmError extends Error {
  override name = "LlmError";
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export interface ChatInput {
  system: string;
  /** これまでの対話 */
  history?: { role: "user" | "assistant"; content: string }[];
  user: string;
  /** 出力の形（JSON Schema） */
  schema?: object;
}

function post(url: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, { method: "POST", headers: { ...headers, "Content-Length": Buffer.byteLength(body) }, signal }, resolve);
    req.on("error", reject);
    req.end(body);
  });
}

/** 返ってくる文字を onText に少しずつ渡し、最後に全体を返す。signal で止める */
export async function chat(cfg: LlmConfig, input: ChatInput, signal: AbortSignal, onText: (piece: string) => void): Promise<string> {
  const timeout = AbortSignal.timeout(cfg.timeoutSec * 1000);
  const both = AbortSignal.any([signal, timeout]);
  const body = JSON.stringify({
    ...(cfg.model ? { model: cfg.model } : {}),
    messages: [
      { role: "system", content: input.system },
      ...(input.history ?? []),
      { role: "user", content: input.user },
    ],
    temperature: cfg.temperature,
    stream: true,
    ...(input.schema ? { response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema: input.schema } } } : {}),
  });
  try {
    const res = await post(
      `${cfg.baseUrl}/chat/completions`,
      { "Content-Type": "application/json", ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body,
      both,
    );
    res.setEncoding("utf8");
    if (res.statusCode !== 200) {
      let detail = "";
      for await (const chunk of res) if (detail.length < 500) detail += chunk;
      throw new LlmError(`The LLM server returned ${res.statusCode}. ${detail.slice(0, 500)}`, res.statusCode);
    }
    let text = "";
    let finish: string | undefined;
    let buf = "";
    const onLine = (line: string) => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        finish ??= "stop";
        return;
      }
      const event = JSON.parse(data) as { error?: { message?: string } | string; choices?: { delta?: { content?: string }; finish_reason?: string }[] };
      if (event.error) throw new LlmError(`The LLM server reported an error: ${typeof event.error === "string" ? event.error : event.error.message}`);
      const choice = event.choices?.[0];
      if (choice?.delta?.content) {
        text += choice.delta.content;
        onText(choice.delta.content);
      }
      if (choice?.finish_reason) finish = choice.finish_reason;
    };
    for await (const chunk of res) {
      buf += chunk;
      const lines = buf.split("\n");
      buf = lines.pop()!;
      for (const line of lines) onLine(line.trim());
    }
    onLine(buf.trim());
    if (finish === "length") throw new LlmError("The answer was cut off because the context is full. Choose a smaller target, or load the model with a longer context and raise contextTokens");
    if (finish === undefined) throw new LlmError("The answer from the LLM server ended early");
    return text;
  } catch (e) {
    if (e instanceof LlmError || signal.aborted) throw e;
    if (timeout.aborted) throw new LlmError(`The LLM server did not finish within ${cfg.timeoutSec} seconds`);
    if (e instanceof SyntaxError) throw new LlmError("The LLM server returned an unexpected answer");
    const err = e as NodeJS.ErrnoException;
    throw new LlmError(`Cannot connect to the LLM server (${cfg.baseUrl}): ${err.code ?? err.message}`);
  }
}

/** 考えた過程（<think>）と、全体を囲むコードブロックを外す */
export function cleanAnswer(answer: string, original = ""): string {
  const s = answer.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (original.trimStart().startsWith("```")) return s;
  return /^```(?:markdown|md|json)?[ \t]*\n([\s\S]*)\n```$/.exec(s)?.[1]?.trim() ?? s;
}

/** 応答の中の JSON を読む。JSON でなければ undefined */
export function readJsonAnswer(answer: string): Record<string, unknown> | undefined {
  try {
    const s = cleanAnswer(answer);
    const data: unknown = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
    return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 決まった形の JSON で答えさせる。parse が undefined を返したら（形が違ったら）1 回だけやり直す。
 * 出力の形の指定（JSON Schema）に対応していないサーバーでは、指定なしで頼む
 */
export function jsonChat(cfg: LlmConfig, signal: AbortSignal, onText: (piece: string) => void = () => {}) {
  let useSchema = true;
  const once = async (input: ChatInput & { schema: object }): Promise<string> => {
    const { schema, ...plain } = input;
    if (!useSchema) return await chat(cfg, plain, signal, onText);
    try {
      return await chat(cfg, input, signal, onText);
    } catch (e) {
      if (!(e instanceof LlmError) || e.status !== 400) throw e;
      useSchema = false;
      return await chat(cfg, plain, signal, onText);
    }
  };
  return async <T>(input: ChatInput & { schema: object }, parse: (answer: string) => T | undefined, onRetry: () => void = () => {}): Promise<{ value: T | undefined; answer: string }> => {
    let answer = await once(input);
    let value = parse(answer);
    if (value === undefined) {
      onRetry();
      answer = await once(input);
      value = parse(answer);
    }
    return { value, answer };
  };
}

/** トークン数の見積もり。足りなくならないよう、日本語は 1 文字 1 トークンと多めに数える */
export function estimateTokens(s: string): number {
  let ascii = 0;
  let other = 0;
  for (const c of s) if (c.charCodeAt(0) < 0x80) ascii++;
  else other++;
  return Math.ceil(other + ascii / 3);
}
