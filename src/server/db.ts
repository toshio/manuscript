// レビューの指摘、取り込みの履歴、対話、要約、本全体の確認の結果（SQLite）。消しても原稿には影響しない。

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChatMessage, FindingStatus, HistoryItem, NewFinding, NewIssue, Summary } from "../shared/types.ts";

/** ファイルごとに残す履歴の数 */
const KEEP_HISTORY = 100;

export interface FindingRow extends NewFinding {
  id: number;
  status: FindingStatus;
}

export interface HistoryRow {
  id: number;
  path: string;
  original: string;
  replacement: string;
  before: string;
  after: string;
  undone: number;
}

export class Db {
  readonly #db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS findings (
        id INTEGER PRIMARY KEY, book TEXT NOT NULL, path TEXT NOT NULL,
        kind TEXT NOT NULL, quote TEXT NOT NULL, reason TEXT NOT NULL, suggestion TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS findings_path ON findings (book, path);
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY, book TEXT NOT NULL, path TEXT NOT NULL, tool TEXT NOT NULL,
        original TEXT NOT NULL, replacement TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history_path ON history (book, path);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY, book TEXT NOT NULL, note TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_note ON messages (book, note);
      CREATE TABLE IF NOT EXISTS summaries (
        id INTEGER PRIMARY KEY, book TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS summaries_path ON summaries (book, path);
      CREATE TABLE IF NOT EXISTS issues (
        id INTEGER PRIMARY KEY, book TEXT NOT NULL, data TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open', created INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.#db.close();
  }

  findings(book: string, file: string): FindingRow[] {
    return this.#db
      .prepare("SELECT id, kind, quote, reason, suggestion, status FROM findings WHERE book = ? AND path = ? ORDER BY id")
      .all(book, file) as unknown as FindingRow[];
  }

  /** replaced（前のレビューの未対応の指摘）を消して、新しい指摘を入れる */
  saveFindings(book: string, file: string, replaced: number[], items: NewFinding[]): void {
    this.#db.exec("BEGIN");
    try {
      const del = this.#db.prepare("DELETE FROM findings WHERE id = ?");
      for (const id of replaced) del.run(id);
      const add = this.#db.prepare("INSERT INTO findings (book, path, kind, quote, reason, suggestion, created) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const f of items) add.run(book, file, f.kind, f.quote, f.reason, f.suggestion, Date.now());
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  setFindingStatus(book: string, id: number, status: FindingStatus): boolean {
    return this.#db.prepare("UPDATE findings SET status = ? WHERE book = ? AND id = ?").run(status, book, id).changes > 0;
  }

  addHistory(book: string, file: string, tool: string, h: Pick<HistoryRow, "original" | "replacement" | "before" | "after">): number {
    const { lastInsertRowid } = this.#db
      .prepare("INSERT INTO history (book, path, tool, original, replacement, before, after, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(book, file, tool, h.original, h.replacement, h.before, h.after, Date.now());
    this.#db
      .prepare("DELETE FROM history WHERE book = ? AND path = ? AND id NOT IN (SELECT id FROM history WHERE book = ? AND path = ? ORDER BY id DESC LIMIT ?)")
      .run(book, file, book, file, KEEP_HISTORY);
    return Number(lastInsertRowid);
  }

  history(book: string, file: string): HistoryItem[] {
    return this.#db
      .prepare("SELECT id, tool, substr(original, 1, 80) AS excerpt, created FROM history WHERE book = ? AND path = ? AND undone = 0 ORDER BY id DESC LIMIT 20")
      .all(book, file) as unknown as HistoryItem[];
  }

  /** 原稿のファイル名の変更に、指摘と履歴を合わせる。入れ替えでも混ざらないよう 2 回に分ける */
  renamePaths(book: string, renames: { from: string; to: string }[]): void {
    this.#db.exec("BEGIN");
    try {
      for (const table of ["findings", "history", "summaries"]) {
        const set = this.#db.prepare(`UPDATE ${table} SET path = ? WHERE book = ? AND path = ?`);
        for (const m of renames) set.run(`>${m.to}`, book, m.from);
        for (const m of renames) set.run(m.to, book, `>${m.to}`);
      }
      const names = new Map(renames.map((m) => [m.from, m.to]));
      for (const { id, data } of this.issues(book)) {
        const sides = data.sides.map((s) => ({ ...s, path: names.get(s.path) ?? s.path }));
        this.#db.prepare("UPDATE issues SET data = ? WHERE id = ?").run(JSON.stringify({ ...data, sides }), id);
      }
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  /** パス → 要約と、要約したときの原稿の version */
  summaries(book: string): Map<string, { version: string; summary: Summary }> {
    const rows = this.#db.prepare("SELECT path, version, data FROM summaries WHERE book = ?").all(book) as { path: string; version: string; data: string }[];
    return new Map(rows.map((r) => [r.path, { version: r.version, summary: JSON.parse(r.data) as Summary }]));
  }

  saveSummary(book: string, file: string, version: string, summary: Summary): void {
    this.#db.prepare("DELETE FROM summaries WHERE book = ? AND path = ?").run(book, file);
    this.#db.prepare("INSERT INTO summaries (book, path, version, data) VALUES (?, ?, ?, ?)").run(book, file, version, JSON.stringify(summary));
  }

  issues(book: string): { id: number; status: FindingStatus; data: NewIssue }[] {
    const rows = this.#db.prepare("SELECT id, status, data FROM issues WHERE book = ? ORDER BY id").all(book) as { id: number; status: FindingStatus; data: string }[];
    return rows.map((r) => ({ id: r.id, status: r.status, data: JSON.parse(r.data) as NewIssue }));
  }

  /** 前の確認の未対応の結果を、新しい結果に入れ替える */
  replaceIssues(book: string, items: NewIssue[]): void {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare("DELETE FROM issues WHERE book = ? AND status = 'open'").run(book);
      const add = this.#db.prepare("INSERT INTO issues (book, data, created) VALUES (?, ?, ?)");
      for (const x of items) add.run(book, JSON.stringify(x), Date.now());
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  setIssueStatus(book: string, id: number, status: FindingStatus): boolean {
    return this.#db.prepare("UPDATE issues SET status = ? WHERE book = ? AND id = ?").run(status, book, id).changes > 0;
  }

  messages(book: string, note: string): ChatMessage[] {
    return this.#db.prepare("SELECT id, role, content FROM messages WHERE book = ? AND note = ? ORDER BY id").all(book, note) as unknown as ChatMessage[];
  }

  addMessage(book: string, note: string, role: ChatMessage["role"], content: string): void {
    this.#db.prepare("INSERT INTO messages (book, note, role, content, created) VALUES (?, ?, ?, ?, ?)").run(book, note, role, content, Date.now());
  }

  clearMessages(book: string, note: string): void {
    this.#db.prepare("DELETE FROM messages WHERE book = ? AND note = ?").run(book, note);
  }

  historyRow(book: string, id: number): HistoryRow | undefined {
    return this.#db.prepare("SELECT * FROM history WHERE book = ? AND id = ?").get(book, id) as unknown as HistoryRow | undefined;
  }

  markUndone(id: number): void {
    this.#db.prepare("UPDATE history SET undone = 1 WHERE id = ?").run(id);
  }
}
