import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const nodes = sqliteTable("nodes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["folder", "file"] }).notNull(),
  parentId: integer("parent_id"),
  blobKey: text("blob_key"),
  mimeType: text("mime_type").notNull().default(""),
  size: integer("size").notNull().default(0),
  note: text("note").notNull().default(""),
  starred: integer("starred").notNull().default(0),
  trashed: integer("trashed").notNull().default(0),
  // Per-item collaborator access override; null inherits from the nearest
  // ancestor folder, then the global setting.
  collabAccess: text("collab_access", { enum: ["write", "read", "none"] }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  modifiedAt: integer("modified_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  accessedAt: integer("accessed_at", { mode: "timestamp_ms" }),
});

/** Single-row global collaborator access setting (id = 1). */
export const collabSettings = sqliteTable("collab_settings", {
  id: integer("id").primaryKey(),
  globalAccess: text("global_access", { enum: ["write", "read", "none"] })
    .notNull()
    .default("write"),
});
