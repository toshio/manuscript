// 工程 2 整理: 素材を話題ごとに分ける。LLM は分け方だけを決め、文は素材のまま写す。

import { useState } from "react";
import { TOPICS } from "../shared/notes.ts";
import type { Stages, TopicGroup } from "../shared/types.ts";
import { LlmStatus, NoteBar, plural } from "./common.tsx";
import { href, post, useLlm, useNote } from "./hooks.ts";

interface Row {
  key: string;
  text: string;
  same?: string;
  topic: string;
  use: boolean;
}

export function TopicsPage({ bookId, interval, llm, stages, onChange }: { bookId: string; interval: number; llm: boolean; stages: Stages | undefined; onChange: () => Promise<void> }) {
  const editor = useNote(bookId, TOPICS, interval, onChange);
  const task = useLlm(bookId);
  const [rows, setRows] = useState<Row[]>([]);
  const [names, setNames] = useState<string[]>([]);
  const [newTopic, setNewTopic] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  if (!stages) return <p>Loading…</p>;
  const { fresh, gone, left } = stages.topics;

  const attempt = async (action: () => Promise<void>) => {
    setFailure("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setFailure((e as Error).message);
    }
    await Promise.all([editor.reload(), onChange()]);
    setBusy(false);
  };
  const sort = async () => {
    if (!(await editor.save())) return;
    setRows([]);
    setFailure("");
    await task.start("sort", {}, "Sorting", (e) => {
      if (e.type !== "topics") return;
      const show = (groups: TopicGroup[]) => groups.flatMap((g) => g.items.map((x) => ({ ...x, topic: g.topic, use: x.same === undefined })));
      setRows(show(e.groups));
      setNames([...new Set([...stages.topics.names, ...e.groups.map((g) => g.topic)])]);
    });
  };
  const place = () =>
    attempt(async () => {
      if (editor.dirty) throw new Error("Save or discard your changes to the topics first");
      const adds = names.map((topic) => ({ topic, keys: rows.filter((r) => r.use && r.topic === topic).map((r) => r.key) })).filter((a) => a.keys.length);
      await post(bookId, "place", { version: editor.note?.version ?? "", adds, leave: rows.filter((r) => !r.use).map((r) => r.key) });
      setRows([]);
    });
  const update = (key: string, action: "remove" | "keep" | "restore") =>
    attempt(async () => {
      if (action === "remove" && editor.dirty) throw new Error("Save or discard your changes to the topics first");
      await post(bookId, "idea", { key, action });
    });
  const change = (key: string, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const unused = rows.filter((r) => !r.use).length;

  return (
    <>
      <h1>2. Topics</h1>
      <p className="muted">
        Sort your ideas into topics. Your words are copied as they are, and the ideas stay in the notes of step 1. {fresh.length === 0 && stages.topics.names.length > 0 && <a href={href(bookId, "concept")}>Next: decide the concept →</a>}
      </p>
      <div className="split">
        <section>
          <NoteBar editor={editor} file={`notes/${TOPICS}`} />
          <textarea className="writing" aria-label="Topics" rows={26} disabled={!editor.note || busy} placeholder={"# Topic\n\n- An idea"} value={editor.text} onChange={(e) => editor.setText(e.target.value)} />
          <p className="muted hint"># is a topic. You can rename topics and move ideas by hand.</p>
        </section>
        <section>
          <h2>New ideas ({fresh.length})</h2>
          {!llm && <p className="muted">To use the LLM, add "llm" to config.json.</p>}
          {fresh.length === 0 && <p className="muted">{stages.ideas === 0 ? "Write some ideas in step 1 first." : "All ideas are sorted."}</p>}
          {fresh.length > 0 && rows.length === 0 && (
            <>
              <div className="actions">
                <button type="button" className="primary" disabled={!llm || busy || !!task.running} onClick={() => void sort()}>Sort the new ideas</button>
              </div>
              <details>
                <summary>Show the new ideas</summary>
                <ul className="excerpt">{fresh.map((x) => <li key={x.key}>{x.text}</li>)}</ul>
              </details>
            </>
          )}
          <LlmStatus task={task} />
          {failure && <p className="error" role="alert">{failure}</p>}
          {rows.length > 0 && (
            <div className="plan">
              <p>Check the topics. Ideas you untick are left out. You can bring them back later.</p>
              {names.filter((n) => rows.some((r) => r.topic === n)).map((name) => (
                <fieldset key={name} className="group">
                  <legend>{name}{!stages.topics.names.includes(name) && <span className="badge">new</span>}</legend>
                  {rows.filter((r) => r.topic === name).map((r) => (
                    <div key={r.key} className="idea">
                      <label>
                        <input type="checkbox" checked={r.use} onChange={(e) => change(r.key, { use: e.target.checked })} />
                        <span className="excerpt">{r.text}</span>
                      </label>
                      {r.same !== undefined && <p className="changed">Looks the same as: {r.same}</p>}
                      <select aria-label="Topic" value={r.topic} onChange={(e) => change(r.key, { topic: e.target.value })}>
                        {names.map((n) => <option key={n}>{n}</option>)}
                      </select>
                    </div>
                  ))}
                </fieldset>
              ))}
              <form
                className="actions"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = newTopic.replace(/[\s#]+/g, " ").trim();
                  if (n && !names.includes(n)) setNames([...names, n]);
                  setNewTopic("");
                }}
              >
                <input aria-label="New topic name" placeholder="New topic name" value={newTopic} onChange={(e) => setNewTopic(e.target.value)} />
                <button disabled={!newTopic.trim()}>Add to the choices</button>
              </form>
              <div className="actions">
                <button type="button" className="primary" disabled={busy} onClick={() => void place()}>Add {rows.length - unused} to the topics{unused > 0 ? `, leave out ${unused}` : ""}</button>
                <button type="button" disabled={busy} onClick={() => setRows([])}>Cancel</button>
              </div>
            </div>
          )}

          {gone.length > 0 && (
            <>
              <h2>Changed or removed in the ideas ({gone.length})</h2>
              <p className="muted hint">These were sorted before, but the notes no longer have them. A changed idea also appears as a new idea.</p>
              <ul className="findings">
                {gone.map((x) => (
                  <li key={x.key}>
                    <div className="excerpt">{x.text}</div>
                    {!x.found && <p className="muted">You have changed this in the topics. Edit it by hand if needed.</p>}
                    <div className="actions">
                      {x.found && <button type="button" disabled={busy} onClick={() => void update(x.key, "remove")}>Remove from the topics</button>}
                      <button type="button" disabled={busy} onClick={() => void update(x.key, "keep")}>{x.found ? "Keep in the topics" : "OK"}</button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {left.length > 0 && (
            <details>
              <summary>Left out ({left.length})</summary>
              <ul className="findings">
                {left.map((x) => (
                  <li key={x.key}>
                    <div className="excerpt">{x.text}</div>
                    <div className="actions"><button type="button" disabled={busy} onClick={() => void update(x.key, "restore")}>Bring back</button></div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </div>
    </>
  );
}
