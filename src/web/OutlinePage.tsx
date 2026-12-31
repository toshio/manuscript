// 章構成: 案（notes/outline.md）を直し、変更の一覧を確かめてから、ファイルの作成と番号の付け替えをする。

import { useState } from "react";
import type { Book, NoteInfo, OutlinePlan } from "../shared/types.ts";
import { LlmStatus, NoteBar, plural } from "./common.tsx";
import { getJson, post, useApi, useLlm, useNote } from "./hooks.ts";

export function OutlinePage({ book, interval, llm, onChange }: { book: Book; interval: number; llm: boolean; onChange: () => Promise<void> }) {
  const { data: notes } = useApi<NoteInfo[]>(`/api/books/${encodeURIComponent(book.id)}/notes`, interval);
  const editor = useNote(book.id, "outline.md", interval);
  const task = useLlm(book.id);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [instructions, setInstructions] = useState("");
  const [plan, setPlan] = useState<(OutlinePlan & { noteVersion: string }) | undefined>();
  const [failure, setFailure] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  const sources = notes?.filter((n) => n.name !== "outline.md") ?? [];
  // 案を直したら、前に確かめた一覧は使わない
  const current = plan && !editor.dirty && plan.noteVersion === editor.note?.version ? plan : undefined;
  const changes = current ? current.creates.length + current.renames.length : 0;

  const attempt = async (action: () => Promise<void>) => {
    setFailure("");
    setDone("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setFailure((e as Error).message);
    }
    setBusy(false);
  };
  const replaceText = (text: string) => {
    if (editor.text.trim() && editor.text !== text && !confirm("Replace the text in the editor? The file is not changed until you save.")) return;
    editor.setText(text);
  };
  const load = () => attempt(async () => replaceText((await getJson<{ text: string }>(book.id, "outline")).text));
  const suggest = async () => {
    const names = sources.map((n) => n.name).filter((n) => !skipped.has(n));
    const text = await task.start("suggest", { notes: names, instructions }, "Making an outline");
    if (text !== undefined) setSuggestion(text);
  };
  const [suggestion, setSuggestion] = useState("");
  const check = () =>
    attempt(async () => {
      if (!(await editor.save())) return;
      const [p, note] = [await getJson<OutlinePlan>(book.id, "outline-plan"), await getJson<{ version: string }>(book.id, "note?name=outline.md")];
      setPlan({ ...p, noteVersion: note.version });
    });
  const apply = () =>
    attempt(async () => {
      try {
        await post(book.id, "outline-apply", { token: current!.token });
        setDone(`Done: ${plural(current!.creates.length, "file")} created, ${plural(current!.renames.length, "file")} renamed.`);
      } finally {
        setPlan(undefined);
        await Promise.all([editor.reload(), onChange()]);
      }
    });

  return (
    <>
      <h1>Outline</h1>
      <div className="split">
        <section>
          <NoteBar editor={editor} file="notes/outline.md" />
          <textarea className="writing" aria-label="Outline" rows={26} disabled={!editor.note || busy} placeholder={"# Chapter title {Name}\n\n- What to write\n\n## Section title {Name}\n\n- What to write"} value={editor.text} onChange={(e) => editor.setText(e.target.value)} />
          <p className="muted hint">
            # is a chapter, ## a section, ### a sub-section. The name in {"{ }"} is used for the file name. A name with a number, like {"{030100_Paper}"}, is a file that exists: move its heading to change the order.
          </p>
          <div className="actions">
            <button type="button" className="primary" disabled={busy || !editor.text.trim()} onClick={() => void check()}>Check the changes</button>
            <button type="button" disabled={busy || book.entries.length === 0} onClick={() => void load()}>Load from the current files</button>
          </div>
          {(failure || done) && <p className={failure ? "error" : ""} role="alert">{failure || done}</p>}
          {current && (
            <div className="plan">
              <h2>Changes to the files</h2>
              {current.errors.map((e) => <p key={e} className="error">{e}</p>)}
              {current.warnings.map((w) => <p key={w} className="changed">{w}</p>)}
              {current.errors.length === 0 && changes === 0 && <p>The files already match the outline.</p>}
              {current.renames.length > 0 && (
                <>
                  <h3>Rename ({current.renames.length})</h3>
                  <ul>{current.renames.map((m) => <li key={m.from}><code>{m.from}</code> → <code>{m.to}</code></li>)}</ul>
                  <p className="muted">Image folders are renamed too. {current.links.length > 0 && `Links are updated in ${plural(current.links.length, "file")}.`}</p>
                </>
              )}
              {current.creates.length > 0 && (
                <>
                  <h3>Create ({current.creates.length})</h3>
                  <ul>{current.creates.map((c) => <li key={c.path}><code>{c.path}</code> {c.title}</li>)}</ul>
                </>
              )}
              {current.errors.length === 0 && changes > 0 && (
                <div className="actions">
                  <button type="button" className="primary" disabled={busy} onClick={() => void apply()}>Make these changes</button>
                  <button type="button" disabled={busy} onClick={() => setPlan(undefined)}>Cancel</button>
                </div>
              )}
            </div>
          )}
        </section>
        <section>
          <h2>Ask the LLM for an outline</h2>
          {!llm && <p className="muted">To use the LLM, add "llm" to config.json.</p>}
          <fieldset>
            <legend>Notes to use</legend>
            {sources.length === 0 && <p className="muted">No notes yet. Write some in Ideas first.</p>}
            {sources.map((n) => (
              <label key={n.name}>
                <input
                  type="checkbox"
                  checked={!skipped.has(n.name)}
                  onChange={() => {
                    const next = new Set(skipped);
                    if (!next.delete(n.name)) next.add(n.name);
                    setSkipped(next);
                  }}
                />{" "}
                {n.name}
              </label>
            ))}
          </fieldset>
          <label className="field">
            Instructions for this time (optional)
            <textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </label>
          <div className="actions">
            <button type="button" className="primary" disabled={!llm || !!task.running || (sources.length === 0 && book.entries.length === 0)} onClick={() => void suggest()}>Suggest an outline</button>
          </div>
          <p className="muted hint">{book.entries.length > 0 ? "The current chapters are sent with the notes." : "The outline is made from the notes."}</p>
          <LlmStatus task={task} />
          {suggestion && (
            <div className="running">
              <div className="actions">
                <button type="button" className="primary" onClick={() => replaceText(suggestion)}>Put into the editor</button>
                <button type="button" onClick={() => setSuggestion("")}>Discard</button>
              </div>
              <pre className="full">{suggestion}</pre>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
