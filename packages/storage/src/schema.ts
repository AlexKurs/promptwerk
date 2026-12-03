import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
export const versions = sqliteTable(
  "versions",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    entityId: text("entity_id").notNull(),
    projectId: text("project_id").notNull(),
    version: integer("version").notNull(),
    createdAt: text("created_at").notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [uniqueIndex("versions_entity_number").on(t.entityId, t.version)],
);
