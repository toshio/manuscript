// 構想: メモを書き、LLM と話しながら広げる。残したい返事だけをメモに足して保存する。

import { useState } from "react";
import type { NoteInfo } from "../shared/types.ts";
import { LlmStatus, NoteBar } from "./common.tsx";
import { href, post, useApi, useLlm, useNote } from "./hooks.ts";

const PRESETS = [
  ["Group similar ideas", "メモの中の似た内容をまとめ、話題ごとに整理してください。メモにある内容は省かないでください。"],
  ["Find what is missing", "このメモの内容を本にするとき、足りない論点や、読者が知りたくなりそうなことを挙げてください。"],
  ["Ask me questions", "読者や編集者の立場で、私の考えを引き出す質問を 5 つしてください。"],
] as const;

export function IdeasPage({ bookId, name, interval, llm }: { bookId: string; name: string; interval: number; llm: boolean }) {
  const { data: notes } = useApi<NoteInfo[]>(`/api/books/${encodeURIComponent(bookId)}/notes`, interval);
  const editor = useNote(bookId, name, interval);
  const task = useLlm(bookId);
  const [message, setMessage] = useState("");
  const [newName, setNewName] = useState("");
  const [failure, setFailure] = useState("");

  const names = [...new Set(["ideas.md", name, ...(notes?.map((n) => n.name) ?? [])])].filter((n) => n !== "outline.md").sort();
  const open = (n: string) => {
    location.hash = href(bookId, `notes/${n}`);
  };
  const send = async (text: string) => {
    // LLM はファイルを読むので、先に保存する
    if (!text.trim() || !(await editor.save())) return;
    if ((await task.start("chat", { name, message: text }, "Thinking")) !== undefined) {
      if (text === message) setMessage("");
      await editor.reload();
    }
  };
  const clear = async () => {
    if (!confirm("Delete this conversation? The note is not changed.")) return;
    setFailure("");
    try {
      await post(bookId, "chat-clear", { name });
      await editor.reload();
    } catch (e) {
      setFailure((e as Error).message);
    }
  };
  const messages = editor.note?.messages ?? [];
  const disabled = !llm || !!task.running || !editor.note;

  return (
    <>
      <h1>Ideas</h1>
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
            const n = newName.trim().replace(/\.md$/, "");
            if (n) open(`${n}.md`);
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
          {!llm && <p className="muted">To use the LLM, add "llm" to config.json.</p>}
          <ul className="chat">
            {messages.map((m) => (
              <li key={m.id} className={m.role}>
                <div className="text">{m.content}</div>
                {m.role === "assistant" && (
                  <div className="actions">
                    <button type="button" onClick={() => editor.setText(`${editor.text.trimEnd()}${editor.text.trim() ? "\n\n" : ""}${m.content}\n`)}>Add to note</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <LlmStatus task={task} />
          {failure && <p className="error" role="alert">{failure}</p>}
          <div className="actions">
            {PRESETS.map(([label, text]) => (
              <button key={label} type="button" disabled={disabled} onClick={() => void send(text)}>{label}</button>
            ))}
          </div>
          <textarea className="message-input" aria-label="Message" rows={3} placeholder="Message" value={message} onChange={(e) => setMessage(e.target.value)} />
          <div className="actions">
            <button type="button" className="primary" disabled={disabled || !message.trim()} onClick={() => void send(message)}>Send</button>
            {messages.length > 0 && <button type="button" disabled={!!task.running} onClick={() => void clear()}>Clear conversation</button>}
          </div>
          <p className="muted hint">The note is saved before it is sent.</p>
        </section>
      </div>
    </>
  );
}
