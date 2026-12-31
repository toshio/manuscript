// 工程 3 本の核: LLM の質問に答えながら、誰に何をどういう筋道で伝えるかを決める。

import { useState } from "react";
import { CONCEPT, CONCEPT_TEMPLATE, readConcept, setConcept } from "../shared/notes.ts";
import type { ConceptDraft, Stages } from "../shared/types.ts";
import { NoteBar } from "./common.tsx";
import { href, useLlm, useNote } from "./hooks.ts";
import { Chat, StageChanges } from "./stage.tsx";

const PRESETS = [
  ["Ask me the next question", "本の核で、まだ決まっていない項目について、次の質問を 1 つしてください。"],
  ["Compare with the topics", "整理したメモと本の核を見比べて、食い違っている点と、核に足したほうがよい点を挙げてください。なければ、ないと答えてください。"],
] as const;

export function ConceptPage({ bookId, interval, llm, stages, onChange }: { bookId: string; interval: number; llm: boolean; stages: Stages | undefined; onChange: () => Promise<void> }) {
  const editor = useNote(bookId, CONCEPT, interval, onChange);
  const task = useLlm(bookId);
  const [draft, setDraft] = useState<ConceptDraft[]>([]);
  const now = readConcept(editor.text);
  const shown = draft.filter((d) => d.text && d.text !== now.get(d.title));
  const empty = stages?.concept.empty ?? [];

  const makeDraft = async () => {
    if (!(await editor.save())) return;
    setDraft([]);
    await task.start("concept-draft", {}, "Writing a draft", (e) => {
      if (e.type === "concept") setDraft(e.fields);
    });
  };

  return (
    <>
      <h1>3. Concept</h1>
      <p className="muted">
        Decide who the book is for, what it says, and in what order.{" "}
        {empty.length > 0 ? `Not decided yet: ${empty.join("、")}` : stages && <a href={href(bookId, "outline")}>Next: make the outline →</a>}
      </p>
      <StageChanges bookId={bookId} stage="concept" info={stages?.concept} onDone={onChange} />
      <div className="split">
        <section>
          <NoteBar editor={editor} file={`notes/${CONCEPT}`} />
          {editor.note && !editor.text.trim() && (
            <div className="actions"><button type="button" onClick={() => editor.setText(CONCEPT_TEMPLATE)}>Put in the headings</button></div>
          )}
          <textarea className="writing" aria-label="Concept" rows={26} disabled={!editor.note} value={editor.text} onChange={(e) => editor.setText(e.target.value)} />
        </section>
        <section>
          <h2>Decide it with the LLM</h2>
          <Chat bookId={bookId} name={CONCEPT} editor={editor} task={task} llm={llm} presets={PRESETS}>
            <button type="button" disabled={!llm || !!task.running || !editor.note} onClick={() => void makeDraft()}>Write a draft from this conversation</button>
          </Chat>
          {shown.length > 0 && (
            <div className="plan">
              <h2>Draft</h2>
              <p className="muted">Use only the parts you agree with. They go into the editor, and the file is written when you save.</p>
              {shown.map((d) => (
                <div key={d.title} className="field-draft">
                  <h3>{d.title}</h3>
                  {now.get(d.title) && <p className="excerpt"><del>{now.get(d.title)}</del></p>}
                  <p className="excerpt">{d.text}</p>
                  <div className="actions">
                    <button type="button" onClick={() => editor.setText(setConcept(editor.text, d.title, d.text))}>{now.get(d.title) ? "Replace" : "Use"}</button>
                    <button type="button" onClick={() => setDraft(draft.filter((x) => x !== d))}>Discard</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
