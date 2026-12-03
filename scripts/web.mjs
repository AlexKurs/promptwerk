import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
  mode = process.argv[2];
if (!["dev", "build", "start"].includes(mode))
  throw new Error("Unsupported web command");
const args = [
  resolve(root, "node_modules/next/dist/bin/next"),
  mode,
  ...(mode === "build" ? ["--webpack"] : ["--hostname", "127.0.0.1"]),
];
const result = spawnSync(process.execPath, args, {
  cwd: resolve(root, "apps/web"),
  stdio: "inherit",
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
});
process.exitCode = result.status ?? 1;
