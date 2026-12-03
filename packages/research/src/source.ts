import { readdirSync, lstatSync, readFileSync, existsSync } from "node:fs";
import { resolve, relative } from "node:path";
import { root } from "@promptwerk/storage";
import { objectHash, sha256 } from "@promptwerk/prompt-core";
export function sourceFingerprint() {
  const paths: string[] = [];
  const walk = (path: string) => {
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink())
      throw new Error("Source symlinks cannot be frozen");
    if (stat.isDirectory()) {
      for (const n of readdirSync(path).sort())
        if (
          ![
            "node_modules",
            ".next",
            ".git",
            "data",
            "artifacts",
            "tmp",
            "private",
          ].includes(n)
        )
          walk(resolve(path, n));
    } else {
      const name = relative(root, path).replaceAll("\\", "/");
      if (
        /\.(?:tsx?|m?js|json|css|sql)$/.test(name) ||
        name.endsWith("/Dockerfile") ||
        name === "docs/EXPERIMENT_PROTOCOL.md"
      )
        paths.push(name);
    }
  };
  for (const path of [
    "apps/web/app",
    "apps/web/instrumentation.ts",
    "apps/web/next.config.ts",
    "apps/web/package.json",
    "packages",
    "scripts",
    "benchmarks",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "docs/EXPERIMENT_PROTOCOL.md",
  ])
    walk(resolve(root, path));
  return objectHash(
    paths
      .sort()
      .map((path) => ({
        path,
        sha256: sha256(
          readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n"),
        ),
      })),
  );
}
