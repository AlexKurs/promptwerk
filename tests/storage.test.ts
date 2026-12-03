import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Store, root, uid } from "@promptwerk/storage";
import { emptyContext, emptyRequirement } from "@promptwerk/domain";
import { objectHash } from "@promptwerk/prompt-core";
function fixture(store: Store) {
  const project = uid();
  store.append(
    "project",
    project,
    { name: "Synthetic fixture", description: "Test data" },
    project,
  );
  const context = store.append("context", project, {
    ...emptyContext,
    stack: "TypeScript",
  });
  const requirement = store.append("requirement", project, {
    ...emptyRequirement,
    original: "Double input",
    contextVersionId: context.id,
  });
  return { project, context, requirement };
}
describe("immutable storage", () => {
  it("survives close/reopen and keeps prompt pinned to its original context", () => {
    mkdirSync(join(root, "tmp"), { recursive: true });
    const dir = mkdtempSync(join(root, "tmp", "storage-")),
      path = join(dir, "test.sqlite");
    let s = new Store(path);
    const f = fixture(s),
      prompt = s.savePrompt(f.project, {
        context: f.context.id,
        requirement: f.requirement.id,
        instructions: [],
      });
    s.append(
      "context",
      f.project,
      { ...emptyContext, stack: "Changed" },
      f.context.entityId,
    );
    s.close();
    s = new Store(path);
    expect((s.get(prompt.id).payload as any).source.context.stack).toBe(
      "TypeScript",
    );
    expect(s.latest(f.context.entityId)!.version).toBe(2);
    s.close();
  });
  it("SQLite triggers reject mutation/deletion of versions and attempts", () => {
    const s = new Store(":memory:");
    fixture(s);
    s.event("stream", "attempt-start", { runId: "x" });
    expect(() => s.sqlite.exec("UPDATE versions SET hash='bad'")).toThrow(
      "append-only",
    );
    expect(() => s.sqlite.exec("DELETE FROM versions")).toThrow("append-only");
    expect(() => s.sqlite.exec("UPDATE events SET type='x'")).toThrow(
      "append-only",
    );
    expect(() => s.sqlite.exec("DELETE FROM events")).toThrow("append-only");
    s.close();
  });
  it("exports/imports idempotently and rolls back a tampered batch", () => {
    const a = new Store(":memory:"),
      b = new Store(":memory:");
    const f = fixture(a);
    a.savePrompt(f.project, {
      context: f.context.id,
      requirement: f.requirement.id,
      instructions: [],
    });
    const backup = a.export();
    expect(b.import(backup)).toBe(4);
    expect(b.import(backup)).toBe(0);
    expect(b.export()).toEqual(backup);
    const tampered = structuredClone(backup);
    (tampered.versions[0].payload as any).name = "tampered";
    const c = new Store(":memory:");
    expect(() => c.import(tampered)).toThrow();
    expect(c.list()).toHaveLength(0);
    a.close();
    b.close();
    c.close();
  });
  it("rejects rehashed prompt snapshots inconsistent with referenced versions", () => {
    const s = new Store(":memory:"),
      f = fixture(s);
    s.savePrompt(f.project, {
      context: f.context.id,
      requirement: f.requirement.id,
      instructions: [],
    });
    const backup = s.export(),
      p = backup.versions.find((v) => v.kind === "prompt")!;
    (p.payload as any).refs.context = "missing";
    p.hash = objectHash(p.payload);
    const b = new Store(":memory:");
    expect(() => b.import(backup)).toThrow();
    expect(b.list()).toHaveLength(0);
    s.close();
    b.close();
  });
  it("rejects cross-project/context references, sequence gaps, arbitrary properties and path IDs", () => {
    const s = new Store(":memory:"),
      a = fixture(s),
      b = fixture(s);
    expect(() =>
      s.savePrompt(a.project, {
        context: b.context.id,
        requirement: a.requirement.id,
        instructions: [],
      }),
    ).toThrow();
    const changed = s.append(
      "context",
      a.project,
      { ...emptyContext, stack: "other" },
      a.context.entityId,
    );
    expect(() =>
      s.savePrompt(a.project, {
        context: changed.id,
        requirement: a.requirement.id,
        instructions: [],
      }),
    ).toThrow("Kontextversion");
    expect(() => s.get("../../.env")).toThrow();
    const backup = s.export();
    backup.versions[0].version = 2;
    expect(() => new Store(":memory:").import(backup)).toThrow();
    expect(() => s.import({ ...s.export(), path: "C:/secret" })).toThrow();
    s.close();
  });
  it("preserves exact manual A text without asserting human approval", () => {
    const s = new Store(":memory:"),
      f = fixture(s),
      p = s.savePrompt(f.project, {
        context: f.context.id,
        requirement: f.requirement.id,
        instructions: [],
      }),
      pair = s.savePair(p.id, "My manually entered baseline", "shared");
    expect((pair.payload as any).a).toBe("My manually entered baseline");
    expect((pair.payload as any).humanReview).toBe("pending");
    s.close();
  });
});
