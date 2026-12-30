// BASIC 認証。ユーザーとパスワードは 1 組だけで、config.json の server.auth に書く。
// - パスワードはそのまま書かず、scrypt のハッシュを書く（npm run hash-password で作る）
// - 形式: scrypt$<N>$<r>$<p>$<salt の base64>$<ハッシュの base64>
// - BASIC 認証はパスワードを暗号化せずに送る。HTTP のままなので、信頼できるネットワークの中で使う前提
// - ブラウザーは画面のファイルや API の要求のたびに同じ Authorization を送ってくる。そのたびに scrypt を計算すると
//   重いので、一度確かめた Authorization はハッシュ（SHA-256）にして覚えておく

import crypto from "node:crypto";
import type http from "node:http";

const KEY_LEN = 32;
const DEFAULT_PARAMS = { N: 16384, r: 8, p: 1 };
const PREFIX = "scrypt";
/** 失敗したときに待たせる時間（総当たりを遅くする） */
const FAILURE_DELAY_MS = 1000;
const REALM = "manuscript";

export interface AuthConfig {
  user: string;
  passwordHash: string;
}

function scrypt(password: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password.normalize("NFC"), salt, KEY_LEN, { N, r, p, maxmem: 256 * N * r }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export async function hashPassword(password: string, params = DEFAULT_PARAMS): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, params.N, params.r, params.p);
  return [PREFIX, params.N, params.r, params.p, salt.toString("base64"), key.toString("base64")].join("$");
}

interface ParsedHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

export function parsePasswordHash(s: unknown): ParsedHash | undefined {
  if (typeof s !== "string") return undefined;
  const parts = s.split("$");
  if (parts.length !== 6 || parts[0] !== PREFIX) return undefined;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0)) return undefined;
  // N は 2 のべき乗。大きすぎる値でメモリを使い切らないよう上限を設ける
  if ((N & (N - 1)) !== 0 || N > 1 << 20 || r > 32 || p > 16) return undefined;
  const salt = Buffer.from(parts[4]!, "base64");
  const key = Buffer.from(parts[5]!, "base64");
  if (salt.length < 8 || key.length !== KEY_LEN) return undefined;
  return { N, r, p, salt, key };
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const h = parsePasswordHash(hash);
  if (!h) return false;
  const key = await scrypt(password, h.salt, h.N, h.r, h.p);
  return crypto.timingSafeEqual(key, h.key);
}

/** Authorization ヘッダー（Basic）からユーザーとパスワードを取り出す */
export function parseBasicAuth(header: string | undefined): { user: string; password: string } | undefined {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? "");
  if (!m) return undefined;
  const text = Buffer.from(m[1]!, "base64").toString("utf8");
  const i = text.indexOf(":");
  if (i < 0) return undefined;
  return { user: text.slice(0, i), password: text.slice(i + 1) };
}

function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

export class BasicAuth {
  readonly #config: AuthConfig;
  /** 確かめ済みの Authorization（SHA-256）。ユーザーとパスワードは 1 組なので、通常は 1 つだけ */
  readonly #verified = new Set<string>();

  constructor(config: AuthConfig) {
    if (!parsePasswordHash(config.passwordHash)) throw new Error("Invalid password hash");
    this.#config = config;
  }

  async check(req: http.IncomingMessage): Promise<boolean> {
    const header = req.headers.authorization;
    if (!header) return false;
    const digest = sha256(header);
    if (this.#verified.has(digest)) return true;
    const cred = parseBasicAuth(header);
    // ユーザー名が違っても scrypt を計算し、時間の差でユーザー名を当てられないようにする
    const passOk = cred ? await verifyPassword(cred.password, this.#config.passwordHash) : false;
    const userOk =
      !!cred &&
      crypto.timingSafeEqual(Buffer.from(sha256(cred.user), "hex"), Buffer.from(sha256(this.#config.user), "hex"));
    if (passOk && userOk) {
      if (this.#verified.size >= 16) this.#verified.clear();
      this.#verified.add(digest);
      return true;
    }
    await new Promise((r) => setTimeout(r, FAILURE_DELAY_MS));
    return false;
  }

  reject(res: http.ServerResponse): void {
    res
      .writeHead(401, {
        "WWW-Authenticate": `Basic realm="${REALM}", charset="UTF-8"`,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      })
      .end("Authentication required");
  }
}
