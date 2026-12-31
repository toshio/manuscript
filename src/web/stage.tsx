// 構想の工程の画面で共通に使うもの: 前の工程が変わったことの知らせ、対話。

import { type ReactNode, useState } from "react";
import type { StageInfo } from "../shared/types.ts";
import { LlmStatus, plural } from "./common.tsx";
import { type Llm, type NoteEditor, post } from "./hooks.ts";

export function StageChanges({ bookId, stage, info, onDone, children }: { bookId: string; stage: "concept" | "outline"; info: StageInfo | undefined; onDone: () => Promise<void>; children?: ReactNode }) {
  const [failure, setFailure] = useState("");
  if (!info?.changes.length) return null;
  const confirmed = async () => {
    setFailure("");
    try {
      await post(bookId, "stage-ok", { stage, token: info.token });
    } catch (e) {
      setFailure((e as Error).message);
    }
    await onDone();
  };
  return (
    <div className="plan stage-changes">
      <p className="changed">The earlier steps have changed since you last checked this page.</p>
      {info.changes.map((c) => (
        <details key={c.name}>
          <summary><code>{c.name}</code> <span className="muted">{plural(c.added.length, "line")} added, {plural(c.removed.length, "line")} removed</span></summary>
          <ul className="excerpt">
            {c.removed.map((l, i) => <li key={`d${i}`}><del>{l}</del></li>)}
            {c.added.map((l, i) => <li key={`a${i}`}><ins>{l}</ins></li>)}
          </ul>
        </details>
      ))}
      <div className="actions">
        {children}
        <button type="button" onClick={() => void confirmed()}>Mark as checked</button>
      </div>
      {failure && <p className="error" role="alert">{failure}</p>}
    </div>
  );
}

/** 1 つのメモについての対話。onAdd があれば、返事をメモに足すボタンを出す */
export function Chat({ bookId, name, editor, task, llm, presets, onAdd, children }: {
  bookId: string; name: string; editor: NoteEditor; task: Llm; llm: boolean; presets: readonly (readonly [string, string])[]; onAdd?: (text: string) => void; children?: ReactNode;
}) {
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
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
      {!llm && <p className="muted">To use the LLM, add "llm" to config.json.</p>}
      <ul className="chat">
        {messages.map((m) => (
          <li key={m.id} className={m.role}>
            <div className="text">{m.content}</div>
            {onAdd && m.role === "assistant" && <div className="actions"><button type="button" onClick={() => onAdd(m.content)}>Add to note</button></div>}
          </li>
        ))}
      </ul>
      <LlmStatus task={task} />
      {failure && <p className="error" role="alert">{failure}</p>}
      <div className="actions">
        {presets.map(([label, text]) => <button key={label} type="button" disabled={disabled} onClick={() => void send(text)}>{label}</button>)}
      </div>
      <textarea className="message-input" aria-label="Message" rows={3} placeholder="Message" value={message} onChange={(e) => setMessage(e.target.value)} />
      <div className="actions">
        <button type="button" className="primary" disabled={disabled || !message.trim()} onClick={() => void send(message)}>Send</button>
        {children}
        {messages.length > 0 && <button type="button" disabled={!!task.running} onClick={() => void clear()}>Clear conversation</button>}
      </div>
      <p className="muted hint">The note is saved before it is sent.</p>
    </>
  );
}
