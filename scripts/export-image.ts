// EPUB・PDF の変換に使う Docker のイメージを作る（ホストで 1 回だけ実行する）。

import { spawnSync } from "node:child_process";
import { EXPORT_DIR, IMAGE } from "../src/server/export.ts";

const r = spawnSync("docker", ["build", "-t", IMAGE, EXPORT_DIR], { stdio: "inherit" });
if (r.error) console.error(`Cannot run Docker: ${r.error.message}`);
process.exit(r.status ?? 1);
