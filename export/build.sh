#!/bin/sh
# コンテナーの中で動く。使い方: sh build.sh epub|pdf
set -eu
cd /work

# EPUB や LaTeX で使えないことのある形式の画像を PNG にする（アニメーションは最初の 1 枚）
for f in img/*.gif img/*.webp img/*.avif; do
  [ -e "$f" ] || continue
  magick "${f}[0]" "$f.png"
done

# LaTeX は SVG を読めないので、PDF にする
if [ "$1" = pdf ]; then
  for f in img/*.svg; do
    [ -e "$f" ] || continue
    rsvg-convert -f pdf -o "$f.pdf" "$f"
  done
fi

exec pandoc --defaults "$1.json"
