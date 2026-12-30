// 設定ファイル config.json の読み込み。PC ごとに違うので Git の管理外。ひな形は config.example.json。
// 相対パスは config.json のあるディレクトリから見たパス。先頭の ~/ はホームディレクトリ。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePasswordHash, type AuthConfig } from "./auth.ts";

export interface BookConfig {
  /** 画面の URL に使う ID */
  id: string;
  /** 本のディレクトリ（絶対パス） */
  dir: string;
}

export interface AppConfig {
  server: { host: string; port: number; auth?: AuthConfig };
  books: BookConfig[];
  /** 画面がファイルの変更を確かめる間隔（秒）。0 なら確かめない */
  syncIntervalSec: number;
}

export const DEFAULT_PORT = 4000;

export class ConfigError extends Error {
  override name = "ConfigError";
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown, where: string): string {
  if (typeof v !== "string" || v === "") throw new ConfigError(`${where}: must be a non-empty string`);
  return v;
}

function resolveDir(baseDir: string, dir: string): string {
  if (dir === "~" || dir.startsWith("~/")) return path.join(os.homedir(), dir.slice(1));
  return path.resolve(baseDir, dir);
}

export function parseConfig(raw: unknown, baseDir: string): AppConfig {
  if (!isObject(raw)) throw new ConfigError("config: must be an object");
  const cfg: AppConfig = { server: { host: "0.0.0.0", port: DEFAULT_PORT }, books: [], syncIntervalSec: 10 };

  if (raw.server !== undefined) {
    if (!isObject(raw.server)) throw new ConfigError("config.server: must be an object");
    const { host, port, auth } = raw.server;
    if (host !== undefined) cfg.server.host = str(host, "config.server.host");
    if (port !== undefined) {
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ConfigError("config.server.port: must be an integer between 1 and 65535");
      }
      cfg.server.port = port;
    }
    if (auth !== undefined) {
      if (!isObject(auth)) throw new ConfigError("config.server.auth: must be an object");
      const user = str(auth.user, "config.server.auth.user");
      if (user.includes(":")) throw new ConfigError('config.server.auth.user: must not contain ":"');
      if (!parsePasswordHash(auth.passwordHash)) {
        throw new ConfigError("config.server.auth.passwordHash: must be a hash made by npm run hash-password");
      }
      cfg.server.auth = { user, passwordHash: auth.passwordHash as string };
    }
  }

  if (raw.books !== undefined) {
    if (!Array.isArray(raw.books)) throw new ConfigError('config.books: must be a list like [{"id": "my-book", "dir": "~/books/my-book"}]');
    cfg.books = raw.books.map((b: unknown, i) => {
      const where = `config.books[${i}]`;
      if (!isObject(b)) throw new ConfigError(`${where}: must be an object with id and dir`);
      const id = str(b.id, `${where}.id`);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new ConfigError(`${where}.id: use only letters, digits, - and _ (up to 64)`);
      return { id, dir: resolveDir(baseDir, str(b.dir, `${where}.dir`)) };
    });
    const ids = cfg.books.map((b) => b.id);
    const dup = ids.find((id, i) => ids.indexOf(id) !== i);
    if (dup) throw new ConfigError(`config.books: the id "${dup}" is used more than once`);
  }

  if (raw.syncIntervalSec !== undefined) {
    const n = raw.syncIntervalSec;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new ConfigError("config.syncIntervalSec: must be a number of 0 or more");
    cfg.syncIntervalSec = n;
  }
  return cfg;
}

export function loadConfig(file: string): AppConfig {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ConfigError(`${file} not found. Copy config.example.json to config.json and edit it.`);
    }
    throw e;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${file}: invalid JSON (${(e as Error).message})`);
  }
  return parseConfig(raw, path.dirname(path.resolve(file)));
}
