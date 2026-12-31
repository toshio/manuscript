// EPUB・PDF の出力。サーバーが Docker のコンテナーで変換し、できたファイルをここからダウンロードする。

import { useState } from "react";
import type { Book, ExportFormat, ExportInfo } from "../shared/types.ts";
import { date, LlmStatus, num } from "./common.tsx";
import { href, useApi, useLlm } from "./hooks.ts";

const FORMATS: [ExportFormat, string][] = [["epub", "EPUB"], ["pdf", "PDF"]];

export function ExportPage({ book, interval }: { book: Book; interval: number }) {
  const api = `/api/books/${encodeURIComponent(book.id)}`;
  const { data, error, reload } = useApi<ExportInfo>(`${api}/export`, interval);
  const task = useLlm(book.id);
  const [done, setDone] = useState("");
  if (!data) return <p>{error ?? "Loading…"}</p>;

  const make = async (format: ExportFormat, label: string) => {
    setDone("");
    if ((await task.start("export", { format }, `Making ${label}`)) !== undefined) setDone(`${label} is ready.`);
    await reload();
  };

  return (
    <>
      <h1>Export</h1>
      <p className="muted">Makes EPUB and PDF files from a copy of the manuscript. Chapter and section numbers are added automatically.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        {FORMATS.map(([format, label]) => (
          <button key={format} type="button" className="primary" disabled={!!task.running} onClick={() => void make(format, label)}>Make {label}</button>
        ))}
      </div>
      <p className="muted hint">PDF can take several minutes. If you leave this page, the export stops.</p>
      <LlmStatus task={task} />
      {done && <p role="status">{done}</p>}

      <h2>Files</h2>
      {data.files.length === 0 && <p className="muted">No files yet.</p>}
      <ul>
        {data.files.map((f) => (
          <li key={f.format}>
            <a href={`${api}/download/${f.format}`} download>Download {f.format.toUpperCase()}</a>{" "}
            <span className="muted">{num(Math.ceil(f.size / 1024))} KB · {date(f.mtimeMs)}</span>
            {book.mtimeMs > f.mtimeMs && <span className="changed"> The manuscript has changed since then.</span>}
          </li>
        ))}
      </ul>

      <h2>Check before exporting ({data.warnings.length})</h2>
      {data.warnings.length === 0 && <p className="muted">No problems found.</p>}
      <ul>
        {data.warnings.map((w, i) => (
          <li key={i}>
            {w.path?.endsWith(".md") ? <a href={href(book.id, w.path)}>{w.path}</a> : w.path && <code>{w.path}</code>}
            {w.path && ": "}{w.message}
          </li>
        ))}
      </ul>
    </>
  );
}
