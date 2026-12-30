// HTTP サーバー（node:http のみ）。
// - 既定では 0.0.0.0 で待ち受ける。外部からの接続は Windows 側で遮る前提
// - DNS rebinding への対策として、Host が localhost のときだけ応じる
// - いまは読むだけ（GET・HEAD）。書き込みを足すときは Origin も確かめること

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { BooksResponse, Section } from "../shared/types.ts";
import type { BasicAuth } from "./auth.ts";
import { BookReader } from "./book.ts";
import type { AppConfig } from "./config.ts";
import { renderMarkdown } from "./markdown.ts";
import { IMAGE_TYPES, resolveImageFile } from "./refs.ts";

export const WEB_DIR = path.resolve(import.meta.dirname, "../../dist/web");
const WEB_FILES: Record<string, string> = {
  "index.html": "text/html; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "app.js.map": "application/json; charset=utf-8",
  "styles.css": "text/css; charset=utf-8",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(data));
}

async function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, type: string, csp: string): Promise<void> {
  const st = await fs.promises.stat(file);
  const headers = {
    "Content-Type": type,
    "Cache-Control": "no-cache",
    ETag: `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": csp,
  };
  if (req.headers["if-none-match"] === headers.ETag) {
    res.writeHead(304, headers).end();
    return;
  }
  const body = await fs.promises.readFile(file);
  res.writeHead(200, { ...headers, "Content-Length": body.length }).end(req.method === "HEAD" ? undefined : body);
}

export function createServer(deps: { config: AppConfig; auth?: BasicAuth; webDir?: string }): http.Server {
  const { config, auth, webDir = WEB_DIR } = deps;
  const readers = new Map(config.books.map((b) => [b.id, new BookReader(b)]));

  const readerOf = (id: string): BookReader => {
    const r = readers.get(id);
    if (!r) throw new HttpError(404, "Unknown book");
    return r;
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, "Bad URL");
    }

    if (pathname === "/api/books") {
      const books = await Promise.all([...readers.values()].map((r) => r.summary()));
      return sendJson(res, 200, { books, syncIntervalSec: config.syncIntervalSec } satisfies BooksResponse);
    }
    const api = /^\/api\/books\/([^/]+)(\/section)?$/.exec(pathname);
    if (api) {
      const reader = readerOf(api[1]!);
      if (!api[2]) return sendJson(res, 200, await reader.read());
      const rel = url.searchParams.get("path") ?? "";
      const src = reader.readSection(rel);
      if (src === undefined) throw new HttpError(404, "File not found");
      const html = renderMarkdown(src, { bookId: reader.config.id, bookDir: reader.config.dir, path: rel });
      return sendJson(res, 200, { path: rel, html } satisfies Section);
    }

    const image = /^\/files\/([^/]+)\/(.+)$/s.exec(pathname);
    if (image) {
      const file = resolveImageFile(readerOf(image[1]!).config.dir, image[2]!);
      if (!file) throw new HttpError(404, "Not found");
      // SVG の中のスクリプトを動かさない
      return await sendFile(req, res, file, IMAGE_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }

    const name = pathname === "/" ? "index.html" : pathname.slice(1);
    const type = Object.hasOwn(WEB_FILES, name) ? WEB_FILES[name] : undefined;
    if (!type) throw new HttpError(404, "Not found");
    const file = path.join(webDir, name);
    if (!fs.existsSync(file)) throw new HttpError(503, "The web page is not built. Run: npm run build");
    await sendFile(req, res, file, type, "default-src 'self'; img-src 'self' https: http: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  }

  const server = http.createServer(async (req, res) => {
    try {
      const port = (server.address() as { port: number } | null)?.port ?? config.server.port;
      if (![`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(req.headers.host ?? "")) {
        throw new HttpError(403, `Forbidden: open this page as http://localhost:${port}/`);
      }
      if (auth && !(await auth.check(req))) return auth.reject(res);
      await handle(req, res);
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error(`[error] ${req.method} ${req.url}:`, e);
      if (res.headersSent) return void res.destroy();
      sendJson(res, known ? e.status : 500, { error: known ? e.message : "Internal server error. See the server log for details." });
    }
  });
  return server;
}
