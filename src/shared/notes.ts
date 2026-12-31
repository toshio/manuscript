// 構想のメモ（notes/）のファイル名。先頭の番号が工程の順を表す。

export const TOPICS = "02_topics.md";
export const CONCEPT = "03_concept.md";
export const OUTLINE = "04_outline.md";
export const IDEAS = "01_ideas.md";

/** 素材（書き出したメモ）か。工程 2 以降のファイルでないものは、すべて素材として扱う */
export const isMaterial = (name: string) => !/^0[2-9]_/.test(name);

/** 本の核（03_concept.md）の項目。hint は、LLM への説明と画面の案内に使う */
export const CONCEPT_FIELDS: readonly { title: string; hint: string }[] = [
  { title: "一言でいうと", hint: "何についての、どんな本か" },
  { title: "読者", hint: "誰に向けて書くか。その人は何に困っているか、何を知りたいか" },
  { title: "読み終えたとき", hint: "読者は何ができるようになるか、どう変わるか" },
  { title: "いちばん伝えたいこと", hint: "3 つまで" },
  { title: "話の筋道", hint: "どこから始めて、どういう順に話を運び、どこへ着くか" },
  { title: "書かないこと", hint: "この本では扱わない範囲" },
  { title: "まだ決まっていないこと", hint: "迷っていること、調べること" },
];
/** 空のままでも、未記入と数えない項目 */
export const OPTIONAL_FIELD = "まだ決まっていないこと";

export const CONCEPT_TEMPLATE = `# 本の核\n\n${CONCEPT_FIELDS.map((f) => `## ${f.title}\n`).join("\n")}`;

/** 見出し（##）ごとの中身 */
export function readConcept(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let title: string | undefined;
  for (const line of text.split("\n")) {
    const h = /^##[ \t]+(.*?)[ \t]*$/.exec(line);
    if (h) out.set((title = h[1]!), out.get(title!) ?? "");
    else if (title !== undefined) out.set(title, `${out.get(title)}\n${line}`);
  }
  for (const [k, v] of out) out.set(k, v.trim());
  return out;
}

/** 1 つの項目の中身を入れ替える。項目がなければ終わりに足す。ほかの部分は変えない */
export function setConcept(text: string, title: string, body: string): string {
  const base = text.trim() ? text : CONCEPT_TEMPLATE;
  const lines = base.split("\n");
  const at = lines.findIndex((l) => /^##[ \t]+(.*?)[ \t]*$/.exec(l)?.[1] === title);
  if (at < 0) return `${base.trimEnd()}\n\n## ${title}\n\n${body.trim()}\n`;
  const next = lines.findIndex((l, i) => i > at && /^#{1,2}[ \t]/.test(l));
  const rest = next < 0 ? [] : lines.slice(next);
  return [...lines.slice(0, at + 1), "", body.trim(), "", ...rest].join("\n");
}
