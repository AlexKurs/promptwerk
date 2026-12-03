import { it, expect } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { CredentialVault } from "@promptwerk/credentials";
import { root } from "@promptwerk/storage";
it("vault encrypts, locks on restart, rejects bad passwords/tampering, replaces and removes credentials without revealing them", async () => {
  mkdirSync(join(root, "tmp"), { recursive: true });
  const path = join(mkdtempSync(join(root, "tmp", "vault-")), "vault.json"),
    key = "fixture-private-api-credential-one",
    replacement = "fixture-private-api-credential-two",
    phrase = "fixture-only-long-master-passphrase";
  const vault = new CredentialVault(path, () => undefined);
  expect(vault.status().configured).toBe(false);
  expect(() => vault.getOpenAIKey()).toThrow();
  await vault.initialize(phrase, key);
  expect(vault.getOpenAIKey()).toBe(key);
  expect(JSON.stringify(vault.status())).not.toContain(key);
  expect(readFileSync(path, "utf8")).not.toContain(key);
  expect(readFileSync(path, "utf8")).not.toContain(phrase);
  const restarted = new CredentialVault(path, () => undefined);
  expect(restarted.status().unlocked).toBe(false);
  expect(() => restarted.getOpenAIKey()).toThrow("gesperrt");
  await expect(restarted.unlock("fixture-wrong-password")).rejects.toThrow(
    "falsch",
  );
  await restarted.unlock(phrase);
  restarted.replace(replacement);
  expect(restarted.getOpenAIKey()).toBe(replacement);
  expect(readFileSync(path, "utf8")).not.toContain(replacement);
  restarted.lock();
  const blob = JSON.parse(readFileSync(path, "utf8"));
  blob.tag = "00".repeat(16);
  writeFileSync(path, JSON.stringify(blob));
  await expect(restarted.unlock(phrase)).rejects.toThrow("beschädigt");
  restarted.remove();
  expect(existsSync(path)).toBe(false);
  expect(restarted.status().configured).toBe(false);
  vault.lock();
});
it("idle expiration removes the in-memory unlock key and environment fallback stays server-only", async () => {
  const dir = mkdtempSync(join(root, "tmp", "vault-"));
  let now = 0;
  const vault = new CredentialVault(
    join(dir, "vault.json"),
    () => undefined,
    () => now,
  );
  await vault.initialize(
    "fixture-master-phrase-expiry",
    "fixture-expiry-api-credential",
  );
  now = 16 * 60 * 1000;
  expect(vault.status().unlocked).toBe(false);
  expect(() => vault.getOpenAIKey()).toThrow("gesperrt");
  const fallback = new CredentialVault(
    join(dir, "absent.json"),
    () => "fixture-environment-api-credential",
  );
  expect(fallback.status().source).toBe("environment");
  expect(JSON.stringify(fallback.status())).not.toContain(
    "fixture-environment-api-credential",
  );
  expect(fallback.getOpenAIKey()).toBe("fixture-environment-api-credential");
});
