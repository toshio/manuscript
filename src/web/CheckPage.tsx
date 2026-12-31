// 本全体の確認: 重複・矛盾・用語の揺れ（LLM）と、表記の揺れ（LLM を使わない）。

import { useState } from "react";
import { ISSUE_KINDS, type BookCheck, type FindingStatus, type Issue, type SummaryInfo, type WordForm } from "../shared/types.ts";
import { LlmStatus, plural } from "./common.tsx";
import { href, post, useApi, useLlm } from "./hooks.ts";

const STATES: Record<SummaryInfo["state"], string> = { fresh: "Up to date", stale: "Changed since", none: "Not yet", short: "Too short to summarize" };

export function CheckPage({ bookId, interval, llm }: { bookId: string; interval: number; llm: boolean }) {
  const { data, error, reload } = useApi<BookCheck>(`/api/books/${encodeURIComponent(bookId)}/check`, interval);
  const task = useLlm(bookId);
  const [failure, setFailure] = useState("");
  const [result, setResult] = useState("");
  if (!data) return <p>{error ?? "Loading…"}</p>;

  const waiting = data.summaries.filter((s) => s.state === "none" || s.state === "stale").length;
  const titles = new Map(data.summaries.map((s) => [s.path, s.title]));
  const open = data.issues.filter((x) => x.status === "open");
  const closed = data.issues.filter((x) => x.status !== "open");
  const run = async () => {
    setResult("");
    const count = await task.start("check", {}, "Starting");
    if (count !== undefined) setResult(count === "0" ? "Finished. Nothing was found." : `Finished. ${plural(Number(count), "issue")} found.`);
    await reload();
  };
  const setStatus = async (id: number, status: FindingStatus) => {
    setFailure("");
    try {
      await post(bookId, "issue", { id, status });
    } catch (e) {
      setFailure((e as Error).message);
    }
    await reload();
  };

  return (
    <>
      <h1>Whole-book check</h1>
      <p className="muted">
        Looks for repeated explanations, contradictions and mixed terms across sections. {waiting > 0 ? `${plural(waiting, "section")} will be summarized first.` : "All summaries are up to date."}
      </p>
      {!llm && <p className="muted">To use the LLM, add "llm" to config.json.</p>}
      {(error ?? failure) && <p className="error" role="alert">{error ?? failure}</p>}
      <div className="actions">
        <button type="button" className="primary" disabled={!llm || !!task.running} onClick={() => void run()}>Check the whole book</button>
      </div>
      <p className="muted hint">This can take a long time. If you stop or leave this page, finished summaries are kept.</p>
      <LlmStatus task={task} />
      {result && <p role="status">{result}</p>}

      <h2>Issues ({open.length})</h2>
      {open.length === 0 && <p className="muted">No open issues.</p>}
      <ul className="findings">
        {open.map((x) => (
          <li key={x.id}>
            <IssueBody issue={x} bookId={bookId} titles={titles} />
            <div className="actions">
              <button type="button" onClick={() => void setStatus(x.id, "done")}>Done</button>
              <button type="button" onClick={() => void setStatus(x.id, "dismissed")}>Dismiss</button>
            </div>
          </li>
        ))}
      </ul>
      {closed.length > 0 && (
        <details>
          <summary>Done and dismissed ({closed.length})</summary>
          <ul className="findings">
            {closed.map((x) => (
              <li key={x.id}>
                <span className="badge">{x.status}</span> <IssueBody issue={x} bookId={bookId} titles={titles} />
                <div className="actions"><button type="button" onClick={() => void setStatus(x.id, "open")}>Reopen</button></div>
              </li>
            ))}
          </ul>
        </details>
      )}

      <h2>Spelling variants ({data.variants.length})</h2>
      <p className="muted hint">Words that differ only in a long vowel, capital letters or character width. Found without the LLM.</p>
      <ul className="findings">
        {data.variants.map((forms) => (
          <li key={forms.map((f) => f.text).join("/")}><Forms forms={forms} bookId={bookId} titles={titles} /></li>
        ))}
      </ul>

      <h2>Summaries</h2>
      <ul className="findings">
        {data.summaries.map((s) => (
          <li key={s.path}>
            <details>
              <summary>{s.title} <span className={s.state === "stale" ? "changed" : "muted"}>{STATES[s.state]}</span></summary>
              {s.summary ? (
                <>
                  <p>{s.summary.summary}</p>
                  <ul>{s.summary.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
                </>
              ) : (
                <p className="muted">No summary.</p>
              )}
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}

type Titles = ReadonlyMap<string, string>;

function IssueBody({ issue: x, bookId, titles }: { issue: Issue; bookId: string; titles: Titles }) {
  return (
    <>
      <span className="badge">{ISSUE_KINDS[x.kind]}</span>{" "}
      {!x.verified && <span className="badge warning">Not confirmed in the text</span>}
      <p>{x.reason}</p>
      {x.sides.map((s) => (
        <div key={s.path}>
          <a href={href(bookId, s.path, s.line ?? undefined)}>{titles.get(s.path) ?? s.path}</a>
          {s.quote && <blockquote>{s.quote}</blockquote>}
          {s.quote && s.line === null && <p className="changed">This text is no longer in the manuscript.</p>}
        </div>
      ))}
      {x.terms.length > 0 && <Forms forms={x.terms} bookId={bookId} titles={titles} />}
      {x.suggestion && <p className="suggestion">{x.suggestion}</p>}
    </>
  );
}

function Forms({ forms, bookId, titles }: { forms: WordForm[]; bookId: string; titles: Titles }) {
  return (
    <>
      {forms.map((f) => (
        <details key={f.text} className="form">
          <summary><strong>{f.text}</strong> <span className="muted">{f.places.length}</span></summary>
          <ul>
            {f.places.map((p, i) => <li key={i}><a href={href(bookId, p.path, p.line)}>{titles.get(p.path) ?? p.path}, line {p.line}</a></li>)}
          </ul>
        </details>
      ))}
    </>
  );
}
