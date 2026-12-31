// 工程 1 構想: 素材のメモを書き、LLM と話しながら広げる。残したい返事だけをメモに足して保存する。

import { useState } from "react";
import { IDEAS, isMaterial } from "../shared/notes.ts";
import type { NoteInfo, Stages } from "../shared/types.ts";
import { NoteBar, plural } from "./common.tsx";
import { href, useApi, useLlm, useNote } from "./hooks.ts";
import { Chat } from "./stage.tsx";

const PRESETS = [
  ["Find what is missing", "このメモの内容を本にするとき、足りない論点や、読者が知りたくなりそうなことを挙げてください。"],
  ["Ask me questions", "読者や編集者の立場で、私の考えを引き出す質問を 5 つしてください。"],
] as const;

export function IdeasPage({ bookId, name, interval, llm, stages, onChange }: { bookId: string; name: string; interval: number; llm: boolean; stages: Stages | undefined; onChange: () => Promise<void> }) {
  const { data: notes } = useApi<NoteInfo[]>(`/api/books/${encodeURIComponent(bookId)}/notes`, interval);
  const editor = useNote(bookId, name, interval, onChange);
  const task = useLlm(bookId);
  const [newName, setNewName] = useState("");

  const names = [...new Set([IDEAS, name, ...(notes?.map((n) => n.name).filter(isMaterial) ?? [])])].sort();
  const open = (n: string) => {
    location.hash = href(bookId, `notes/${n}`);
  };
  const fresh = stages?.topics.fresh.length ?? 0;

  return (
    <>
      <h1>1. Ideas</h1>
      <p className="muted">
        Write down anything. {fresh > 0 && <>{plural(fresh, "idea")} not sorted yet. <a href={href(bookId, "topics")}>Next: sort into topics →</a></>}
      </p>
      <div className="actions">
        <label>
          Note{" "}
          <select value={name} onChange={(e) => open(e.target.value)}>
            {names.map((n) => <option key={n}>{n}</option>)}
          </select>
        </label>
        <form
          className="actions"
          onSubmit={(e) => {
            e.preventDefault();
            const n = newName.trim().replace(/\.md$/, "").replace(/^01_/, "");
            if (n) open(`01_${n}.md`);
          }}
        >
          <input aria-label="New note name" placeholder="New note name" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button disabled={!newName.trim()}>New note</button>
        </form>
      </div>
      <div className="split">
        <section>
          <NoteBar editor={editor} file={`notes/${name}`} />
          <textarea className="writing" aria-label="Note" rows={26} disabled={!editor.note} placeholder="Write anything that comes to mind: sentences, lists, in any order." value={editor.text} onChange={(e) => editor.setText(e.target.value)} />
        </section>
        <section>
          <h2>Talk about this note</h2>
          <Chat bookId={bookId} name={name} editor={editor} task={task} llm={llm} presets={PRESETS} onAdd={(text) => editor.setText(`${editor.text.trimEnd()}${editor.text.trim() ? "\n\n" : ""}${text}\n`)} />
        </section>
      </div>
    </>
  );
}
