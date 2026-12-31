# manuscript

<!--
このファイルは Claude Code がこのプロジェクトで作業するときに毎回読み込む指示書です。
Claude に知っておいてほしいことを、短く具体的に書いてください（目安: 200 行以内）。
個人用のメモは CLAUDE.local.md に書きます（Git の管理外）。
-->

## 概要

Markdown で書く本（技術書・エッセイ）の執筆を、ローカルの LLM で手伝う Web アプリ。正は本のディレクトリの Markdown で、本文は主に VS Code で書く。

<!-- このプロジェクトの目的を 1〜3 行で -->

## 構成

<!-- 主なディレクトリ・ファイルと役割 -->
- `docs/requirements.md` : 仕様の正本（実装前に確認する）
- `src/server/` : サーバー（Node.js が TypeScript を直接実行。型の除去だけなので enum などは使えない）
- `src/web/` : 画面（React、esbuild で `dist/web` にビルド）
- `src/shared/` : サーバーと画面で共有する型
- `prompts/` : LLM への指示（日本語）。出力の形の決まりは `src/server/assist.ts`・`ideas.ts`・`check.ts` の `RULES`・`*_RULES`
- 構想のメモ（本の `notes/01_`〜`04_`）の名前は `src/shared/notes.ts`、工程のつながり（変わったところの検出）は `src/server/stages.ts`
- `export/` : EPUB・PDF の変換（Docker のイメージ、pandoc のフィルター `book.lua`、LaTeX と EPUB の設定、確認用の本 `sample/`）。`Dockerfile` を変えたら `src/server/export.ts` の `IMAGE` の番号を上げる
- `test/` : テスト（node:test）。`test/fake-llm.ts` が LLM のまねをするサーバー。`test/fixture.ts` がテスト用の小さな本
- `scripts/` : ビルドなどのスクリプト
- `.container/web.json` : http://localhost:8000/ の一覧に、ホストで動くこのアプリへのリンクを載せる設定（ポートを変えたら直す）
- `.container/allowed_domains.txt` : このプロジェクトで使う外部ドメインの許可リスト（ホストで `squid-apply` を実行して反映）
- `.claude/` : このプロジェクト専用の Claude Code の設定（権限など）

## よく使うコマンド

- 型チェック: `npm run typecheck`
- テスト: `npm test`
- 画面のビルド: `npm run build`（開発中は `npm run dev:web`）
- 起動: `npm start`（`MANUSCRIPT_CONFIG` で設定ファイルの場所を変えられる）
- EPUB・PDF（ホストで実行。コンテナ内に Docker はない）: `npm run export-image`（イメージを作る）、`npm run export-sample`（確認用の本を変換する）

## ルール

- 言語は Node.js + TypeScript。画面の文言は英語、ドキュメント・コメント・やりとりは日本語
- npm の依存は marked、react、react-dom と、開発用の esbuild、typescript、@types/* だけ。追加するときはユーザーに相談する
- 実行はコンテナ外（WSL）で行う。コンテナ内は開発用で、定期実行や常駐サービスの仕組みは使わない
- LLM の結果で原稿を直接書き換えない。人が取り込んだものだけを、`src/server/source.ts` を通して書く。原稿のファイル名の変更は `src/server/outline.ts` の `applyPlan` だけで行う（失敗したら元に戻す）
- `config.json` は PC ごとの設定で Git の管理外。ひな形の `config.example.json` だけを直す
- 秘密の値（LLM の API キー、BASIC 認証のハッシュなど）はコードや CLAUDE.md に書かず、`config.json` に置く（Git の管理外。`.env` は使わない）
- 外部への通信は squid の許可リストにあるドメインだけ通る。403 になったら、勝手に回避しようとせず、ユーザーに `.container/allowed_domains.txt` への追加を相談する。追加はユーザーの了承を得てから行い、反映にはユーザーがホストで `squid-apply` を実行する必要があることを伝える
