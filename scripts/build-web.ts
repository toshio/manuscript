// 画面（src/web）を esbuild でまとめて dist/web に出力する。
// --watch を付けると、変更のたびに作り直す（ブラウザーは手動で再読み込みする）。

import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const outdir = path.join(root, "dist", "web");
const watch = process.argv.includes("--watch");

fs.mkdirSync(outdir, { recursive: true });
for (const f of ["index.html", "styles.css"]) {
  fs.copyFileSync(path.join(root, "src", "web", f), path.join(outdir, f));
}

const options: esbuild.BuildOptions = {
  entryPoints: [path.join(root, "src", "web", "main.tsx")],
  outfile: path.join(outdir, "app.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  sourcemap: true,
  minify: !watch,
  define: { "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production") },
  logLevel: "info",
};

if (watch) {
  const ctx = await esbuild.context({
    ...options,
    plugins: [
      {
        name: "copy-static",
        setup(build) {
          build.onEnd(() => {
            for (const f of ["index.html", "styles.css"]) {
              fs.copyFileSync(path.join(root, "src", "web", f), path.join(outdir, f));
            }
          });
        },
      },
    ],
  });
  await ctx.watch();
  console.log("Watching src/web ...");
} else {
  await esbuild.build(options);
}
