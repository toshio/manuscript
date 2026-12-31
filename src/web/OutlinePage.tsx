// 工程 4 章構成: 案（notes/04_outline.md）を直し、変更の一覧を確かめてから、ファイルの作成と番号の付け替えをする。

import { useState } from "react";
import { diff } from "../shared/diff.ts";
import { CONCEPT, isMaterial, OUTLINE, TOPICS } from "../shared/notes.ts";
import type { Book, NoteInfo, OutlinePlan, Stages } from "../shared/types.ts";
import { LlmStatus, NoteBar, plural } from "./common.tsx";
import { getJson, post, useApi, useLlm, useNote } from "./hooks.ts";
import { StageChanges } from "./stage.tsx";

const lines = (s: string) => s.trimEnd().split("\n");

export function OutlinePage({ book, interval, llm, stages, onChange, onStages }: { book: Book; interval: number; llm: boolean; stages: Stages | undefined; onChange: () => Promise<void>; onStages: () => Promise<void> }) {
  const { data: notes } = useApi<NoteInfo[]>(`/api/books/${encodeURIComponent(book.id)}/notes`, interval);
  const editor = useNote(book.id, OUTLINE, interval, onStages);
  const task = useLlm(book.id);
  /** 使うかどうかを、人が選び直したもの */
  const [chosen, setChosen] = useState<Readonly<Record<string, boolean>>>({});
  const [instructions, setInstructions] = useState("");
  const [plan, setPlan] = useState<(OutlinePlan & { noteVersion: string }) | undefined>();
  const [failure, setFailure] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  const sources = notes?.filter((n) => n.name === TOPICS || isMaterial(n.name)) ?? [];
  // 整理したものがあれば、それだけを使う
  const sorted = (stages?.topics.names.length ?? 0) > 0;
  const uses = (name: string) => chosen[name] ?? (sorted ? name === TOPICS : name !== TOPICS);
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
    const names = sources.map((n) => n.name).filter(uses);
    // 今の案を土台にするので、先に保存する
    if (!(await editor.save())) return;
    const text = await task.start("suggest", { notes: names, instructions }, "Making an outline");
    if (text !== undefined) setSuggestion(text);
  };
  const [suggestion, setSuggestion] = useState("");
  const check = () =>
    attempt(async () => {
      if (!(await editor.save())) return;
      const [p, note] = [await getJson<OutlinePlan>(book.id, "outline-plan"), await getJson<{ version: string }>(book.id, `note?name=${OUTLINE}`)];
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
      <h1>4. Outline</h1>
      <p className="muted">Turn the topics and the concept into chapters and sections.</p>
      <StageChanges bookId={book.id} stage="outline" info={stages?.outline} onDone={onStages}>
        <button type="button" className="primary" disabled={!llm || !!task.running} onClick={() => void suggest()}>Suggest changes to the outline</button>
      </StageChanges>
      <div className="split">
        <section>
          <NoteBar editor={editor} file={`notes/${OUTLINE}`} />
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
                  checked={uses(n.name)}
                  onChange={(e) => setChosen({ ...chosen, [n.name]: e.target.checked })}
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
          <p className="muted hint">
            {stages?.concept.started ? `The concept (${CONCEPT}) is always sent.` : "Decide the concept in step 3 first to get a better outline."}{" "}
            {(editor.text.trim() || book.entries.length > 0) && "The current outline is sent too, and the changes are made to it."}
          </p>
          <LlmStatus task={task} />
          {suggestion && (
            <div className="running">
              <div className="actions">
                <button type="button" className="primary" onClick={() => replaceText(suggestion)}>Put into the editor</button>
                <button type="button" onClick={() => setSuggestion("")}>Discard</button>
              </div>
              {editor.text.trim() ? (
                <pre className="full">
                  {diff(lines(editor.text), lines(suggestion)).map((op, i) => {
                    const text = op.items.join("\n") + "\n";
                    return op.type === "del" ? <del key={i}>{text}</del> : op.type === "add" ? <ins key={i}>{text}</ins> : <span key={i}>{text}</span>;
                  })}
                </pre>
              ) : (
                <pre className="full">{suggestion}</pre>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
