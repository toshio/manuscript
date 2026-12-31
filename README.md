# manuscript

Markdown で書く本（技術書・エッセイ）の執筆を、ローカルの LLM で手伝う Web アプリです。
本文は VS Code などで書き、このアプリで構成や文章を確かめます。

- 仕様: [docs/requirements.md](docs/requirements.md)
- いま使えるのは、目次、プレビュー、LLM を使わない検査、構想と章構成、整理・レビュー・推敲、本全体の確認（LLM）、EPUB・PDF の出力です

## 必要なもの

- WSL（Ubuntu）
- Node.js 26 以上
- Git（未コミットの変更の表示に使う。なくても動く）
- Docker（EPUB・PDF の出力に使う。なくても、ほかの機能は動く）

## セットアップと起動

```sh
npm install
npm run build
cp config.example.json config.json   # books に本のディレクトリを書く
npm start
```

ブラウザーで `http://localhost:4000/` を開きます。止めるときは `Ctrl+C` です。

`config.json` の項目（変えたらサーバーを起動し直す）:

| 項目 | 内容 | 既定 |
| :--- | :--- | :--- |
| `server.host`、`server.port` | 待ち受けるアドレスとポート | `0.0.0.0`、`4000` |
| `server.auth` | BASIC 認証。`npm run -s hash-password -- <ユーザー名>` の出力を `server` の中に書く | なし |
| `books[].id` | 画面の URL に使う ID（英数字と `-` `_`） | （必須） |
| `books[].dir` | 本のディレクトリ。相対パスは `config.json` から見たパス。`~/` も使える | （必須） |
| `syncIntervalSec` | 画面がファイルの変更を確かめる間隔（秒、0 で止める） | `10` |
| `dataDir` | レビューの指摘、取り込みの履歴、対話、要約など（SQLite）と、出力した EPUB・PDF を置くディレクトリ。消しても原稿には影響しない | `./data` |
| `llm.baseUrl` | OpenAI 形式の API の URL | （`llm` を書くなら必須） |
| `llm.model` | モデル名。空ならサーバーの既定 | `""` |
| `llm.apiKey` | 要らなければ空 | `""` |
| `llm.temperature` | 0〜2 | `0.3` |
| `llm.timeoutSec` | 1 回の応答を待つ上限（秒） | `600` |
| `llm.contextTokens` | モデルを読み込んだときのコンテキスト長 | `8192` |

## LLM（LM Studio）の準備

1. LM Studio でモデルを読み込み、Developer（Local Server）でサーバーを起動する
2. WSL で `curl http://localhost:1234/v1/models` を実行し、返ってきた `id` を `llm.model` に書く。届かなければ、WSL のネットワークを mirrored モードにする（diary の README と同じ）
3. LM Studio で設定したコンテキスト長を `llm.contextTokens` に書く。実際より大きい値を書くと、原稿の一部が LLM に読まれないことがある

## 構想と章構成

構想は `notes/` のメモを、番号の順に進めます。前の工程に戻って直すと、後の工程に知らせが出ます。

| 工程 | ファイル | すること |
| :--- | :--- | :--- |
| 1. Ideas | `01_ideas.md`、`01_*.md` | 書きたいことを自由に書き出し、LLM と話しながら広げる。返事は、Add to note で足して Save したものだけが残る |
| 2. Topics | `02_topics.md` | Sort the new ideas で、素材を話題ごとに分ける案を出す。確かめたものだけを、素材の文のまま写す。重複らしいものは外してあり、使わないものは Left out に残る |
| 3. Concept | `03_concept.md` | LLM の質問に答えながら、読者、伝えたいこと、話の筋道などを決める。対話から下書きを作り、項目ごとに Use で取り込む |
| 4. Outline | `04_outline.md` | Topics と Concept をもとに章構成の案を作り、原稿のファイルに反映する |

前の工程を直したとき:

- 素材に足したもの・直したものは、Topics に New ideas として出ます。もう一度 Sort the new ideas を押すと、新しい分だけを今ある話題に分けます
- 素材から消えたもの（直す前の文も）は、Changed or removed に出ます。Topics からも消すか、残すかを選びます
- Topics や Concept を変えると、後の工程に `check` の印と、変わった行が出ます。直すか、そのままでよければ Mark as checked を押します
- 後の工程のファイルや原稿が、自動で書き変わることはありません

素材の 1 項目は、いちばん上の箇条書きの 1 つ（中の箇条書きを含む）か、1 段落です。どれを整理したかの記録は `dataDir` に置きます。消した場合は、`02_topics.md` に同じ文があるものだけを整理済みとみなします。

章構成の案は、次の形で書きます。

```markdown
# データ管理 {DataManagement}

- 書くことの要点

## 形式 {Format}

# 書類 {030000_Document}
```

- `#` が章、`##` が節、`###` が項です。`{}` の中はファイル名に使う名前で、番号は自動で付きます
- `{030000_Document}` のように番号の付いた名前は、今あるファイルです。見出しを動かすと順番が変わります
- 要点は、新しく作るファイルの本文に入ります。今あるファイルの本文と題名は変えません

手順:

1. 案を用意する。Suggest an outline（LLM が作る。案があれば、それを土台にした直しを差分で見せる）、Load from the current files（今の原稿から作る）、手書きのどれでもよい
2. Check the changes で、作るファイルと名前の変わるファイルの一覧を確かめる（ここまでは何も変わらない）
3. Make these changes で実行する。画像のフォルダーの名前と、原稿の中の画像・ほかの節へのリンクもまとめて直す

- 名前を変える前に、**Git でコミットしておいてください**。画面からまとめて元に戻す機能はありません
- 途中で失敗したときは、自動で元に戻します（VS Code などがファイルを開いていると、Windows 側のドライブでは失敗することがあります）
- `{Preface}` の章は `00`、`{Afterword}`・`{Appendix}` は `90` 以降になります

## 整理・レビュー・推敲

節のページの右側で、処理と対象を選んで実行します。対象はファイル全体、見出しの範囲、本文をなぞって選んだ段落のどれかです。

| 処理 | 内容 |
| :--- | :--- |
| Compose（整理） | まとまっていない文や箇条書きを文章にする。元の文章と左右に並べ、使う段落を選んで置き換える |
| Review（レビュー） | 本文は変えず、指摘の一覧を出す。指摘ごとに Done（対応済み）・Dismiss（対応しない）を付ける |
| Polish（推敲） | 直した案を差分で見て、箇所ごとに Accept・Reject を選ぶ |

- 原稿に書き込むのは、取り込む操作（Accept、Replace）、Edit text の Save、Undo のときだけです。節の状態（Status）は `book.json` に書きます
- 実行のあとに VS Code などで原稿が変わっていたら、元の文章が 1 か所だけそのまま残っている場合に限って書き込みます
- 取り込みは「Recent changes made here」から戻せます
- まだ取り込んでいない提案は、ページを再読み込みすると消えます。実行中にほかのページへ移ると、処理は止まります
- 指示の文は [prompts/](prompts/) にあり、直すと次の実行から使われます。本ごとの決まり（文体、用語）は、本のディレクトリの `style.md` に書きます

## 本のディレクトリ

```
my-book/
├── book.json                 # なくてもよい
├── style.md                  # 文体・表記の決まり。LLM にも渡す（なくてもよい）
├── 000000_Preface/
│   └── 000000_Preface.md
└── 030000_Document/          # 章
    ├── 030000_Document.md    # 章の扉
    ├── 030100_Paper.md       # 節
    ├── 030100_Paper/         # 030100_Paper.md の画像
    │   └── scan.jpg
    └── 030101_Scanner.md     # 項
```

- 名前の数字は、章 2 桁・節 2 桁・項 2 桁です。この順に並びます
- 先頭の見出しは `# 題名` とし、番号は書きません（製本のときに自動で付けます）
- 画像は Markdown ファイルからの相対パスで書きます: `![](030100_Paper/scan.jpg)`
- `★` を書いた行は、To-do の一覧に出ます

`book.json` の例（`kind` は `technical` か `essay`）:

```json
{ "title": "本の題名", "author": "著者名", "kind": "technical" }
```

## 本全体の確認

**Whole-book check** では、節をまたいだ問題を探します。

- **Issues**: 重複（Duplicate）、矛盾（Contradiction）、用語の揺れ（Terms）。Check the whole book を押すと、LLM が次の順に調べる
  1. 節ごとに要約を作る。2 回目からは、変わった節だけ作り直す。100 文字より短い節は対象にしない
  2. 要約を見比べて、問題の候補を挙げる
  3. 重複と矛盾の候補は 2 つの節の原文で、用語は原稿での使われ方で確かめ、残ったものだけを出す
- **Spelling variants**: 「サーバ」と「サーバー」、「Git」と「git」のような表記の揺れ。LLM を使わず、いつも最新の原稿から出す

`Not confirmed in the text` の印は、引用が原稿で見つからないか、長くて原文での確認ができなかったものです。自分で原稿を見て確かめてください。
要約をもとに探すので、要約に出てこない細かい重複や矛盾は見つけられません。

節の数に応じて LLM を何度も呼ぶため、時間がかかります。途中で止めても、できた要約は残ります。前後の節の要約は、Compose と Review のときにも参考として渡します。

## EPUB・PDF の出力

**Export** で Make EPUB・Make PDF を押すと、原稿の写しを専用の Docker コンテナー（pandoc、LuaLaTeX）で変換し、できたファイルをダウンロードできます。コンテナーは変換のあいだだけ動き、ネットワークにはつながりません。元の原稿は変えません。

準備（1 回だけ）:

```sh
docker run --rm hello-world   # このユーザーで Docker を使えることを確かめる
npm run export-image          # 変換用のイメージを作る（数 GB。時間がかかる）
npm run export-sample         # 確認用の本を変換する。data/export-sample/ に book.epub と book.pdf ができる
```

設定は `book.json` に書きます（どれも省略できます）:

```json
{
  "title": "本の題名",
  "author": "著者名",
  "rights": "© 著者名",
  "cover": "cover.png",
  "export": { "paper": "a5", "numbering": true, "tocDepth": 2 }
}
```

| 項目 | 内容 | 既定 |
| :--- | :--- | :--- |
| `rights` | 権利の表示。EPUB の情報に入る | なし |
| `cover` | 表紙の画像（jpg か png）。本のディレクトリからのパス | なし |
| `identifier` | EPUB の識別子（ISBN など） | 本の ID から作る |
| `export.paper` | PDF の用紙。`a5` か `a4` | `a5` |
| `export.numbering` | 章・節・項に番号を付ける | `true` |
| `export.tocDepth` | 目次に入れる階層（1〜3） | `2` |

- 番号は「第1章」「1.1」「1.1.1」の形で、ファイルの並び順から付けます。ファイル名の番号に欠番があっても詰めます。`00` の章と `90` 以降には付けず、`Appendix` で始まる名前の章は「付録A」とします
- ほかの節へのリンクは、本の中のリンクになります。画像は本の中にあるものだけを入れ、足りない画像や残っている ★ は Export のページに出します
- PDF は画面で読む・配布するためのものです（横書き、1 段組）。印刷所に入稿する形（トンボ、塗り足しなど）には対応していません
- 失敗したときの作業用のファイルは `data/export/<本の ID>/work/` に残ります

## サービスとして動かす（systemd）

```sh
sed -e "s|@USER@|$(id -un)|g" -e "s|@DIR@|$PWD|g" -e "s|@NODE@|$(command -v node)|g" manuscript.service \
  | sudo tee /etc/systemd/system/manuscript.service
sudo systemctl daemon-reload
sudo systemctl enable --now manuscript
```

ログは `journalctl -u manuscript -f`、再起動は `sudo systemctl restart manuscript` です（起動のたびに画面をビルドします）。

## 開発

`npm run typecheck`、`npm test`、`npm run dev:web`（画面の変更のたびにビルド）を使います。
[export/](export/) を変えたら `npm run export-sample` で見た目を確かめます。`export/Dockerfile` を変えたときは、`src/server/export.ts` の `IMAGE` の番号を上げて `npm run export-image` をやり直します。
開発環境（コンテナ）については `/workspace/README.md` を参照してください。
