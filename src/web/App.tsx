import { useEffect, useState } from "react";
import { IDEAS } from "../shared/notes.ts";
import type { Book, BooksResponse, Stages } from "../shared/types.ts";
import { date, num, plural, ProblemList, StatusLabel, TodoList } from "./common.tsx";
import { href, useApi, useRoute } from "./hooks.ts";
import { CheckPage } from "./CheckPage.tsx";
import { ConceptPage } from "./ConceptPage.tsx";
import { ExportPage } from "./ExportPage.tsx";
import { IdeasPage } from "./IdeasPage.tsx";
import { OutlinePage } from "./OutlinePage.tsx";
import { SectionView } from "./SectionView.tsx";
import { TopicsPage } from "./TopicsPage.tsx";

export function App() {
  const route = useRoute();
  const books = useApi<BooksResponse>("/api/books", 0);
  const interval = books.data?.syncIntervalSec ?? 0;
  if (books.error) return <Message text={books.error} />;
  if (!books.data) return <Message text="Loading…" />;
  if (!route.bookId) return <BooksPage interval={interval} />;
  return <BookPage key={route.bookId} id={route.bookId} path={route.path} line={route.line} interval={interval} llm={books.data.llm} />;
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

function BookPage({ id, path, line, interval, llm }: { id: string; path: string | undefined; line: number | undefined; interval: number; llm: boolean }) {
  const { data: book, error, reload } = useApi<Book>(`/api/books/${encodeURIComponent(id)}`, interval);
  const { data: stages, reload: reloadStages } = useApi<Stages>(`/api/books/${encodeURIComponent(id)}/stages`, interval);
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
        <a href={href(id, `notes/${IDEAS}`)} aria-current={path?.startsWith("notes/") ? "page" : undefined}>1. Ideas</a>
        <a href={href(id, "topics")} aria-current={path === "topics" ? "page" : undefined}>
          2. Topics {stages && stages.topics.fresh.length + stages.topics.gone.length > 0 && <span className="badge" title="Ideas to sort or check">{stages.topics.fresh.length + stages.topics.gone.length}</span>}
        </a>
        <a href={href(id, "concept")} aria-current={path === "concept" ? "page" : undefined}>
          3. Concept {stages && stages.concept.changes.length > 0 && <span className="badge warning">check</span>}
        </a>
        <a href={href(id, "outline")} aria-current={path === "outline" ? "page" : undefined}>
          4. Outline {stages && stages.outline.changes.length > 0 && <span className="badge warning">check</span>}
        </a>
        <a href={href(id, "check")} aria-current={path === "check" ? "page" : undefined}>Whole-book check</a>
        <a href={href(id, "export")} aria-current={path === "export" ? "page" : undefined}>Export</a>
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
        {path === "outline" ? (
          <OutlinePage book={book} interval={interval} llm={llm} stages={stages} onChange={reload} onStages={reloadStages} />
        ) : path === "topics" ? (
          <TopicsPage bookId={id} interval={interval} llm={llm} stages={stages} onChange={reloadStages} />
        ) : path === "concept" ? (
          <ConceptPage bookId={id} interval={interval} llm={llm} stages={stages} onChange={reloadStages} />
        ) : path === "check" ? (
          <CheckPage bookId={id} interval={interval} llm={llm} />
        ) : path === "export" ? (
          <ExportPage book={book} interval={interval} />
        ) : path?.startsWith("notes/") ? (
          <IdeasPage key={path} bookId={id} name={path.slice("notes/".length)} interval={interval} llm={llm} stages={stages} onChange={reloadStages} />
        ) : path ? (
          <SectionView key={path} book={book} path={path} entry={entry} line={line} interval={interval} llm={llm} onChange={reload} />
        ) : (
          <Overview book={book} />
        )}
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
          <tr><th>File</th><th>Title</th><th>Status</th><th className="n">Characters</th><th className="n">Warnings</th><th className="n">★</th><th>Updated</th></tr>
        </thead>
        <tbody>
          {book.entries.map((e) => (
            <tr key={e.path}>
              <td><code title={e.path}>{e.code}</code></td>
              <td className={`level${e.level}`}>
                <a href={href(book.id, e.path)}>{e.title}</a>
                {e.changed && <span className="changed"> uncommitted</span>}
              </td>
              <td><StatusLabel status={e.status} /></td>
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
