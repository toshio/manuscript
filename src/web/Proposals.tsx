// LLM の提案を見比べて、取り込む・捨てるを選ぶ。

import { useState } from "react";
import { diff } from "../shared/diff.ts";
import type { ApplyResponse, Proposal } from "../shared/types.ts";
import { post } from "./hooks.ts";

export interface Item extends Proposal {
  state: "open" | "accepted" | "rejected";
  historyId?: number;
}

export interface Result {
  task: "compose" | "polish";
  /** 行番号がどの内容のものか。外で変わって分からなくなったら "" */
  version: string;
  items: Item[];
}

interface Props {
  bookId: string;
  path: string;
  result: Result;
  setResult: (r: Result | undefined) => void;
  attempt: (action: () => Promise<unknown>) => Promise<boolean>;
}

const lineCount = (s: string) => (s === "" ? 0 : s.split("\n").length);

export function PolishView({ bookId, path, result, setResult, attempt }: Props) {
  const [busy, setBusy] = useState(false);

  /** 1 か所を取り込む。後ろの提案の行番号を、増えた・減った行の分だけずらす */
  const accept = async (r: Result, index: number): Promise<Result> => {
    const item = r.items[index]!;
    const res = await post<ApplyResponse>(bookId, "apply", {
      path, version: r.version, line: item.line, original: item.original, replacement: item.replacement, tool: r.task,
    });
    const shift = lineCount(item.replacement) - lineCount(item.original);
    return {
      ...r,
      version: res.exact ? res.version : "",
      items: r.items.map((x, i) =>
        i === index ? { ...x, state: "accepted", historyId: res.historyId } : x.line > item.line ? { ...x, line: x.line + shift } : x,
      ),
    };
  };
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await attempt(action);
    setBusy(false);
  };
  const acceptAll = () =>
    act(async () => {
      let r = result;
      const failed: string[] = [];
      for (let i = 0; i < r.items.length; i++) {
        if (r.items[i]!.state !== "open") continue;
        try {
          r = await accept(r, i);
          setResult(r);
        } catch (e) {
          failed.push((e as Error).message);
        }
      }
      if (failed.length) throw new Error(`${failed.length} could not be accepted. ${failed[0]}`);
    });
  const undo = (index: number) =>
    act(async () => {
      const item = result.items[index]!;
      const { version } = await post<{ version: string }>(bookId, "undo", { id: item.historyId });
      const shift = lineCount(item.original) - lineCount(item.replacement);
      setResult({
        ...result,
        version: result.version && version,
        items: result.items.map((x, i) => (i === index ? { ...x, state: "open" } : x.line > item.line ? { ...x, line: x.line + shift } : x)),
      });
    });
  const mark = (index: number, state: Item["state"]) =>
    setResult({ ...result, items: result.items.map((x, i) => (i === index ? { ...x, state } : x)) });

  const left = result.items.filter((x) => x.state === "open").length;
  return (
    <div className="proposals">
      <div className="actions bar">
        <strong>{left} of {result.items.length} suggestions left</strong>
        <button type="button" disabled={busy || left === 0} onClick={() => void acceptAll()}>Accept all</button>
        <button type="button" disabled={busy} onClick={() => setResult(undefined)}>{left ? "Discard the rest and close" : "Close"}</button>
      </div>
      {result.items.map((item, i) => (
        <div key={i} className={`hunk ${item.state}`}>
          <DiffText before={item.original} after={item.replacement} />
          <Cautions list={item.cautions} />
          <div className="actions">
            {item.state === "open" ? (
              <>
                <button type="button" className="primary" disabled={busy} onClick={() => void act(async () => setResult(await accept(result, i)))}>Accept</button>
                <button type="button" disabled={busy} onClick={() => mark(i, "rejected")}>Reject</button>
              </>
            ) : (
              <>
                <span className="muted">{item.state === "accepted" ? "Accepted" : "Rejected"}</span>
                <button type="button" disabled={busy} onClick={() => (item.state === "accepted" ? void undo(i) : mark(i, "open"))}>Undo</button>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function DiffText({ before, after }: { before: string; after: string }) {
  return (
    <div className="diff">
      {diff([...before], [...after]).map((op, i) => {
        const text = op.items.join("");
        return op.type === "del" ? <del key={i}>{text}</del> : op.type === "add" ? <ins key={i}>{text}</ins> : <span key={i}>{text}</span>;
      })}
    </div>
  );
}

function Cautions({ list }: { list: string[] }) {
  if (list.length === 0) return null;
  return <ul className="cautions">{list.map((c) => <li key={c}>{c}</li>)}</ul>;
}

/** 空行で段落に分ける。コードブロックの中では分けない */
export function paragraphs(text: string): string[] {
  const out: string[][] = [[]];
  let fence = "";
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
    if (line.trim() === "" && !fence) out.push([]);
    else out.at(-1)!.push(line);
  }
  return out.filter((p) => p.length).map((p) => p.join("\n"));
}

/** 整理の結果。使う段落と、残したい元の段落を選び、まとめて置き換える */
export function ComposeView({ bookId, path, result, setResult, attempt }: Props) {
  const item = result.items[0]!;
  const before = paragraphs(item.original);
  const after = paragraphs(item.replacement);
  const [keep, setKeep] = useState<ReadonlySet<number>>(new Set());
  const [skip, setSkip] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const toggle = (set: ReadonlySet<number>, i: number) => {
    const next = new Set(set);
    if (!next.delete(i)) next.add(i);
    return next;
  };
  const text = [...after.filter((_, i) => !skip.has(i)), ...before.filter((_, i) => keep.has(i))].join("\n\n");
  const replace = async () => {
    setBusy(true);
    const body = { path, version: result.version, line: item.line, original: item.original, replacement: text, tool: "compose" };
    const ok = await attempt(() => post<ApplyResponse>(bookId, "apply", body));
    if (ok) setResult(undefined);
    else setBusy(false);
  };
  return (
    <div className="proposals">
      <div className="actions bar">
        <button type="button" className="primary" disabled={busy || text === ""} onClick={() => void replace()}>Replace with the checked text</button>
        <button type="button" disabled={busy} onClick={() => setResult(undefined)}>Discard</button>
      </div>
      <p className="muted hint">Checked paragraphs on the left are kept and placed after the new text.</p>
      <Cautions list={item.cautions} />
      <div className="compare">
        <section>
          <h2>Original</h2>
          {before.map((p, i) => (
            <label key={i} className={keep.has(i) ? "" : "off"}>
              <input type="checkbox" checked={keep.has(i)} onChange={() => setKeep(toggle(keep, i))} /> <span>{p}</span>
            </label>
          ))}
        </section>
        <section>
          <h2>New text</h2>
          {after.map((p, i) => (
            <label key={i} className={skip.has(i) ? "off" : ""}>
              <input type="checkbox" checked={!skip.has(i)} onChange={() => setSkip(toggle(skip, i))} /> <span>{p}</span>
            </label>
          ))}
        </section>
      </div>
    </div>
  );
}
