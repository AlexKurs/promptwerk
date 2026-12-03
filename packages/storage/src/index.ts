import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq, asc } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { readFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  backupSchema,
  idSchema,
  kindSchema,
  payloadSchemas,
  versionSchema,
  type Version,
  type Kind,
  type Source,
} from "@promptwerk/domain";
import {
  canonical,
  objectHash,
  verifyPayload,
  renderStructured,
  sha256,
  makePair,
} from "@promptwerk/prompt-core";
import { versions } from "./schema";

function workspaceRoot() {
  let dir = process.cwd();
  for (;;) {
    if (
      existsSync(resolve(dir, "package.json")) &&
      JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8")).name ===
        "promptwerk"
    )
      return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("Start from the project workspace.");
    dir = parent;
  }
}
export const root = workspaceRoot();
export const uid = () => randomUUID();
export type Event = {
  id: string;
  stream: string;
  type: string;
  createdAt: string;
  payload: any;
  hash: string;
};
export class Store {
  sqlite: Database.Database;
  db: ReturnType<typeof drizzle>;
  constructor(path = resolve(root, "data/promptwerk.sqlite")) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.sqlite = new Database(path);
    this.sqlite.pragma("journal_mode = WAL");
    this.sqlite.pragma("busy_timeout = 5000");
    this.sqlite.pragma("foreign_keys = ON");
    this.sqlite.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, hash TEXT NOT NULL)",
    );
    for (const file of readdirSync(resolve(root, "packages/storage/migrations"))
      .filter((f) => /^\d{4}\.sql$/.test(f))
      .sort()) {
      const number = Number(file.slice(0, 4));
      const migration = readFileSync(
        resolve(root, "packages/storage/migrations", file),
        "utf8",
      ).replace(/\r\n/g, "\n");
      const previous = this.sqlite
        .prepare("SELECT hash FROM schema_migrations WHERE version=?")
        .get(number) as { hash: string } | undefined;
      if (previous && previous.hash !== sha256(migration))
        throw new Error("Migration checksum mismatch");
      if (!previous)
        this.sqlite.transaction(() => {
          this.sqlite.exec(migration);
          this.sqlite
            .prepare("INSERT INTO schema_migrations VALUES(?,?)")
            .run(number, sha256(migration));
        })();
    }
    this.db = drizzle(this.sqlite);
  }
  close() {
    this.sqlite.close();
  }
  transaction<T>(fn: () => T) {
    return this.sqlite.transaction(fn)();
  }
  list(projectId?: string): Version[] {
    const query = this.db.select().from(versions);
    const rows = projectId
      ? query
          .where(eq(versions.projectId, idSchema.parse(projectId)))
          .orderBy(asc(versions.createdAt))
          .all()
      : query.orderBy(asc(versions.createdAt)).all();
    return rows.map((v) => {
      const parsed = versionSchema.parse(v);
      verifyPayload(parsed);
      return parsed;
    });
  }
  get(id: string) {
    const row = this.db
      .select()
      .from(versions)
      .where(eq(versions.id, idSchema.parse(id)))
      .get();
    if (!row) throw new Error("Version nicht gefunden.");
    const v = versionSchema.parse(row);
    verifyPayload(v);
    return v;
  }
  latest(entityId: string) {
    return this.list()
      .filter((v) => v.entityId === entityId)
      .sort((a, b) => b.version - a.version)[0];
  }
  append(
    kind: Kind,
    projectId: string,
    payload: unknown,
    entityId: string = uid(),
  ): Version {
    return this.transaction(() => {
      kindSchema.parse(kind);
      idSchema.parse(projectId);
      idSchema.parse(entityId);
      const data = payloadSchemas[kind].parse(payload),
        existing = this.latest(entityId);
      if (
        existing &&
        (existing.kind !== kind || existing.projectId !== projectId)
      )
        throw new Error("Versionsreihe gehört zu anderen Daten.");
      const row: Version = {
        id: uid(),
        kind,
        projectId,
        entityId,
        version: (existing?.version ?? 0) + 1,
        createdAt: new Date().toISOString(),
        payload: data,
        hash: objectHash(data),
      };
      this.validateReferences(row, [...this.list(), row]);
      verifyPayload(row);
      this.db.insert(versions).values(row).run();
      return row;
    });
  }
  private validateReferences(v: Version, all: Version[]) {
    if (v.kind === "project") {
      if (v.projectId !== v.entityId)
        throw new Error("Projektidentität ungültig.");
      return;
    }
    if (!all.some((p) => p.kind === "project" && p.entityId === v.projectId))
      throw new Error("Projekt fehlt.");
    if (v.kind === "requirement") {
      const p = payloadSchemas.requirement.parse(v.payload),
        context = all.find((r) => r.id === p.contextVersionId);
      if (
        !context ||
        context.kind !== "context" ||
        context.projectId !== v.projectId
      )
        throw new Error(
          "Anforderung benötigt eine unveränderliche Kontextreferenz.",
        );
    }
    if (v.kind === "prompt" || v.kind === "pair") {
      const p = payloadSchemas[v.kind].parse(v.payload);
      if (p.source.requirement.contextVersionId !== p.refs.context)
        throw new Error(
          "Anforderung und Prompt müssen dieselbe Kontextversion verwenden.",
        );
      const refs = [p.refs.context, p.refs.requirement, ...p.refs.instructions];
      const expected = [
        "context",
        "requirement",
        ...p.refs.instructions.map(() => "instruction"),
      ];
      const snapshots = [
        p.source.context,
        p.source.requirement,
        ...p.source.instructions,
      ];
      if (snapshots.length !== refs.length)
        throw new Error("Referenzanzahl ungültig.");
      refs.forEach((id, i) => {
        const ref = all.find((r) => r.id === id);
        if (
          !ref ||
          ref.projectId !== v.projectId ||
          ref.kind !== expected[i] ||
          canonical(ref.payload) !== canonical(snapshots[i])
        )
          throw new Error("Unveränderliche Referenz ist ungültig.");
      });
    }
  }
  export() {
    return backupSchema.parse({ schemaVersion: 1, versions: this.list() });
  }
  import(input: unknown) {
    const backup = backupSchema.parse(input);
    return this.transaction(() => {
      const existing = this.list(),
        all = [...existing, ...backup.versions];
      const seen = new Set<string>();
      for (const v of backup.versions) {
        if (seen.has(v.id)) throw new Error("Doppelte Versions-ID.");
        seen.add(v.id);
        verifyPayload(v);
        this.validateReferences(v, all);
      }
      // Each imported entity must remain a contiguous immutable sequence.
      for (const entity of new Set(all.map((v) => v.entityId))) {
        const unique = new Map<string, Version>();
        for (const v of all.filter((v) => v.entityId === entity)) {
          const old = unique.get(v.id);
          if (old && canonical(old) !== canonical(v))
            throw new Error("Versionskonflikt.");
          unique.set(v.id, v);
        }
        const seq = [...unique.values()].sort((a, b) => a.version - b.version);
        if (
          seq.some(
            (v, i) =>
              v.version !== i + 1 ||
              v.kind !== seq[0].kind ||
              v.projectId !== seq[0].projectId,
          )
        )
          throw new Error("Versionsfolge ungültig.");
      }
      let count = 0;
      for (const v of backup.versions) {
        const old = existing.find((r) => r.id === v.id);
        if (old) {
          if (canonical(old) !== canonical(v))
            throw new Error("Versionskonflikt.");
        } else {
          this.db.insert(versions).values(v).run();
          count++;
        }
      }
      return count;
    });
  }
  event(stream: string, type: string, payload: unknown): Event {
    idSchema.parse(stream);
    idSchema.parse(type);
    const event = {
      id: uid(),
      stream,
      type,
      createdAt: new Date().toISOString(),
      payload,
      hash: objectHash(payload),
    };
    this.sqlite
      .prepare(
        "INSERT INTO events(id,stream,type,created_at,payload,hash) VALUES(?,?,?,?,?,?)",
      )
      .run(
        event.id,
        stream,
        type,
        event.createdAt,
        canonical(payload),
        event.hash,
      );
    return event;
  }
  events(stream?: string): Event[] {
    const rows = (
      stream
        ? this.sqlite
            .prepare("SELECT * FROM events WHERE stream=? ORDER BY rowid")
            .all(idSchema.parse(stream))
        : this.sqlite.prepare("SELECT * FROM events ORDER BY rowid").all()
    ) as any[];
    return rows.map((r) => {
      const p = JSON.parse(r.payload);
      if (objectHash(p) !== r.hash) throw new Error("Event checksum mismatch");
      return {
        id: r.id,
        stream: r.stream,
        type: r.type,
        createdAt: r.created_at,
        payload: p,
        hash: r.hash,
      };
    });
  }
  async backup() {
    const id = uid();
    const path = resolve(root, "artifacts/backups", `${id}.sqlite`);
    mkdirSync(dirname(path), { recursive: true });
    await this.sqlite.backup(path);
    return id;
  }
  resolveSource(
    projectId: string,
    refs: { context: string; requirement: string; instructions: string[] },
  ): Source {
    const take = (id: string, kind: Kind) => {
      const v = this.get(id);
      if (v.kind !== kind || v.projectId !== projectId)
        throw new Error("Falsche Inhaltsreferenz.");
      return v.payload;
    };
    return {
      context: payloadSchemas.context.parse(take(refs.context, "context")),
      requirement: payloadSchemas.requirement.parse(
        take(refs.requirement, "requirement"),
      ),
      instructions: refs.instructions.map((id) =>
        payloadSchemas.instruction.parse(take(id, "instruction")),
      ),
    };
  }
  savePrompt(
    projectId: string,
    refs: { context: string; requirement: string; instructions: string[] },
    tags: string[] = [],
    entityId?: string,
  ) {
    const source = this.resolveSource(projectId, refs),
      resolved = renderStructured(source);
    return this.append(
      "prompt",
      projectId,
      {
        source,
        refs,
        resolved,
        textHash: sha256(resolved),
        renderer: "sections-v1",
        tags,
      },
      entityId,
    );
  }
  savePair(promptId: string, a?: string, system = "") {
    const p = this.get(promptId);
    if (p.kind !== "prompt") throw new Error("Prompt erforderlich.");
    const data = payloadSchemas.prompt.parse(p.payload),
      pair = makePair(data.source, data.refs, system);
    if (data.renderer !== "sections-v1")
      throw new Error(
        "Produktprompts benötigen eine getrennte wissenschaftliche Paarvorbereitung.",
      );
    if (a !== undefined) {
      pair.a = a;
      pair.aHash = sha256(a);
    }
    return this.append("pair", p.projectId, pair);
  }
}
