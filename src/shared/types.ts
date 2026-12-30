// サーバーと画面で共有する型

export type Severity = "warning" | "info";

/** LLM を使わない検査で見つかったこと */
export interface Problem {
  code: string;
  severity: Severity;
  message: string;
  /** 本のディレクトリからのパス */
  path?: string;
  /** 1 から始まる行番号 */
  line?: number;
}

/** 本文の ★（あとで書く・確かめる） */
export interface Todo {
  path: string;
  line: number;
  text: string;
}

/** 章・節・項の 1 ファイル */
export interface Entry {
  /** 本のディレクトリからのパス（030000_Document/030100_Paper.md） */
  path: string;
  /** ファイル名の 6 桁の番号 */
  code: string;
  /** 1: 章、2: 節、3: 項 */
  level: 1 | 2 | 3;
  title: string;
  /** 文字数（空白、記法、コードブロック、ルビの読みを除く） */
  chars: number;
  mtimeMs: number;
  warnings: number;
  todos: number;
  /** Git で未コミットの変更がある */
  changed: boolean;
}

export interface BookSummary {
  id: string;
  title: string;
  author: string;
  kind: "technical" | "essay" | "";
  dir: string;
  chars: number;
  files: number;
  mtimeMs: number;
  warnings: number;
  todos: number;
  /** 本を読めなかった理由 */
  error?: string;
}

export interface Book extends BookSummary {
  entries: Entry[];
  problems: Problem[];
  todoList: Todo[];
  /** Git で管理していない・状態を取れないときは null */
  git: { branch: string; changes: number } | null;
}

export interface BooksResponse {
  books: BookSummary[];
  syncIntervalSec: number;
}

export interface Section {
  path: string;
  html: string;
}
