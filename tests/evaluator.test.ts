import { describe, it, expect } from "vitest";
import { validateCode, containerArgs } from "@promptwerk/evaluator";
import { demoTasks } from "../benchmarks/catalogue";
describe("evaluation boundary", () => {
  it("allows intended pure functions and node:test suites", () => {
    for (const t of demoTasks) {
      expect(() => validateCode(t.reference, "code")).not.toThrow();
      expect(() => validateCode(t.referenceTests, "test")).not.toThrow();
    }
  });
  it.each([
    "import fs from 'node:fs'; export function solve(){}",
    "export function solve(){ return process.env; }",
    'export function solve(){return import("node:fs");}',
    "export function solve( {",
  ])("rejects forbidden capability or syntax before executing %s", (code) =>
    expect(() => validateCode(code, "code")).toThrow(),
  );
  it("blocks test mocking/skipping and requires an actual exported code function", () => {
    expect(() =>
      validateCode("import {mock} from 'node:test';", "test"),
    ).toThrow();
    expect(() =>
      validateCode(
        "import test from 'node:test'; test.skip('x',()=>{});",
        "test",
      ),
    ).toThrow();
    expect(() => validateCode("const x = 1", "code")).toThrow(
      "missing_solve_export",
    );
  });
  it("container has all mandatory boundaries and no writable host mounts or secrets", () => {
    const args = containerArgs("fixture", "sha256:fixture", "C:/fixture");
    expect(args).toContain("--read-only");
    expect(args).toContain("none");
    expect(args).toContain("10001:10001");
    expect(args).toContain("ALL");
    expect(args).toContain("no-new-privileges:true");
    expect(args).toContain("--pids-limit");
    expect(args).toContain("--cpus");
    expect(args).toContain("--memory");
    expect(args).toContain("--tmpfs");
    expect(
      args
        .filter((x) => x.startsWith("type=bind"))
        .every((x) => x.endsWith("readonly")),
    ).toBe(true);
    expect(args.join(" ")).not.toContain("docker.sock");
    expect(args).not.toContain("--privileged");
    expect(args).not.toContain("--env");
  });
});
