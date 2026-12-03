import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { root } from "@promptwerk/storage";
const results = [];
mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
for (const script of ["typecheck", "test", "build"]) {
  console.log(`Checking ${script}...`);
  const started = new Date().toISOString();
  const run = spawnSync(
    process.execPath,
    [process.env.npm_execpath!, "run", script],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 240000,
      maxBuffer: 3000000,
      windowsHide: true,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
    },
  );
  const output = ((run.stdout ?? "") + (run.stderr ?? ""))
    .replaceAll(root, "<workspace>")
    .replaceAll(root.replaceAll("\\", "/"), "<workspace>");
  console.log(output);
  results.push({
    script,
    started,
    finished: new Date().toISOString(),
    exitCode: run.status,
    error: run.error ? "process_timeout_or_spawn_error" : null,
    output,
  });
  if (run.status !== 0) process.exitCode = 1;
}
const report = { createdAt: new Date().toISOString(), results };
writeFileSync(
  resolve(root, "artifacts/verification", `verify-${Date.now()}.json`),
  JSON.stringify(report, null, 2),
);
writeFileSync(
  resolve(root, "artifacts/verification/latest.json"),
  JSON.stringify(report, null, 2),
);
