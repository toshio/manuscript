// 節の画面: 左に原稿（または提案）、右に対象と処理の選択、指摘、検査の結果。

import { memo, useEffect, useRef, useState } from "react";
import {
  KINDS, PROMPTS, STATUSES,
  type ApplyResponse, type Book, type Entry, type Finding, type FindingStatus, type Section, type Status, type Task,
} from "../shared/types.ts";
import { date, plural, ProblemList, STATUS_LABELS, TodoList } from "./common.tsx";
import { href, post, runTask, useApi } from "./hooks.ts";
import { ComposeView, PolishView, type Result } from "./Proposals.tsx";

const TASKS: Record<Task, string> = { compose: "Compose", review: "Review", polish: "Polish" };

/** まだ取り込んでいない提案。ほかの節を見て戻ってきても残す（再読み込みでは消える） */
const results = new Map<string, Result>();

const Manuscript = memo(function Manuscript({ html }: { html: string }) {
  return <article className="manuscript" dangerouslySetInnerHTML={{ __html: html }} />;
});

interface Range {
  start: number;
  end: number;
}

interface Props {
  book: Book;
  path: string;
  entry: Entry | undefined;
  line: number | undefined;
  interval: number;
  llm: boolean;
  /** 本の情報（目次や文字数）を読み直す */
  onChange: () => Promise<void>;
}

export function SectionView({ book, path, entry, line, interval, llm, onChange }: Props) {
  const { data, error, reload } = useApi<Section>(`/api/books/${encodeURIComponent(book.id)}/section?path=${encodeURIComponent(path)}`, interval);
  const box = useRef<HTMLDivElement>(null);
  const loaded = data !== undefined;

  const [task, setTask] = useState<Task>("compose");
  const [prompts, setPrompts] = useState<Record<Task, string>>({
    compose: "compose",
    review: book.kind === "essay" ? "review-essay" : "review-technical",
    polish: "polish-proofread",
  });
  const [instructions, setInstructions] = useState("");
  /** "file"、"selection"、見出しなら先頭の行番号 */
  const [target, setTarget] = useState("file");
  const [selection, setSelection] = useState<(Range & { version: string }) | undefined>();
  const [running, setRunning] = useState<{ stop: AbortController; text: string; task: Task } | undefined>();
  const [notices, setNotices] = useState<string[]>([]);
  const [failure, setFailure] = useState("");
  const [raw, setRaw] = useState("");
  const [editing, setEditing] = useState<(Range & { version: string; original: string; text: string }) | undefined>();
  const key = `${book.id}/${path}`;
  const [result, setResultState] = useState<Result | undefined>(() => results.get(key));
  const setResult = (r: Result | undefined) => {
    if (r) results.set(key, r);
    else results.delete(key);
    setResultState(r);
  };

  const showingText = !result && !editing;
  // 指摘の行を含むブロックへ移る（自動の読み直しでは動かさない）
  useEffect(() => {
    if (!loaded || !showingText) return;
    if (!line) {
      scrollTo(0, 0);
      return;
    }
    const blocks = [...(box.current?.querySelectorAll<HTMLElement>("[data-line]") ?? [])];
    const block = blocks.findLast((b) => Number(b.dataset.line) <= line);
    if (!block) return;
    block.scrollIntoView({ block: "center" });
    block.classList.add("target");
    return () => block.classList.remove("target");
  }, [line, loaded, showingText]);

  // 画面を離れたら、動いている処理を止める
  const stopRef = useRef<AbortController>(undefined);
  useEffect(() => () => stopRef.current?.abort(), []);

  // 行番号は選んだときの内容のものなので、原稿が変わったら使わない
  const selected = selection && selection.version === data?.version ? selection : undefined;
  const heading = data?.headings.find((h) => String(h.start) === target);
  const targetValue = target === "selection" ? (selected ? target : "file") : heading ? target : "file";
  const range: Range | undefined = !data
    ? undefined
    : targetValue === "selection"
      ? selected
      : heading ?? { start: 1, end: data.source.split("\n").length };

  /** 原稿の上でなぞった範囲を、段落の単位で対象にする */
  const pickSelection = () => {
    const sel = getSelection();
    if (!data || !sel || sel.isCollapsed) return;
    const blockOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[data-line]");
    const a = blockOf(sel.anchorNode);
    const b = blockOf(sel.focusNode);
    if (!a || !b || !box.current?.contains(a) || !box.current.contains(b)) return;
    setSelection({
      start: Math.min(Number(a.dataset.line), Number(b.dataset.line)),
      end: Math.max(Number(a.dataset.end), Number(b.dataset.end)),
      version: data.version,
    });
    setTarget("selection");
  };

  const refresh = () => Promise.all([reload(), onChange()]);

  const run = async () => {
    if (!data || !range) return;
    const stop = new AbortController();
    stopRef.current = stop;
    setNotices([]);
    setFailure("");
    setRaw("");
    setRunning({ stop, text: "", task });
    try {
      const body = { path, version: data.version, prompt: prompts[task], instructions, start: range.start, end: range.end };
      await runTask(book.id, "run", body, stop.signal, (e) => {
        if (e.type === "text") setRunning((r) => r && { ...r, text: r.text + e.text });
        else if (e.type === "notice") setNotices((n) => [...n, e.message]);
        else if (e.type === "raw") setRaw(e.text);
        else if (e.type === "error") setFailure(e.message);
        else if (e.type === "findings") {
          if (e.count === 0) setNotices((n) => [...n, "The review found nothing to point out"]);
        } else if (e.type !== "proposals") return;
        else if (e.proposals.length === 0) setNotices((n) => [...n, "No changes were suggested"]);
        else {
          setEditing(undefined);
          setResult({ task: task === "compose" ? "compose" : "polish", version: data.version, items: e.proposals.map((p) => ({ ...p, state: "open" })) });
        }
      });
    } catch (e) {
      if (!stop.signal.aborted) setFailure((e as Error).message);
    }
    if (stopRef.current === stop) setRunning(undefined);
    await refresh();
  };

  /** 失敗したら知らせて false */
  const attempt = async (action: () => Promise<unknown>): Promise<boolean> => {
    setFailure("");
    let ok = true;
    try {
      await action();
    } catch (e) {
      setFailure((e as Error).message);
      ok = false;
    }
    await refresh();
    return ok;
  };

  const startEdit = () => {
    if (!data || !range) return;
    const original = data.source.split("\n").slice(range.start - 1, range.end).join("\n").replace(/\n+$/, "");
    setEditing({ ...range, version: data.version, original, text: original });
  };
  const saveEdit = async () => {
    if (!editing) return;
    const body = { path, version: editing.version, line: editing.start, original: editing.original, replacement: editing.text.replace(/\n+$/, ""), tool: "edit" };
    if (editing.text === editing.original || (await attempt(() => post<ApplyResponse>(book.id, "apply", body)))) setEditing(undefined);
  };

  const i = book.entries.findIndex((e) => e.path === path);
  const prev = i > 0 ? book.entries[i - 1] : undefined;
  const next = i >= 0 ? book.entries[i + 1] : undefined;
  const variants = PROMPTS.filter((p) => p.task === task);
  const open = data?.findings.filter((f) => f.status === "open") ?? [];
  const closed = data?.findings.filter((f) => f.status !== "open") ?? [];
  const setFinding = (f: Finding, status: FindingStatus) => void attempt(() => post(book.id, "finding", { id: f.id, status }));

  return (
    <div className="section">
      <div ref={box} className="work">
        <div className="file muted">
          <span>
            {path}
            {entry && ` · ${plural(entry.chars, "character")}`}
            {entry?.changed && <span className="changed"> uncommitted</span>}
          </span>
          {entry && (
            <label>
              Status{" "}
              <select value={entry.status} onChange={(e) => void attempt(() => post(book.id, "status", { path, status: e.target.value }))}>
                <option value="">–</option>
                {STATUSES.map((s: Status) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
              </select>
            </label>
          )}
        </div>
        {(error ?? failure) && <p className="error" role="alert">{error ?? failure}</p>}
        {notices.map((n, j) => <p key={j} className="muted">{n}</p>)}
        {running && (
          <div className="running" role="status">
            <p>{TASKS[running.task]} is running… {plural([...running.text].length, "character")} received</p>
            {running.task !== "review" && running.text && <pre>{running.text}</pre>}
          </div>
        )}
        {raw && (
          <div className="running">
            <p>The answer was not in the expected form, so it is shown as is. <button type="button" onClick={() => setRaw("")}>Close</button></p>
            <pre>{raw}</pre>
          </div>
        )}

        {editing ? (
          <div className="edit">
            <textarea aria-label="Text" value={editing.text} rows={Math.min(40, editing.text.split("\n").length + 6)} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
            <div className="actions">
              <button type="button" className="primary" onClick={() => void saveEdit()}>Save</button>
              <button type="button" onClick={() => setEditing(undefined)}>Cancel</button>
            </div>
          </div>
        ) : result ? (
          result.task === "compose" ? (
            <ComposeView bookId={book.id} path={path} result={result} setResult={setResult} attempt={attempt} />
          ) : (
            <PolishView bookId={book.id} path={path} result={result} setResult={setResult} attempt={attempt} />
          )
        ) : data ? (
          <div onMouseUp={pickSelection}><Manuscript html={data.html} /></div>
        ) : (
          !error && <p>Loading…</p>
        )}
        <div className="pager">
          {prev ? <a href={href(book.id, prev.path)}>← {prev.title}</a> : <span />}
          {next && <a href={href(book.id, next.path)}>{next.title} →</a>}
        </div>
      </div>

      <aside>
        <div className="tabs">
          {(Object.keys(TASKS) as Task[]).map((t) => (
            <button key={t} type="button" aria-pressed={task === t} onClick={() => setTask(t)}>{TASKS[t]}</button>
          ))}
        </div>
        <label className="field">
          Target
          <select value={targetValue} onChange={(e) => setTarget(e.target.value)}>
            <option value="file">Whole file</option>
            {selected && <option value="selection">Selected text (lines {selected.start}–{selected.end})</option>}
            {data?.headings.slice(1).map((h) => (
              <option key={h.start} value={String(h.start)}>{"\u3000".repeat(h.depth - 1)}{h.title || "(no title)"}</option>
            ))}
          </select>
        </label>
        {variants.length > 1 && (
          <label className="field">
            {task === "review" ? "Point of view" : "How much to change"}
            <select value={prompts[task]} onChange={(e) => setPrompts({ ...prompts, [task]: e.target.value })}>
              {variants.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
        )}
        <label className="field">
          Instructions for this time (optional)
          <textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </label>
        <div className="actions">
          {running ? (
            <button type="button" onClick={() => running.stop.abort()}>Stop</button>
          ) : (
            <button type="button" className="primary" disabled={!llm || !range || !!result || !!editing} onClick={() => void run()}>Run {TASKS[task]}</button>
          )}
          <button type="button" disabled={!range || !!running || !!result || !!editing} onClick={startEdit}>Edit text</button>
        </div>
        <p className="muted hint">
          {!llm
            ? 'To use these tools, add "llm" to config.json.'
            : result
              ? "Close the suggestions to run again."
              : "Select text in the manuscript to work on that part only."}
        </p>

        <h2>Review findings ({open.length})</h2>
        {data && data.findings.length === 0 && <p className="muted">No findings yet.</p>}
        <ul className="findings">
          {open.map((f) => (
            <li key={f.id}>
              <FindingBody finding={f} bookId={book.id} path={path} />
              <div className="actions">
                <button type="button" onClick={() => setFinding(f, "done")}>Done</button>
                <button type="button" onClick={() => setFinding(f, "dismissed")}>Dismiss</button>
              </div>
            </li>
          ))}
        </ul>
        {closed.length > 0 && (
          <details>
            <summary>Done and dismissed ({closed.length})</summary>
            <ul className="findings">
              {closed.map((f) => (
                <li key={f.id}>
                  <span className="badge">{f.status}</span> <FindingBody finding={f} bookId={book.id} path={path} />
                  <div className="actions"><button type="button" onClick={() => setFinding(f, "open")}>Reopen</button></div>
                </li>
              ))}
            </ul>
          </details>
        )}

        <h2>Problems</h2>
        <ProblemList bookId={book.id} problems={book.problems.filter((p) => p.path === path)} />
        <h2>To-do ★</h2>
        <TodoList bookId={book.id} todos={book.todoList.filter((t) => t.path === path)} />

        {data && data.history.length > 0 && (
          <details>
            <summary>Recent changes made here ({data.history.length})</summary>
            <ul className="findings">
              {data.history.map((h) => (
                <li key={h.id}>
                  <span className="badge">{h.tool}</span> <span className="muted">{date(h.created)}</span>
                  <div className="excerpt">{h.excerpt}</div>
                  <div className="actions"><button type="button" disabled={!!result || !!editing} onClick={() => void attempt(() => post(book.id, "undo", { id: h.id }))}>Undo</button></div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </aside>
    </div>
  );
}

function FindingBody({ finding: f, bookId, path }: { finding: Finding; bookId: string; path: string }) {
  return (
    <>
      <span className="badge">{KINDS[f.kind]}</span>
      <blockquote>{f.line ? <a href={href(bookId, path, f.line)}>{f.quote}</a> : f.quote}</blockquote>
      {f.line === null && <p className="changed">This text is no longer in the manuscript.</p>}
      <p>{f.reason}</p>
      {f.suggestion && <p className="suggestion">{f.suggestion}</p>}
    </>
  );
}
