import { useEffect, useState } from "react";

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
 * 中身が同じなら描き直さない
 */
export function useApi<T>(url: string | undefined, intervalSec: number): { data?: T; error?: string } {
  const [state, setState] = useState<{ url?: string | undefined; text?: string; data?: T; error?: string }>({});
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    let busy = false;
    const load = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const res = await fetch(url, { signal: abort.signal });
        const text = await res.text();
        if (abort.signal.aborted) return;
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
        if (!abort.signal.aborted) setState((s) => ({ ...(s.url === url ? s : { url }), error: "Cannot connect to the server" }));
      } finally {
        busy = false;
      }
    };
    void load();
    const timer = intervalSec > 0 ? setInterval(load, intervalSec * 1000) : undefined;
    document.addEventListener("visibilitychange", load);
    return () => {
      abort.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [url, intervalSec]);
  if (state.url !== url) return {};
  return { ...(state.data ? { data: state.data } : {}), ...(state.error ? { error: state.error } : {}) };
}
