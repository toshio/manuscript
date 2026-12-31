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
  /** book.json の status */
  status: Status | "";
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
  /** config.json に llm がある */
  llm: boolean;
}

export interface Section {
  path: string;
  html: string;
  /** 改行を LF にそろえた本文 */
  source: string;
  version: string;
  headings: HeadingRange[];
  findings: Finding[];
  history: HistoryItem[];
}

// ---- LLM による整理・レビュー・推敲 ----

export const STATUSES = ["idea", "draft", "review", "done"] as const;
export type Status = (typeof STATUSES)[number];

export type Task = "compose" | "review" | "polish";

/** prompts/<id>.md を使う */
export const PROMPTS = [
  { id: "compose", task: "compose", label: "Organize into prose" },
  { id: "review-technical", task: "review", label: "Technical book" },
  { id: "review-essay", task: "review", label: "Essay" },
  { id: "polish-proofread", task: "polish", label: "Fix errors only" },
  { id: "polish-readable", task: "polish", label: "Make it easier to read" },
] as const satisfies readonly { id: string; task: Task; label: string }[];

export const KINDS = { structure: "Structure", logic: "Logic", clarity: "Clarity", fact: "Fact check", notation: "Notation" } as const;
export type Kind = keyof typeof KINDS;

export interface NewFinding {
  kind: Kind;
  /** 原稿からの引用 */
  quote: string;
  reason: string;
  suggestion: string;
}

export type FindingStatus = "open" | "done" | "dismissed";

export interface Finding extends NewFinding {
  id: number;
  status: FindingStatus;
  /** 引用した箇所の行。いまの原稿に見つからなければ null */
  line: number | null;
}

export interface HistoryItem {
  id: number;
  tool: string;
  excerpt: string;
  created: number;
}

/** 見出しから、次の同じか上の階層の見出しの前まで */
export interface HeadingRange {
  title: string;
  depth: number;
  start: number;
  end: number;
}

export interface RunRequest {
  path: string;
  /** 画面が見ている内容（Section.version） */
  version: string;
  prompt: string;
  instructions: string;
  /** 対象の行（1 から。両端を含む） */
  start: number;
  end: number;
}

export interface Proposal {
  line: number;
  original: string;
  replacement: string;
  /** 取り込む前に確かめてほしいこと */
  cautions: string[];
}

/** POST /run の応答。1 行に 1 つの JSON で少しずつ返す */
export type RunEvent =
  | { type: "notice"; message: string }
  | { type: "text"; text: string }
  /** 整理・推敲の結果。整理は 1 つ、推敲は変わった箇所の数だけある */
  | { type: "proposals"; proposals: Proposal[] }
  | { type: "findings"; count: number }
  /** いま何をしているか（本全体の確認） */
  | { type: "progress"; message: string }
  /** 本全体の確認が終わった */
  | { type: "checked"; count: number }
  /** EPUB・PDF ができた */
  | { type: "exported" }
  /** 素材を話題に分ける案 */
  | { type: "topics"; groups: TopicGroup[] }
  /** 本の核の下書き */
  | { type: "concept"; fields: ConceptDraft[] }
  /** 対話の返事、章構成の案の全体 */
  | { type: "answer"; text: string }
  /** 指摘が決まった形にならなかったときの、そのままの文字 */
  | { type: "raw"; text: string }
  | { type: "error"; message: string };

export interface ApplyRequest {
  path: string;
  /** 行番号がどの内容のものか。"" なら行番号を使わず、1 か所だけ一致するときに限って書き込む */
  version: string;
  line: number;
  original: string;
  replacement: string;
  tool: Task | "edit";
}

export interface ApplyResponse {
  version: string;
  line: number;
  /** 行番号のとおりの場所に書いた（false なら、外で変わった原稿から場所を探した） */
  exact: boolean;
  historyId: number;
}

// ---- 構想と章構成 ----

export interface NoteInfo {
  name: string;
  mtimeMs: number;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
}

export interface Note {
  name: string;
  text: string;
  /** まだないメモは "" */
  version: string;
  messages: ChatMessage[];
}

/** 素材の 1 項目（箇条書きの 1 つ、または 1 段落） */
export interface Idea {
  /** 中身から作る値。空白の違いは無視する */
  key: string;
  text: string;
  /** 素材での見出し */
  heading: string;
}

export interface TopicGroup {
  topic: string;
  /** same: 同じ内容らしい、ほかの項目の文 */
  items: { key: string; text: string; same?: string }[];
}

export interface ConceptDraft {
  title: string;
  text: string;
}

/** 前の工程のファイルが、確かめたあとで変わったところ */
export interface UpstreamChange {
  name: string;
  added: string[];
  removed: string[];
}

/** 後の工程（本の核、章構成の案）の状態 */
export interface StageInfo {
  /** 中身がある */
  started: boolean;
  /** 前の工程が変わったところ。なければ空 */
  changes: UpstreamChange[];
  /** 「確かめた」とするときに送り返す、前の工程の内容を表す値 */
  token: string;
}

/** 構想の 4 つの工程の状態 */
export interface Stages {
  /** 素材の項目の数 */
  ideas: number;
  topics: {
    /** 今ある話題 */
    names: string[];
    /** まだ整理していない素材 */
    fresh: Idea[];
    /** 素材から消えた（または書き変わった）が、整理したほうに残っているもの */
    gone: { key: string; text: string; /** 整理したほうに、同じ文のまま残っている */ found: boolean }[];
    /** 使わないとしたもの */
    left: { key: string; text: string }[];
  };
  concept: StageInfo & { empty: string[] };
  outline: StageInfo;
}

/** 章構成の案を実行すると起きること */
export interface OutlinePlan {
  errors: string[];
  warnings: string[];
  creates: { path: string; title: string }[];
  renames: { from: string; to: string }[];
  /** リンクを直すファイル（新しいパス） */
  links: string[];
  /** 確かめた内容と、実行するときの内容が同じかを見る値 */
  token: string;
}

// ---- 本全体の確認 ----

export interface Summary {
  summary: string;
  points: string[];
  terms: string[];
}

export interface SummaryInfo {
  path: string;
  title: string;
  /** short: 短いので要約しない。stale: 要約のあとで原稿が変わった */
  state: "fresh" | "stale" | "none" | "short";
  summary?: Summary;
}

export const ISSUE_KINDS = { duplicate: "Duplicate", contradiction: "Contradiction", term: "Terms" } as const;
export type IssueKind = keyof typeof ISSUE_KINDS;

export interface NewIssue {
  kind: IssueKind;
  /** 関係する節と、その中の引用（なければ ""） */
  sides: { path: string; quote: string }[];
  /** 用語の揺れで、違う言い方 */
  terms: string[];
  reason: string;
  suggestion: string;
  /** 原文を読み直して確かめ、引用も見つかった */
  verified: boolean;
}

export interface Place {
  path: string;
  line: number;
}

export interface WordForm {
  text: string;
  places: Place[];
}

export interface Issue extends Omit<NewIssue, "sides" | "terms"> {
  id: number;
  status: FindingStatus;
  sides: { path: string; quote: string; line: number | null }[];
  terms: WordForm[];
}

export interface BookCheck {
  summaries: SummaryInfo[];
  issues: Issue[];
  /** 長音や大文字・小文字だけが違う言葉（LLM を使わない） */
  variants: WordForm[][];
}

// ---- EPUB・PDF の出力 ----

export type ExportFormat = "epub" | "pdf";

export interface ExportInfo {
  /** 作ってあるファイル */
  files: { format: ExportFormat; size: number; mtimeMs: number }[];
  /** 作る前に見てほしいこと */
  warnings: { message: string; path?: string }[];
}
