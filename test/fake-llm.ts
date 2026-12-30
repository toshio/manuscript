// OpenAI 形式の API のまねをするサーバー。reply が返した文字を、少しずつ流す

import http from "node:http";
import type { AddressInfo } from "node:net";

export interface ChatBody {
  model?: string;
  messages: { role: string; content: string }[];
  response_format?: unknown;
}
export type Reply = (body: ChatBody, req: http.IncomingMessage) => string | { status: number; body: string } | { text: string; finish: string | null } | Promise<string>;

export async function fakeLlm(reply: { fn: Reply }): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const r = await reply.fn(JSON.parse(text) as ChatBody, req);
    if (typeof r === "object" && "status" in r) return void res.writeHead(r.status).end(r.body);
    const { text: out, finish } = typeof r === "string" ? { text: r, finish: "stop" } : r;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const piece of out.match(/[\s\S]{1,5}/g) ?? []) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
    if (finish) res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
