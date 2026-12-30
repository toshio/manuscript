// 差分。推敲の結果を、行（段落）ごとの箇所と、箇所の中の文字の単位で比べる。

export interface Op<T> {
  type: "same" | "del" | "add";
  items: T[];
}

/** これより大きい表は作らず、全体が変わったものとして扱う */
const MAX_CELLS = 4_000_000;

export function diff<T>(a: readonly T[], b: readonly T[]): Op<T>[] {
  const ops: Op<T>[] = [];
  const push = (type: Op<T>["type"], items: readonly T[]) => {
    if (items.length === 0) return;
    const last = ops.at(-1);
    if (last?.type === type) last.items.push(...items);
    else ops.push({ type, items: [...items] });
  };
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);

  push("same", a.slice(0, head));
  if (x.length * y.length > MAX_CELLS) {
    push("del", x);
    push("add", y);
  } else {
    // len[i][j] = x[i..] と y[j..] の最長共通部分列の長さ
    const w = y.length + 1;
    const len = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        push("same", [x[i]!]);
        i++;
        j++;
      } else if (i < x.length && (j === y.length || len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) push("del", [x[i++]!]);
      else push("add", [y[j++]!]);
    }
  }
  push("same", a.slice(a.length - tail));
  return ops;
}

export interface Hunk {
  /** 元のファイルでの先頭の行（1 から） */
  line: number;
  original: string;
  /** "" なら行ごと削る */
  replacement: string;
}

/**
 * 行ごとの差分を、取り込む・捨てるを選ぶ箇所に分ける。line は a[0] の行番号。
 * 書き込むときに場所を探せるよう、どの箇所の original にも空でない行を入れる。空行だけの違いは無視する
 */
export function hunks(a: readonly string[], b: readonly string[], line: number): Hunk[] {
  const list: { a0: number; a1: number; b0: number; b1: number }[] = [];
  let i = 0;
  let j = 0;
  let open = false;
  for (const op of diff(a, b)) {
    if (op.type === "same") {
      i += op.items.length;
      j += op.items.length;
      open = false;
      continue;
    }
    if (!open) list.push({ a0: i, a1: i, b0: j, b1: j });
    open = true;
    const h = list.at(-1)!;
    if (op.type === "del") h.a1 = i += op.items.length;
    else h.b1 = j += op.items.length;
  }

  const blank = (lines: readonly string[]) => lines.every((s) => s.trim() === "");
  const out: typeof list = [];
  for (const h of list) {
    if (blank(a.slice(h.a0, h.a1)) && blank(b.slice(h.b0, h.b1))) continue;
    const prev = () => out.at(-1);
    while (blank(a.slice(h.a0, h.a1)) && h.a0 > (prev()?.a1 ?? 0)) {
      h.a0--;
      h.b0--;
    }
    if (blank(a.slice(h.a0, h.a1)) && prev()) {
      prev()!.a1 = h.a1;
      prev()!.b1 = h.b1;
      continue;
    }
    // 先頭への追加は、後ろの行を含める。次の箇所に届いたら、まとめて 1 つにする
    const next = list[list.indexOf(h) + 1];
    while (blank(a.slice(h.a0, h.a1)) && h.a1 < (next?.a0 ?? a.length)) {
      h.a1++;
      h.b1++;
    }
    if (next && blank(a.slice(h.a0, h.a1))) {
      next.a0 = h.a0;
      next.b0 = h.b0;
      continue;
    }
    out.push(h);
  }
  return out.map((h) => ({
    line: line + h.a0,
    original: a.slice(h.a0, h.a1).join("\n"),
    replacement: b.slice(h.b0, h.b1).join("\n"),
  }));
}
