import { useCallback, useEffect, useRef, useState } from "react";
import type { RunEvent, RunRequest } from "../shared/types.ts";

/** URL の # 以降で画面を切り替える: #/、#/books/<id>、#/books/<id>/<ファイルのパス>?line=<行> */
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

export async function post<T>(bookId: string, action: "apply" | "undo" | "finding" | "status", body: object): Promise<T> {
  return (await (await send(bookId, action, body)).json()) as T;
}

/** LLM の処理。サーバーから届いた順に onEvent を呼ぶ */
export async function runTask(bookId: string, body: RunRequest, signal: AbortSignal, onEvent: (e: RunEvent) => void): Promise<void> {
  const res = await send(bookId, "run", body, signal);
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
      if (event.type !== "text" && event.type !== "notice") finished = true;
      onEvent(event);
    }
  }
  if (!finished) throw new Error("The connection to the server was lost");
}
