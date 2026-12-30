import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { BasicAuth, hashPassword } from "../src/server/auth.ts";
import { ConfigError, parseConfig } from "../src/server/config.ts";
import { Db } from "../src/server/db.ts";
import { createServer } from "../src/server/server.ts";
import { makeBook } from "./fixture.ts";

const dir = makeBook();
let server: http.Server;
let port: number;

const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
/** fetch はパスの .. を畳んでしまうので、そのまま送れる http.request を使う */
const get = (p: string, headers: Record<string, string> = {}, method = "GET") =>
  new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c)).on("end", () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on("error", reject).end();
  });

before(async () => {
  fs.writeFileSync(path.join(dir, "secret.txt"), "x");
  fs.symlinkSync("/etc/hostname", path.join(dir, "030000_Document/030100_Paper/link.jpg"));
  server = createServer({ config: parseConfig({ books: [{ id: "b", dir }] }, "/"), db: new Db(":memory:") });
  port = await listen(server);
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("API と画像", async () => {
  const books = JSON.parse((await get("/api/books")).body);
  assert.equal(books.books[0].files, 5);
  assert.equal("entries" in books.books[0], false);
  assert.equal(JSON.parse((await get("/api/books/b")).body).entries.length, 5);
  assert.match(JSON.parse((await get("/api/books/b/section?path=000000_Preface/000000_Preface.md")).body).html, /はじめに/);
  const img = await get("/files/b/030000_Document/030100_Paper/scan.jpg");
  assert.deepEqual([img.status, img.headers["content-type"], img.body], [200, "image/jpeg", "jpg"]);
});

test("本の外や、本文・画像でないファイルは返さない", async () => {
  for (const p of [
    "/files/b/../../etc/passwd",
    "/files/b/%2e%2e/%2e%2e/etc/passwd",
    "/files/b/secret.txt",
    "/files/b/book.json",
    "/files/b/030000_Document/030100_Paper/link.jpg",
    "/api/books/b/section?path=../x/010000_a.md",
    "/api/books/b/section?path=README.md",
    "/api/books/b/section?path=notes/ideas.md",
    "/api/books/none",
    "/../package.json",
    "/constructor",
  ]) {
    assert.equal((await get(p)).status, 404, p);
  }
});

test("Host と、使えないメソッドを断る", async () => {
  assert.equal((await get("/api/books", { Host: "evil.example" })).status, 403);
  assert.equal((await get("/api/books", {}, "PUT")).status, 405);
});

test("BASIC 認証", async () => {
  const auth = new BasicAuth({ user: "me", passwordHash: await hashPassword("password1") });
  const s = createServer({ config: parseConfig({ books: [] }, "/"), db: new Db(":memory:"), auth });
  const main = port;
  port = await listen(s);
  try {
    assert.equal((await get("/api/books")).status, 401);
    assert.equal((await get("/api/books", { Authorization: "Basic " + Buffer.from("me:password1").toString("base64") })).status, 200);
  } finally {
    s.close();
    port = main;
  }
});

test("設定", () => {
  const cfg = parseConfig({ books: [{ id: "a", dir: "~/x" }, { id: "b", dir: "./y" }] }, "/base");
  assert.equal(cfg.server.port, 4000);
  assert.deepEqual(cfg.books.map((b) => b.dir), [path.join(os.homedir(), "x"), "/base/y"]);
  assert.throws(() => parseConfig({ books: [{ id: "a", dir: "x" }, { id: "a", dir: "y" }] }, "/"), ConfigError);
  assert.equal(cfg.llm, undefined);
  assert.equal(parseConfig({ llm: { baseUrl: "http://localhost:1234/v1/" } }, "/").llm!.baseUrl, "http://localhost:1234/v1");
  assert.throws(() => parseConfig({ llm: { baseUrl: "localhost" } }, "/"), ConfigError);
  assert.throws(() => parseConfig({ books: [{ id: "a/b", dir: "x" }] }, "/"), ConfigError);
});
