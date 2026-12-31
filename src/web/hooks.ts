import { useCallback, useEffect, useRef, useState } from "react";
import type { Note, RunEvent } from "../shared/types.ts";

/** URL の # 以降で画面を切り替える: #/、#/books/<id>、#/books/<id>/<ファイルのパス>?line=<行>。
 * パスが notes/<名前> なら構想、topics なら整理、concept なら本の核、outline なら章構成、check なら本全体の確認、export なら出力の画面 */
export interface Route {
  bookId?: string;
  path?: string;
  line?: number;
}

export function parseRoute(hash: string): Route {
  const [p = "", query = ""] = hash.replace(/^#/, "").split("?");
  const m = /^\/books\/([^/]+)(?:\/(.+))?$/.exec(p);
  if (!m) return {};
  try {
    const line = Number(new URLSearchParams(query).get("line"));
    return { bookId: decodeURIComponent(m[1]!), ...(m[2] ? { path: decodeURIComponent(m[2]) } : {}), ...(line > 0 ? { line } : {}) };
  } catch {
    return {};
  }
}

export function href(bookId: string, path?: string, line?: number): string {
  const p = path ? "/" + path.split("/").map(encodeURIComponent).join("/") : "";
  return `#/books/${encodeURIComponent(bookId)}${p}${line ? `?line=${line}` : ""}`;
}

export function useRoute(): Route {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return parseRoute(hash);
}

/**
 * API から読む。intervalSec ごと（画面を見ているあいだだけ）と、画面に戻ったときに読み直す。
 * 中身が同じなら描き直さない。reload はすぐに読み直す
 */
export function useApi<T>(url: string | undefined, intervalSec: number): { data?: T; error?: string; reload: () => Promise<void> } {
  const loader = useRef<() => Promise<void>>(undefined);
  const reload = useCallback(async () => loader.current?.(), []);
  const [state, setState] = useState<{ url?: string | undefined; text?: string; data?: T; error?: string }>({});
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    // 後から始めた読み込みの結果だけを使う（書き込みの前の古い内容に戻さない）
    let latest = 0;
    const load = async () => {
      const turn = ++latest;
      try {
        const res = await fetch(url, { signal: abort.signal });
        const text = await res.text();
        if (abort.signal.aborted || turn !== latest) return;
        if (!res.ok) {
          let error = `Error ${res.status}`;
          try {
            error = (JSON.parse(text) as { error?: string }).error ?? error;
          } catch {
            // JSON でなければ番号だけを出す
          }
          setState({ url, error });
        } else {
          setState((s) => (s.url === url && s.text === text && !s.error ? s : { url, text, data: JSON.parse(text) as T }));
        }
      } catch {
        // サーバーが止まっているあいだは、前の内容を残してエラーを添える
        if (!abort.signal.aborted && turn === latest) setState((s) => ({ ...(s.url === url ? s : { url }), error: "Cannot connect to the server" }));
      }
    };
    loader.current = load;
    const poll = () => void (document.hidden || load());
    void load();
    const timer = intervalSec > 0 ? setInterval(poll, intervalSec * 1000) : undefined;
    document.addEventListener("visibilitychange", poll);
    return () => {
      abort.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [url, intervalSec]);
  if (state.url !== url) return { reload };
  return { reload, ...(state.data ? { data: state.data } : {}), ...(state.error ? { error: state.error } : {}) };
}

async function send(bookId: string, action: string, body: object, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api/books/${encodeURIComponent(bookId)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("Cannot connect to the server");
  }
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Error ${res.status}`);
  return res;
}

export async function post<T>(bookId: string, action: "apply" | "undo" | "finding" | "issue" | "status" | "note" | "chat-clear" | "outline-apply" | "place" | "idea" | "stage-ok", body: object): Promise<T> {
  return (await (await send(bookId, action, body)).json()) as T;
}

/** LLM の処理と EPUB・PDF の出力。サーバーから届いた順に onEvent を呼ぶ */
export async function runTask(bookId: string, action: "run" | "chat" | "suggest" | "check" | "export" | "sort" | "concept-draft", body: object, signal: AbortSignal, onEvent: (e: RunEvent) => void): Promise<void> {
  const res = await send(bookId, action, body, signal);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let finished = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = (buf + value).split("\n");
    buf = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line) as RunEvent;
      if (!["text", "notice", "progress"].includes(event.type)) finished = true;
      onEvent(event);
    }
  }
  if (!finished) throw new Error("The connection to the server was lost");
}

export async function getJson<T>(bookId: string, what: string): Promise<T> {
  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}/${what}`).catch(() => undefined);
  if (!res) throw new Error("Cannot connect to the server");
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
  return data;
}

export interface Llm {
  running: { text: string; label: string } | undefined;
  notices: string[];
  error: string;
  /** 終わったら返事を返す（check は見つかった数、ほかは空）。止めた・失敗したときは undefined。onResult には、最後の結果をそのまま渡す */
  start: (action: "chat" | "suggest" | "check" | "export" | "sort" | "concept-draft", body: object, label: string, onResult?: (e: RunEvent) => void) => Promise<string | undefined>;
  stop: () => void;
}

/** 対話、章構成の案、本全体の確認、出力の処理。画面を離れたら止める */
export function useLlm(bookId: string): Llm {
  const [running, setRunning] = useState<Llm["running"]>();
  const [notices, setNotices] = useState<string[]>([]);
  const [error, setError] = useState("");
  const ref = useRef<AbortController>(undefined);
  useEffect(() => () => ref.current?.abort(), []);
  const start: Llm["start"] = async (action, body, label, onResult) => {
    const stop = new AbortController();
    ref.current = stop;
    setNotices([]);
    setError("");
    setRunning({ text: "", label });
    let answer: string | undefined;
    try {
      await runTask(bookId, action, body, stop.signal, (e) => {
        if (e.type === "text") setRunning((r) => r && { ...r, text: r.text + e.text });
        else if (e.type === "notice") setNotices((n) => [...n, e.message]);
        else if (e.type === "error") setError(e.message);
        else if (e.type === "progress") setRunning((r) => r && { ...r, label: e.message });
        else if (e.type === "answer") answer = e.text;
        else if (e.type === "checked") answer = String(e.count);
        else {
          answer = "";
          onResult?.(e);
        }
      });
    } catch (e) {
      if (!stop.signal.aborted) setError((e as Error).message);
    }
    setRunning(undefined);
    return answer;
  };
  return { running, notices, error, start, stop: () => ref.current?.abort() };
}

/** まだ保存していないメモ。ほかの画面を見て戻ってきても残す（再読み込みの前には知らせる） */
const drafts = new Map<string, { text: string; version: string }>();
addEventListener("beforeunload", (e) => {
  if (drafts.size) e.preventDefault();
});

export interface NoteEditor {
  note: Note | undefined;
  text: string;
  dirty: boolean;
  /** 編集を始めたあとに、外でファイルが変わった */
  changedOutside: boolean;
  error: string | undefined;
  setText: (text: string) => void;
  /** 保存できたら true */
  save: () => Promise<boolean>;
  /** 編集を捨てて、ファイルの内容に戻す */
  discard: () => void;
  reload: () => Promise<void>;
}

export function useNote(bookId: string, name: string, interval: number, onSaved?: () => Promise<void>): NoteEditor {
  const { data: note, error, reload } = useApi<Note>(`/api/books/${encodeURIComponent(bookId)}/note?name=${encodeURIComponent(name)}`, interval);
  const key = `${bookId}/${name}`;
  const [, redraw] = useState(0);
  const [failure, setFailure] = useState("");
  const draft = drafts.get(key);
  const update = (d: { text: string; version: string } | undefined) => {
    if (d) drafts.set(key, d);
    else drafts.delete(key);
    redraw((n) => n + 1);
  };
  const save = async (): Promise<boolean> => {
    setFailure("");
    const d = drafts.get(key);
    if (!d) return true;
    try {
      const { version } = await post<{ version: string }>(bookId, "note", { name, ...d });
      await Promise.all([reload(), onSaved?.()]);
      // 保存しているあいだに書き足した分は残す
      const now = drafts.get(key);
      update(now && now.text !== d.text ? { text: now.text, version } : undefined);
      return true;
    } catch (e) {
      setFailure((e as Error).message);
      return false;
    }
  };
  return {
    note,
    text: draft?.text ?? note?.text ?? "",
    dirty: draft !== undefined,
    changedOutside: draft !== undefined && note !== undefined && draft.version !== note.version,
    error: error ?? (failure || undefined),
    setText: (text) => {
      if (!note) return;
      update(!draft && text === note.text ? undefined : draft?.version === note.version && text === note.text ? undefined : { text, version: draft?.version ?? note.version });
    },
    save,
    discard: () => {
      setFailure("");
      update(undefined);
    },
    reload,
  };
}
