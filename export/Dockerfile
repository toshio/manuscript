# 原稿を EPUB・PDF に変換するためのイメージ。npm run export-image で作る。
# 変換の設定（book.lua、header.tex など）は入れず、変換のたびにアプリが渡す。
# このファイルを変えたら、src/server/export.ts の IMAGE の番号を上げる。

FROM debian:trixie-slim

# 日本語の警告を出すときに、pandoc が止まらないようにする
ENV LANG=C.UTF-8

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    pandoc \
    texlive-luatex texlive-latex-recommended texlive-latex-extra texlive-fonts-recommended texlive-lang-japanese \
    lmodern librsvg2-bin imagemagick libheif-plugin-dav1d fontconfig \
  && rm -rf /var/lib/apt/lists/*

# 使うものがそろっているかを、イメージを作るときに確かめる
RUN for f in jlreq.cls luatexja.sty luatexja-ruby.sty lua-ul.sty luacolor.sty fvextra.sty HaranoAjiMincho-Regular.otf HaranoAjiGothic-Medium.otf; do \
      kpsewhich "$f" || { echo "missing: $f"; exit 1; }; \
    done

# SVG の図の中の日本語も、同じフォントで描く
RUN mkdir -p /usr/local/share/fonts \
  && ln -s "$(dirname "$(kpsewhich HaranoAjiMincho-Regular.otf)")" /usr/local/share/fonts/haranoaji \
  && fc-cache -f && fc-list :lang=ja | grep -q HaranoAji

# フォントの索引を先に作っておく（変換のたびに作ると遅い）。変換は root でないユーザーで動くので、誰でも書けるようにする。
# 用紙の指定が効いているか（A5 の幅は 148mm）も確かめる
ENV TEXMFVAR=/opt/texmf-var TEXMFCACHE=/opt/texmf-var
RUN mkdir -p /opt/texmf-var /tmp/warm && cd /tmp/warm \
  && printf '%s\n' '\documentclass[book,a5paper]{jlreq}' '\usepackage{unicode-math}' '\usepackage{lmodern}' '\usepackage{luatexja-ruby}' \
    '\begin{document}' '\ifdim\paperwidth>149mm\errmessage{The paper size is not A5}\fi' '\chapter{題}' '本文\textbf{太字}\texttt{code 等幅}\ruby{注}{ちゅう}' '\end{document}' > warm.tex \
  && { lualatex -interaction=nonstopmode -halt-on-error warm.tex > warm.out 2>&1 || { tail -50 warm.out; exit 1; }; } \
  && cd / && rm -rf /tmp/warm && chmod -R a+rwX /opt/texmf-var

WORKDIR /work
