import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt,
} from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  unlinkSync,
  lstatSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { root, uid } from "@promptwerk/storage";

const secretSchema = z
  .string()
  .trim()
  .min(12)
  .max(512)
  .regex(/^[!-~]+$/);
const phraseSchema = z.string().min(12).max(1024);
const blobSchema = z
  .object({
    version: z.literal(1),
    kdf: z.literal("scrypt-N131072-r8-p1"),
    salt: z.string().regex(/^[a-f0-9]{32}$/),
    iv: z.string().regex(/^[a-f0-9]{24}$/),
    tag: z.string().regex(/^[a-f0-9]{32}$/),
    ciphertext: z.string().min(1).max(5000),
  })
  .strict();
type Blob = z.infer<typeof blobSchema>;
export class VaultError extends Error {
  constructor(
    public code:
      | "locked"
      | "password"
      | "invalid"
      | "exists"
      | "missing"
      | "busy",
  ) {
    super(
      {
        locked:
          "Schlüsselspeicher gesperrt. Bitte mit dem Master-Passwort entsperren.",
        password: "Master-Passwort falsch oder Schlüsselspeicher beschädigt.",
        invalid: "Schlüssel oder Master-Passwort haben ein ungültiges Format.",
        exists: "Schlüsselspeicher bereits angelegt.",
        missing: "Noch kein API-Schlüssel eingerichtet.",
        busy: "Schlüsselspeicher wird gerade bearbeitet. Bitte erneut versuchen.",
      }[code],
    );
  }
}
function derive(phrase: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      phrase,
      Buffer.from(salt, "hex"),
      32,
      { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 },
      (error, key) =>
        error ? reject(new VaultError("password")) : resolve(key),
    ),
  );
}
function aad(blob: Pick<Blob, "version" | "kdf" | "salt">) {
  return Buffer.from(
    JSON.stringify({ version: blob.version, kdf: blob.kdf, salt: blob.salt }),
  );
}
export class CredentialVault {
  private key: Buffer | null = null;
  private expires = 0;
  private busy = false;
  constructor(
    private path = resolve(root, "data/credentials.vault.json"),
    private environmentKey: () => string | undefined = () =>
      process.env.OPENAI_API_KEY,
    private now = () => Date.now(),
  ) {}
  private blob() {
    try {
      if (lstatSync(this.path).isSymbolicLink()) throw Error();
      const raw = readFileSync(this.path, "utf8");
      if (raw.length > 10000) throw Error();
      return blobSchema.parse(JSON.parse(raw));
    } catch {
      throw new VaultError("password");
    }
  }
  private touch() {
    if (!this.key || this.now() >= this.expires) {
      this.lock();
      throw new VaultError("locked");
    }
    this.expires = this.now() + 15 * 60 * 1000;
    return this.key;
  }
  status() {
    if (this.key && this.now() >= this.expires) this.lock();
    const initialized = existsSync(this.path);
    return {
      initialized,
      configured: initialized || !!this.environmentKey(),
      unlocked: initialized ? !!this.key : true,
      source: initialized
        ? "encrypted-vault"
        : this.environmentKey()
          ? "environment"
          : "none",
      expiresAt: this.key ? new Date(this.expires).toISOString() : null,
    };
  }
  lock() {
    this.key?.fill(0);
    this.key = null;
    this.expires = 0;
  }
  private decrypt(blob: Blob, key: Buffer) {
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(blob.iv, "hex"),
      );
      decipher.setAAD(aad(blob));
      decipher.setAuthTag(Buffer.from(blob.tag, "hex"));
      const content = Buffer.concat([
        decipher.update(Buffer.from(blob.ciphertext, "base64")),
        decipher.final(),
      ]);
      try {
        return secretSchema.parse(JSON.parse(content.toString("utf8")).openai);
      } finally {
        content.fill(0);
      }
    } catch {
      throw new VaultError("password");
    }
  }
  private write(apiKey: string, key: Buffer, salt: string) {
    const header = {
        version: 1 as const,
        kdf: "scrypt-N131072-r8-p1" as const,
        salt,
      },
      iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad(header));
    const plaintext = Buffer.from(JSON.stringify({ openai: apiKey }));
    try {
      const ciphertext = Buffer.concat([
        cipher.update(plaintext),
        cipher.final(),
      ]);
      const blob = {
        ...header,
        iv: iv.toString("hex"),
        tag: cipher.getAuthTag().toString("hex"),
        ciphertext: ciphertext.toString("base64"),
      };
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      const temporary = `${this.path}.${uid()}.tmp`;
      writeFileSync(temporary, JSON.stringify(blob), {
        mode: 0o600,
        flag: "wx",
      });
      renameSync(temporary, this.path);
    } finally {
      plaintext.fill(0);
    }
  }
  async initialize(passphrase: string, apiKey: string) {
    if (this.busy) throw new VaultError("busy");
    if (existsSync(this.path)) throw new VaultError("exists");
    if (
      !phraseSchema.safeParse(passphrase).success ||
      !secretSchema.safeParse(apiKey).success
    )
      throw new VaultError("invalid");
    this.busy = true;
    let key: Buffer | undefined;
    try {
      const salt = randomBytes(16).toString("hex");
      key = await derive(passphrase, salt);
      this.write(apiKey.trim(), key, salt);
      this.key = key;
      this.expires = this.now() + 15 * 60 * 1000;
    } catch (e) {
      key?.fill(0);
      throw e;
    } finally {
      this.busy = false;
    }
  }
  async unlock(passphrase: string) {
    if (this.busy) throw new VaultError("busy");
    if (!existsSync(this.path)) throw new VaultError("missing");
    if (!phraseSchema.safeParse(passphrase).success)
      throw new VaultError("invalid");
    this.busy = true;
    let key: Buffer | undefined;
    try {
      const blob = this.blob();
      key = await derive(passphrase, blob.salt);
      this.decrypt(blob, key);
      this.lock();
      this.key = key;
      this.expires = this.now() + 15 * 60 * 1000;
    } catch (e) {
      key?.fill(0);
      throw e;
    } finally {
      this.busy = false;
    }
  }
  replace(apiKey: string) {
    if (this.busy) throw new VaultError("busy");
    if (!secretSchema.safeParse(apiKey).success)
      throw new VaultError("invalid");
    const key = this.touch(),
      blob = this.blob();
    this.decrypt(blob, key);
    this.write(apiKey.trim(), key, blob.salt);
  }
  getOpenAIKey() {
    if (existsSync(this.path)) return this.decrypt(this.blob(), this.touch());
    const key = this.environmentKey();
    if (!key) throw new VaultError("missing");
    if (!secretSchema.safeParse(key).success) throw new VaultError("invalid");
    return key.trim();
  }
  remove() {
    if (this.busy) throw new VaultError("busy");
    this.lock();
    if (existsSync(this.path)) unlinkSync(this.path);
  }
}
