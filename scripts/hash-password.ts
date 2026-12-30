// BASIC 認証のパスワードのハッシュを作る（npm run hash-password）。
// パスワードは画面に表示せずに 2 回入力してもらい、config.json の server.auth に書く形で出力する。
// 端末でなければ（パイプなど）、標準入力の 1 行目をパスワードとして読む。

import { hashPassword } from "../src/server/auth.ts";

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003") return done(new Error("Cancelled"));
        if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
        else if (ch >= " ") value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function readLine(): Promise<string> {
  let text = "";
  for await (const chunk of process.stdin) text += String(chunk);
  return text.split(/\r?\n/)[0] ?? "";
}

const user = process.argv[2] ?? "admin";
if (user === "" || user.includes(":")) {
  console.error('The user name must not be empty and must not contain ":".');
  process.exit(1);
}

let password: string;
if (process.stdin.isTTY) {
  password = await readHidden("Password: ");
  const again = await readHidden("Password (again): ");
  if (password !== again) {
    console.error("The passwords do not match.");
    process.exit(1);
  }
} else {
  password = await readLine();
}
if (password.length < 8) {
  console.error("Use at least 8 characters.");
  process.exit(1);
}

const passwordHash = await hashPassword(password);
console.error('Put this in config.json under "server", then restart the server:');
console.log(JSON.stringify({ auth: { user, passwordHash } }, null, 2).split("\n").slice(1, -1).join("\n"));
