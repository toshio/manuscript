# manuscript

Markdown で書く本（技術書・エッセイ）の執筆を、ローカルの LLM で手伝う Web アプリです。
本文は VS Code などで書き、このアプリで構成や文章を確かめます。

- 仕様: [docs/requirements.md](docs/requirements.md)
- いま使えるのは、目次、プレビュー、LLM を使わない検査です。整理・レビュー・推敲（LLM）はこれから作ります

## 必要なもの

- WSL（Ubuntu）
- Node.js 26 以上
- Git（未コミットの変更の表示に使う。なくても動く）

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

## 本のディレクトリ

```
my-book/
├── book.json                 # なくてもよい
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
開発環境（コンテナ）については `/workspace/README.md` を参照してください。
