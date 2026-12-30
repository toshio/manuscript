// サーバーの起動（npm start）。
// 環境変数 MANUSCRIPT_CONFIG で設定ファイルの場所を変えられる（既定はこのリポジトリの config.json）。

import path from "node:path";
import { BasicAuth } from "./auth.ts";
import { ConfigError, loadConfig, type AppConfig } from "./config.ts";
import { Db } from "./db.ts";
import { createServer } from "./server.ts";

const root = path.resolve(import.meta.dirname, "../..");
let config: AppConfig;
try {
  config = loadConfig(path.resolve(process.env.MANUSCRIPT_CONFIG ?? path.join(root, "config.json")));
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  console.error(e.message);
  process.exit(1);
}

const { host, port, auth } = config.server;
const db = new Db(path.join(config.dataDir, "manuscript.sqlite"));
const server = createServer({ config, db, ...(auth ? { auth: new BasicAuth(auth) } : {}) });
server.on("listening", () => {
  for (const b of config.books) console.log(`Book: ${b.id} -> ${b.dir}`);
  console.log(config.llm ? `LLM: ${config.llm.baseUrl} (${config.llm.model || "default model"})` : "LLM: not configured");
  console.log(`manuscript: http://localhost:${port}/`);
  console.log(`Basic authentication: ${auth ? `on (user ${auth.user})` : "off"}`);
});
server.on("error", (e) => {
  console.error(`Cannot start the server: ${e.message}`);
  process.exit(1);
});
server.listen(port, host);

function shutdown(): void {
  server.close();
  server.closeAllConnections();
  db.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
