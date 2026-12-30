import { memo, useEffect, useRef, useState } from "react";
import type { Book, BooksResponse, Entry, Problem, Section, Todo } from "../shared/types.ts";
import { href, useApi, useRoute } from "./hooks.ts";

const num = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string) => `${num(n)} ${one}${n === 1 ? "" : "s"}`;
const date = (ms: number) => (ms ? new Date(ms).toLocaleString("sv-SE").slice(0, 16) : "–");

export function App() {
  const route = useRoute();
  const books = useApi<BooksResponse>("/api/books", 0);
  const interval = books.data?.syncIntervalSec ?? 0;
  if (books.error) return <Message text={books.error} />;
  if (!books.data) return <Message text="Loading…" />;
  if (!route.bookId) return <BooksPage interval={interval} />;
  return <BookPage key={route.bookId} id={route.bookId} path={route.path} line={route.line} interval={interval} />;
}

function Message({ text }: { text: string }) {
  return <p className="message">{text}</p>;
}

function BooksPage({ interval }: { interval: number }) {
  const { data, error } = useApi<BooksResponse>("/api/books", interval);
  useEffect(() => {
    document.title = "Manuscript";
  }, []);
  return (
    <main className="books">
      <h1>Books</h1>
      {error && <p className="error">{error}</p>}
      {data?.books.length === 0 && <p>No books yet. Add one to "books" in config.json and restart the server.</p>}
      <ul>
        {data?.books.map((b) => (
          <li key={b.id}>
            <a href={href(b.id)}>
              <strong>{b.title}</strong>
              {b.author && <span className="muted"> {b.author}</span>}
            </a>
            {b.error ? (
              <p className="error">{b.error}</p>
            ) : (
              <p className="muted">
                {plural(b.chars, "character")} · {plural(b.files, "file")} · {plural(b.warnings, "warning")} · {plural(b.todos, "to-do")} · Updated {date(b.mtimeMs)}
              </p>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}

function BookPage({ id, path, line, interval }: { id: string; path: string | undefined; line: number | undefined; interval: number }) {
  const { data: book, error } = useApi<Book>(`/api/books/${encodeURIComponent(id)}`, interval);
  const entry = book?.entries.find((e) => e.path === path);
  const title = book ? (entry ? `${entry.title} – ${book.title}` : book.title) : "Manuscript";
  useEffect(() => {
    document.title = title;
  }, [title]);
  if (!book) return <Message text={error ?? "Loading…"} />;
  return (
    <div className="layout">
      <nav aria-label="Contents">
        <a href="#/" className="muted">← Books</a>
        <a href={href(id)} className="book-title" aria-current={path ? undefined : "page"}>{book.title}</a>
        <ul className="toc">
          {book.entries.map((e) => (
            <li key={e.path} className={`level${e.level}`}>
              <a href={href(id, e.path)} aria-current={e.path === path ? "page" : undefined}>
                <span className="toc-title">{e.title}</span>
                {e.warnings > 0 && <span className="badge warning" title={plural(e.warnings, "warning")}>{e.warnings}</span>}
                {e.todos > 0 && <span className="badge" title={plural(e.todos, "to-do")}>★{e.todos}</span>}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <main>
        {(error ?? book.error) && <p className="error">{error ?? book.error}</p>}
        {path ? <SectionView key={path} book={book} path={path} entry={entry} line={line} interval={interval} /> : <Overview book={book} />}
      </main>
    </div>
  );
}

function Overview({ book }: { book: Book }) {
  const [tab, setTab] = useState<"contents" | "problems" | "todos">("contents");
  const tabs = [
    ["contents", "Contents"],
    ["problems", `Problems (${book.problems.length})`],
    ["todos", `To-do ★ (${book.todos})`],
  ] as const;
  return (
    <>
      <h1>{book.title}</h1>
      <p className="muted">
        {plural(book.chars, "character")} · {plural(book.files, "file")}
        {book.git && ` · Git: ${book.git.branch}, ${book.git.changes ? plural(book.git.changes, "uncommitted file") : "no uncommitted changes"}`}
      </p>
      <div className="tabs">
        {tabs.map(([key, label]) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {tab === "contents" && <ContentsTable book={book} />}
      {tab === "problems" && <ProblemList bookId={book.id} problems={book.problems} showPath />}
      {tab === "todos" && <TodoList bookId={book.id} todos={book.todoList} showPath />}
    </>
  );
}

function ContentsTable({ book }: { book: Book }) {
  if (book.entries.length === 0) return <p>No manuscript files. Create a directory like 010000_Name with 010000_Name.md in it.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr><th>File</th><th>Title</th><th className="n">Characters</th><th className="n">Warnings</th><th className="n">★</th><th>Updated</th></tr>
        </thead>
        <tbody>
          {book.entries.map((e) => (
            <tr key={e.path}>
              <td><code title={e.path}>{e.code}</code></td>
              <td className={`level${e.level}`}>
                <a href={href(book.id, e.path)}>{e.title}</a>
                {e.changed && <span className="changed"> uncommitted</span>}
              </td>
              <td className="n">{num(e.chars)}</td>
              <td className="n">{e.warnings || ""}</td>
              <td className="n">{e.todos || ""}</td>
              <td className="muted">{date(e.mtimeMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 本文を開けるのは目次にあるファイルだけ。ディレクトリなどへの指摘は文字で出す */
function Place({ bookId, path, line, showPath }: { bookId: string; path?: string | undefined; line?: number | undefined; showPath: boolean }) {
  if (!path) return null;
  const label = showPath ? `${path}${line ? `:${line}` : ""}` : `Line ${line ?? 1}`;
  return line ? <a className="place" href={href(bookId, path, line)}>{label}</a> : <span className="place">{label}</span>;
}

function ProblemList({ bookId, problems, showPath = false }: { bookId: string; problems: Problem[]; showPath?: boolean }) {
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

function TodoList({ bookId, todos, showPath = false }: { bookId: string; todos: Todo[]; showPath?: boolean }) {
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

const Manuscript = memo(function Manuscript({ html }: { html: string }) {
  return <article className="manuscript" dangerouslySetInnerHTML={{ __html: html }} />;
});

function SectionView({ book, path, entry, line, interval }: { book: Book; path: string; entry: Entry | undefined; line: number | undefined; interval: number }) {
  const { data, error } = useApi<Section>(`/api/books/${encodeURIComponent(book.id)}/section?path=${encodeURIComponent(path)}`, interval);
  const box = useRef<HTMLDivElement>(null);
  const loaded = data !== undefined;

  // 指摘の行を含むブロックへ移る（自動の読み直しでは動かさない）
  useEffect(() => {
    if (!loaded) return;
    if (!line) {
      scrollTo(0, 0);
      return;
    }
    const blocks = [...(box.current?.querySelectorAll<HTMLElement>("[data-line]") ?? [])];
    const target = blocks.findLast((b) => Number(b.dataset.line) <= line);
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    target.classList.add("target");
    return () => target.classList.remove("target");
  }, [line, loaded]);

  const i = book.entries.findIndex((e) => e.path === path);
  const prev = i > 0 ? book.entries[i - 1] : undefined;
  const next = i >= 0 ? book.entries[i + 1] : undefined;
  const problems = book.problems.filter((p) => p.path === path);
  const todos = book.todoList.filter((t) => t.path === path);
  return (
    <div className="section">
      <div ref={box}>
        <p className="muted file">
          {path}
          {entry && ` · ${plural(entry.chars, "character")}`}
          {entry?.changed && <span className="changed"> uncommitted</span>}
        </p>
        {error && <p className="error">{error}</p>}
        {data ? <Manuscript html={data.html} /> : !error && <p>Loading…</p>}
        <div className="pager">
          {prev ? <a href={href(book.id, prev.path)}>← {prev.title}</a> : <span />}
          {next && <a href={href(book.id, next.path)}>{next.title} →</a>}
        </div>
      </div>
      <aside>
        <h2>Problems</h2>
        <ProblemList bookId={book.id} problems={problems} />
        <h2>To-do ★</h2>
        <TodoList bookId={book.id} todos={todos} />
      </aside>
    </div>
  );
}
