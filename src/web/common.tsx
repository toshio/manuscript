import type { Problem, Status, Todo } from "../shared/types.ts";
import { href, type Llm, type NoteEditor } from "./hooks.ts";

export const num = (n: number) => n.toLocaleString("en-US");
export const plural = (n: number, one: string) => `${num(n)} ${one}${n === 1 ? "" : "s"}`;
export const date = (ms: number) => (ms ? new Date(ms).toLocaleString("sv-SE").slice(0, 16) : "–");

export const STATUS_LABELS: Record<Status, string> = { idea: "Idea", draft: "Draft", review: "In review", done: "Done" };

export function StatusLabel({ status }: { status: Status | "" }) {
  return status ? <span className={`status ${status}`}>{STATUS_LABELS[status]}</span> : null;
}

/** 本文を開けるのは目次にあるファイルだけ。ディレクトリなどへの指摘は文字で出す */
function Place({ bookId, path, line, showPath }: { bookId: string; path?: string | undefined; line?: number | undefined; showPath: boolean }) {
  if (!path) return null;
  const label = showPath ? `${path}${line ? `:${line}` : ""}` : `Line ${line ?? 1}`;
  return line ? <a className="place" href={href(bookId, path, line)}>{label}</a> : <span className="place">{label}</span>;
}

export function ProblemList({ bookId, problems, showPath = false }: { bookId: string; problems: Problem[]; showPath?: boolean }) {
  if (problems.length === 0) return <p className="muted">No problems found.</p>;
  return (
    <ul className="findings">
      {problems.map((p, i) => (
        <li key={i}>
          <span className={`badge ${p.severity}`}>{p.severity}</span> {p.message}
          <Place bookId={bookId} path={p.path} line={p.line} showPath={showPath} />
        </li>
      ))}
    </ul>
  );
}

export function TodoList({ bookId, todos, showPath = false }: { bookId: string; todos: Todo[]; showPath?: boolean }) {
  if (todos.length === 0) return <p className="muted">No ★ marks.</p>;
  return (
    <ul className="findings">
      {todos.map((t, i) => (
        <li key={i}>
          {t.text}
          <Place bookId={bookId} path={t.path} line={t.line} showPath={showPath} />
        </li>
      ))}
    </ul>
  );
}

/** メモの保存の状態と操作 */
export function NoteBar({ editor, file }: { editor: NoteEditor; file: string }) {
  return (
    <>
      <div className="actions">
        <code className="muted">{file}</code>
        <button type="button" className="primary" disabled={!editor.dirty} onClick={() => void editor.save()}>Save</button>
        {editor.dirty && <button type="button" onClick={() => confirm("Discard your unsaved changes?") && editor.discard()}>Discard changes</button>}
        <span className="muted">{editor.dirty ? "Not saved" : editor.note?.version === "" ? "New" : ""}</span>
      </div>
      {editor.changedOutside && <p className="changed">The file was changed outside this page. Copy what you need, then discard your changes to load the file.</p>}
      {editor.error && <p className="error" role="alert">{editor.error}</p>}
    </>
  );
}

/** LLM の処理の様子（文字を返すもの） */
export function LlmStatus({ task }: { task: Llm }) {
  return (
    <>
      {task.notices.map((n, i) => <p key={i} className="muted">{n}</p>)}
      {task.error && <p className="error" role="alert">{task.error}</p>}
      {task.running && (
        <div className="running" role="status">
          <p>{task.running.label}… <button type="button" onClick={task.stop}>Stop</button></p>
          {task.running.text && <pre>{task.running.text}</pre>}
        </div>
      )}
    </>
  );
}
