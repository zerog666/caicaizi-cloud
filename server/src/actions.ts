// 文件管理系统 — cloud-drive-style file manager.
// Structured metadata lives in ctx.db (nodes); file bytes live in ctx.blobs.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, eq, inArray, lt } from "drizzle-orm";
import * as schema from "./schema";

type NodeRow = typeof schema.nodes.$inferSelect;

/** Collaborator access level: 全读写 / 只读 / 关闭（不可见）. */
type CollabAccess = "write" | "read" | "none";
const collabAccessField = z.enum(["write", "read", "none"]);

const nodeShape = z.object({
  id: z.number(),
  name: z.string(),
  kind: z.enum(["folder", "file"]),
  parentId: z.number().nullable(),
  mimeType: z.string(),
  size: z.number(),
  note: z.string(),
  starred: z.boolean(),
  trashed: z.boolean(),
  /** Per-item override; null inherits from ancestor folder / global. */
  collabAccess: collabAccessField.nullable(),
  /** Access collaborators effectively have on this item. */
  effectiveCollabAccess: collabAccessField,
  createdAt: z.string(),
  modifiedAt: z.string(),
  accessedAt: z.string().nullable(),
});

function toNode(
  row: NodeRow,
  effectiveCollabAccess: CollabAccess,
  parentId: number | null = row.parentId,
): z.infer<typeof nodeShape> {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    parentId,
    mimeType: row.mimeType,
    size: row.size,
    note: row.note,
    starred: row.starred === 1,
    trashed: row.trashed === 1,
    collabAccess: row.collabAccess,
    effectiveCollabAccess,
    createdAt: row.createdAt.toISOString(),
    modifiedAt: row.modifiedAt.toISOString(),
    accessedAt: row.accessedAt ? row.accessedAt.toISOString() : null,
  };
}

async function allNodes(ctx: Ctx): Promise<NodeRow[]> {
  return ctx.db<typeof schema>().select().from(schema.nodes);
}

/* ---------------- collaborator permissions ----------------
 * The owner (ctx.viewer.isOwner) always has full access. Everyone else —
 * a connection using the page, a connection's Muse, the owner's Muse acting
 * for a connection, share-link guests — is a collaborator governed by:
 *   per-item override ?? nearest ancestor folder's override ?? global.
 * "write" = view/download/modify, "read" = view/download only,
 * "none" = invisible (a separately opened descendant still shows).
 */
function isOwner(ctx: Ctx): boolean {
  // Only a verified owner viewer counts. Collaborators, share-link guests,
  // the owner's Muse acting for a connection, and callers with no viewer
  // at all are all restricted to their collaborator access level.
  return ctx.viewer?.isOwner === true;
}

async function globalCollabAccess(ctx: Ctx): Promise<CollabAccess> {
  const [row] = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.collabSettings)
    .where(eq(schema.collabSettings.id, 1));
  return row?.globalAccess ?? "write";
}

/** Effective collaborator access for every row, keyed by node id. */
function effectiveAccessMap(rows: NodeRow[], global: CollabAccess): Map<number, CollabAccess> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const cache = new Map<number, CollabAccess>();
  const resolve = (row: NodeRow, seen: Set<number>): CollabAccess => {
    const cached = cache.get(row.id);
    if (cached) return cached;
    let access: CollabAccess;
    if (row.collabAccess) {
      access = row.collabAccess;
    } else {
      const parent = row.parentId ? byId.get(row.parentId) : undefined;
      access = parent && !seen.has(parent.id) ? resolve(parent, new Set(seen).add(row.id)) : global;
    }
    cache.set(row.id, access);
    return access;
  };
  for (const row of rows) resolve(row, new Set());
  return cache;
}

interface AccessContext {
  owner: boolean;
  global: CollabAccess;
  rows: NodeRow[];
  effective: Map<number, CollabAccess>;
}

async function accessContext(ctx: Ctx): Promise<AccessContext> {
  const [rows, global] = await Promise.all([allNodes(ctx), globalCollabAccess(ctx)]);
  return { owner: isOwner(ctx), global, rows, effective: effectiveAccessMap(rows, global) };
}

function requireOwner(ctx: Ctx): void {
  if (!isOwner(ctx)) throw new Error("只有云盘主人可以设置协作者权限。");
}

/** Collaborators need "write" on the item itself to modify it. */
function requireWrite(access: AccessContext, row: NodeRow): void {
  if (access.owner) return;
  const level = access.effective.get(row.id) ?? access.global;
  if (level === "none") throw new Error("文件不存在，可能已被删除。");
  if (level !== "write") throw new Error("协作者权限为只读，不能修改这个项目。");
}

/** Creating / moving into a folder needs "write" on that folder (or global at root). */
function requireWriteInFolder(access: AccessContext, parentId: number | null): void {
  if (access.owner) return;
  if (parentId === null) {
    if (access.global !== "write") throw new Error("协作者权限不是全读写，不能在这里新建或移动项目。");
    return;
  }
  const parent = access.rows.find((r) => r.id === parentId);
  if (!parent || parent.kind !== "folder") throw new Error("目标文件夹不存在。");
  requireWrite(access, parent);
}

/** Serialize a freshly written row with its current effective access. */
async function toNodeOut(ctx: Ctx, row: NodeRow): Promise<z.infer<typeof nodeShape>> {
  const access = await accessContext(ctx);
  return toNode(row, access.effective.get(row.id) ?? access.global);
}

/** id plus every descendant id. */
function subtreeIds(rows: NodeRow[], rootId: number): number[] {
  const ids = [rootId];
  for (let i = 0; i < ids.length; i++) {
    for (const row of rows) {
      if (row.parentId === ids[i] && !ids.includes(row.id)) ids.push(row.id);
    }
  }
  return ids;
}

async function requireNode(ctx: Ctx, id: number): Promise<NodeRow> {
  const [row] = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.nodes)
    .where(eq(schema.nodes.id, id));
  if (!row) throw new Error("文件不存在，可能已被删除。");
  return row;
}

/**
 * "name", "name (1)", "name (2)"… like Drive does on collisions.
 * For collaborators, items closed to them ("none") do not count as taken:
 * otherwise a " (1)" suffix would reveal that a hidden item with the
 * guessed name exists. (Rows just created/moved in the same batch have no
 * entry in the effective map yet and do count — the caller knows them.)
 */
function uniqueName(
  access: AccessContext,
  rows: NodeRow[],
  parentId: number | null,
  name: string,
  excludeId?: number,
): string {
  const taken = new Set(
    rows
      .filter(
        (r) =>
          r.parentId === parentId &&
          r.trashed === 0 &&
          r.id !== excludeId &&
          (access.owner || access.effective.get(r.id) !== "none"),
      )
      .map((r) => r.name),
  );
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 1; ; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Uploads carry a caller-claimed MIME type. Only inert types that the
 * preview actually renders keep theirs; active content (HTML, SVG,
 * XHTML, scripts, …) and everything else is stored as
 * application/octet-stream, in both the blob content type and the node's
 * mimeType, so downloading it can never serve it inline as a page.
 * HTML/SVG files still preview in the client (textarea / <img>) by
 * extension, which cannot execute their scripts.
 */
/**
 * Inert types inferred from the file extension when the uploader sent no
 * usable MIME type (desktop browsers / drag-and-drop often send "" or
 * application/octet-stream for e.g. .mp4). Without this the blob is stored
 * as octet-stream and, served with nosniff, a <video> element refuses to
 * play it. Active types (html/svg/…) are deliberately absent.
 */
const EXT_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  flac: "audio/flac",
  ogg: "audio/ogg",
  aac: "audio/aac",
  opus: "audio/opus",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  heic: "image/heic",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
};

function safeMimeType(raw: string, name = ""): string {
  const mime = (raw.split(";")[0] ?? "").trim().toLowerCase();
  if (
    /^image\/(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff|x-icon|vnd\.microsoft\.icon)$/.test(mime)
  ) {
    return mime;
  }
  if (/^(video|audio)\/[a-z0-9][a-z0-9.+-]*$/.test(mime)) return mime;
  if (["application/pdf", "text/plain", "text/markdown", "text/csv"].includes(mime)) return mime;
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  return EXT_MIME[ext] ?? "application/octet-stream";
}

const nameField = z.string().trim().min(1, "名称不能为空").max(255, "名称太长了");
const parentField = z.number().int().positive().nullable();

/* ---------------- chunked (background) uploads ----------------
 * The transfer queue uploads in 512 KB slices so progress is real and a
 * transfer can be cancelled between slices. Slices wait in upload_chunks
 * until finishUpload assembles them; the session row pins the name,
 * target folder and size at begin time, so later calls cannot redirect
 * the file somewhere the caller has no write access to.
 */
const MAX_CHUNKED_UPLOAD = 25 * 1024 * 1024;
const MAX_CHUNK_BYTES = 512 * 1024;
const MAX_CHUNKS = Math.ceil(MAX_CHUNKED_UPLOAD / MAX_CHUNK_BYTES);
const uploadIdField = z.string().uuid();

type UploadSessionRow = typeof schema.uploadSessions.$inferSelect;

async function requireUploadSession(ctx: Ctx, uploadId: string): Promise<UploadSessionRow> {
  const [row] = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.uploadSessions)
    .where(eq(schema.uploadSessions.id, uploadId));
  if (!row) throw new Error("上传会话不存在，可能已过期，请重试。");
  return row;
}

async function dropUploadSession(ctx: Ctx, uploadId: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.delete(schema.uploadChunks).where(eq(schema.uploadChunks.uploadId, uploadId));
  await db.delete(schema.uploadSessions).where(eq(schema.uploadSessions.id, uploadId));
}

/** Sweep sessions abandoned mid-transfer (tab closed, cancel lost, …). */
async function sweepStaleUploads(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const stale = await db
    .select({ id: schema.uploadSessions.id })
    .from(schema.uploadSessions)
    .where(lt(schema.uploadSessions.createdAt, cutoff));
  if (stale.length === 0) return;
  const ids = stale.map((s) => s.id);
  await db.delete(schema.uploadChunks).where(inArray(schema.uploadChunks.uploadId, ids));
  await db.delete(schema.uploadSessions).where(inArray(schema.uploadSessions.id, ids));
}

export const Actions = {
  listNodes: defineAction({
    description: "列出云盘中的文件和文件夹（含回收站）及已用存储空间；协作者只能看到对自己开放的项目。",
    request: z.object({}),
    response: z.object({
      nodes: z.array(nodeShape),
      storageUsed: z.number(),
      isOwner: z.boolean(),
      /** Global collaborator access; null for collaborators themselves. */
      globalCollabAccess: collabAccessField.nullable(),
      /** Effective collaborator access at the root, for create/upload gating. */
      rootCollabAccess: collabAccessField,
    }),
    async handler(ctx) {
      const access = await accessContext(ctx);
      const byId = new Map(access.rows.map((r) => [r.id, r]));
      // Collaborators never receive "none" items. A separately opened item
      // inside a closed folder is re-parented to its nearest visible
      // ancestor (or root) so the closed folder's name stays hidden.
      const visible = access.rows.filter(
        (r) => access.owner || access.effective.get(r.id) !== "none",
      );
      const visibleIds = new Set(visible.map((r) => r.id));
      const shownParent = (row: NodeRow): number | null => {
        if (access.owner) return row.parentId;
        let cur = row.parentId ? byId.get(row.parentId) : undefined;
        const seen = new Set<number>();
        while (cur && !visibleIds.has(cur.id) && !seen.has(cur.id)) {
          seen.add(cur.id);
          cur = cur.parentId ? byId.get(cur.parentId) : undefined;
        }
        return cur && visibleIds.has(cur.id) ? cur.id : null;
      };
      const seen = new Set<string>();
      let storageUsed = 0;
      for (const row of visible) {
        if (row.kind === "file" && row.blobKey && !seen.has(row.blobKey)) {
          seen.add(row.blobKey);
          storageUsed += row.size;
        }
      }
      return {
        nodes: visible.map((r) =>
          toNode(r, access.effective.get(r.id) ?? access.global, shownParent(r)),
        ),
        storageUsed,
        isOwner: access.owner,
        globalCollabAccess: access.owner ? access.global : null,
        rootCollabAccess: access.global,
      };
    },
  }),

  setGlobalCollabAccess: defineAction({
    description: "设置协作者全局权限：全读写、只读或关闭（单独设置的项目除外）。仅主人可用。",
    request: z.object({ access: collabAccessField }),
    response: z.object({ ok: z.boolean(), globalCollabAccess: collabAccessField }),
    async handler(ctx, args) {
      requireOwner(ctx);
      await ctx
        .db<typeof schema>()
        .insert(schema.collabSettings)
        .values({ id: 1, globalAccess: args.access })
        .onConflictDoUpdate({
          target: schema.collabSettings.id,
          set: { globalAccess: args.access },
        });
      ctx.invalidateQueries();
      return { ok: true, globalCollabAccess: args.access };
    },
  }),

  setNodeCollabAccess: defineAction({
    description: "单独设置某个文件/文件夹的协作者权限（全读写/只读/关闭），或传 null 恢复跟随上级/全局。仅主人可用。",
    request: z.object({
      id: z.number().int().positive(),
      access: collabAccessField.nullable(),
    }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      requireOwner(ctx);
      await requireNode(ctx, args.id);
      const [updated] = await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ collabAccess: args.access })
        .where(eq(schema.nodes.id, args.id))
        .returning();
      if (!updated) throw new Error("设置协作者权限失败。");
      const access = await accessContext(ctx);
      ctx.invalidateQueries();
      return { node: toNode(updated, access.effective.get(updated.id) ?? access.global) };
    },
  }),

  createFolder: defineAction({
    description: "在指定文件夹（或根目录）下新建一个文件夹。",
    request: z.object({ name: nameField, parentId: parentField }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const access = await accessContext(ctx);
      requireWriteInFolder(access, args.parentId);
      const rows = access.rows;
      const name = uniqueName(access, rows, args.parentId, args.name);
      const [inserted] = await db
        .insert(schema.nodes)
        .values({ name, kind: "folder", parentId: args.parentId })
        .returning();
      if (!inserted) throw new Error("新建文件夹失败。");
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, inserted) };
    },
  }),

  createTextFile: defineAction({
    description: "新建一个可在线编辑的文本文件。",
    request: z.object({
      name: nameField,
      parentId: parentField,
      content: z.string().max(2_000_000).default(""),
    }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const access = await accessContext(ctx);
      requireWriteInFolder(access, args.parentId);
      const rows = access.rows;
      const name = uniqueName(access, rows, args.parentId, args.name);
      const blobKey = `files/${crypto.randomUUID()}`;
      const bytes = new TextEncoder().encode(args.content);
      await ctx.blobs.put(blobKey, bytes, { contentType: "text/plain; charset=utf-8" });
      const [inserted] = await db
        .insert(schema.nodes)
        .values({
          name,
          kind: "file",
          parentId: args.parentId,
          blobKey,
          mimeType: "text/plain",
          size: bytes.byteLength,
        })
        .returning();
      if (!inserted) throw new Error("新建文件失败。");
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, inserted) };
    },
  }),

  uploadFile: defineAction({
    description: "上传一个文件（base64）到指定文件夹（或根目录）。",
    request: z.object({
      name: nameField,
      parentId: parentField,
      mimeType: z.string().max(200).default(""),
      dataBase64: z.string().min(1),
    }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const access = await accessContext(ctx);
      requireWriteInFolder(access, args.parentId);
      const bytes = Uint8Array.from(atob(args.dataBase64), (c) => c.charCodeAt(0));
      const rows = access.rows;
      const name = uniqueName(access, rows, args.parentId, args.name);
      const mimeType = safeMimeType(args.mimeType, args.name);
      const blobKey = `files/${crypto.randomUUID()}`;
      await ctx.blobs.put(blobKey, bytes, {
        contentType: mimeType.startsWith("text/") ? `${mimeType}; charset=utf-8` : mimeType,
      });
      const [inserted] = await db
        .insert(schema.nodes)
        .values({
          name,
          kind: "file",
          parentId: args.parentId,
          blobKey,
          mimeType,
          size: bytes.byteLength,
        })
        .returning();
      if (!inserted) throw new Error("上传失败。");
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, inserted) };
    },
  }),

  beginUpload: defineAction({
    description: "开始一个分片上传（后台传输用），返回上传会话 id，之后逐片调用 uploadChunk、最后 finishUpload。",
    request: z.object({
      name: nameField,
      parentId: parentField,
      mimeType: z.string().max(200).default(""),
      size: z.number().int().min(0).max(MAX_CHUNKED_UPLOAD, "文件超过 25 MB 上限"),
      chunkCount: z.number().int().min(1).max(MAX_CHUNKS),
    }),
    response: z.object({ uploadId: z.string() }),
    async handler(ctx, args) {
      const access = await accessContext(ctx);
      requireWriteInFolder(access, args.parentId);
      await sweepStaleUploads(ctx);
      const uploadId = crypto.randomUUID();
      await ctx.db<typeof schema>().insert(schema.uploadSessions).values({
        id: uploadId,
        name: args.name,
        parentId: args.parentId,
        mimeType: args.mimeType,
        size: args.size,
        chunkCount: args.chunkCount,
      });
      return { uploadId };
    },
  }),

  uploadChunk: defineAction({
    description: "上传一个文件分片（base64，最大 512 KB）；同一分片重复发送会覆盖，可安全重试。",
    request: z.object({
      uploadId: uploadIdField,
      index: z.number().int().min(0).max(MAX_CHUNKS - 1),
      // 512 KB raw -> 699052 base64 chars.
      dataBase64: z.string().max(699_052),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const session = await requireUploadSession(ctx, args.uploadId);
      if (args.index >= session.chunkCount) throw new Error("分片序号超出范围。");
      // Permission is re-checked per chunk: revoking write access stops a
      // transfer already in flight, not just the next one.
      requireWriteInFolder(await accessContext(ctx), session.parentId);
      const bytes = Uint8Array.from(atob(args.dataBase64), (c) => c.charCodeAt(0));
      if (bytes.byteLength > MAX_CHUNK_BYTES) throw new Error("分片太大了。");
      await ctx
        .db<typeof schema>()
        .insert(schema.uploadChunks)
        .values({ uploadId: args.uploadId, idx: args.index, data: args.dataBase64 })
        .onConflictDoUpdate({
          target: [schema.uploadChunks.uploadId, schema.uploadChunks.idx],
          set: { data: args.dataBase64 },
        });
      return { ok: true };
    },
  }),

  finishUpload: defineAction({
    description: "分片全部传完后组装成文件存入云盘，返回新建的文件节点。",
    request: z.object({ uploadId: uploadIdField }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const session = await requireUploadSession(ctx, args.uploadId);
      const access = await accessContext(ctx);
      requireWriteInFolder(access, session.parentId);
      const chunks = await db
        .select()
        .from(schema.uploadChunks)
        .where(eq(schema.uploadChunks.uploadId, args.uploadId))
        .orderBy(asc(schema.uploadChunks.idx));
      if (
        chunks.length !== session.chunkCount ||
        chunks.some((c, i) => c.idx !== i)
      ) {
        throw new Error("分片不完整，请重试上传。");
      }
      const parts = chunks.map((c) => Uint8Array.from(atob(c.data), (ch) => ch.charCodeAt(0)));
      const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
      if (total !== session.size) throw new Error("文件大小对不上，请重试上传。");
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) {
        bytes.set(part, offset);
        offset += part.byteLength;
      }
      const name = uniqueName(access, access.rows, session.parentId, session.name);
      const mimeType = safeMimeType(session.mimeType, session.name);
      const blobKey = `files/${crypto.randomUUID()}`;
      await ctx.blobs.put(blobKey, bytes, {
        contentType: mimeType.startsWith("text/") ? `${mimeType}; charset=utf-8` : mimeType,
      });
      const [inserted] = await db
        .insert(schema.nodes)
        .values({
          name,
          kind: "file",
          parentId: session.parentId,
          blobKey,
          mimeType,
          size: total,
        })
        .returning();
      if (!inserted) throw new Error("上传失败。");
      await dropUploadSession(ctx, args.uploadId);
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, inserted) };
    },
  }),

  abortUpload: defineAction({
    description: "取消一个分片上传，清理已传的分片。",
    request: z.object({ uploadId: uploadIdField }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      // Possession of the unguessable session id is enough to clean up,
      // even if write access was revoked mid-transfer.
      await dropUploadSession(ctx, args.uploadId);
      return { ok: true };
    },
  }),

  updateTextFile: defineAction({
    description: "保存文本文件的新内容。",
    request: z.object({ id: z.number().int().positive(), content: z.string().max(2_000_000) }),
    response: z.object({ ok: z.boolean(), size: z.number() }),
    async handler(ctx, args) {
      const row = await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      requireWrite(access, row);
      if (row.kind !== "file" || !row.blobKey) throw new Error("这个文件不能在线编辑。");
      const bytes = new TextEncoder().encode(args.content);
      // Copies share a blobKey; never overwrite a shared blob in place, or
      // editing one copy would alter another copy the editor may not even
      // be allowed to see. Write to a fresh blob for this node instead.
      const shared = access.rows.some((r) => r.id !== row.id && r.blobKey === row.blobKey);
      const blobKey = shared ? `files/${crypto.randomUUID()}` : row.blobKey;
      await ctx.blobs.put(blobKey, bytes, { contentType: "text/plain; charset=utf-8" });
      await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ blobKey, size: bytes.byteLength, modifiedAt: new Date() })
        .where(eq(schema.nodes.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, size: bytes.byteLength };
    },
  }),

  renameNode: defineAction({
    description: "重命名一个文件或文件夹。",
    request: z.object({ id: z.number().int().positive(), name: nameField }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      requireWrite(access, row);
      const rows = access.rows;
      const name = uniqueName(access, rows, row.parentId, args.name, row.id);
      const [updated] = await db
        .update(schema.nodes)
        .set({ name, modifiedAt: new Date() })
        .where(eq(schema.nodes.id, args.id))
        .returning();
      if (!updated) throw new Error("重命名失败。");
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, updated) };
    },
  }),

  batchRename: defineAction({
    description: "批量重命名多个文件或文件夹；任一新名称与同目录现有项目重名时整批不执行。",
    request: z.object({
      items: z
        .array(z.object({ id: z.number().int().positive(), name: nameField }))
        .min(1)
        .max(500),
    }),
    response: z.object({ ok: z.boolean(), renamed: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const access = await accessContext(ctx);
      const rows = access.rows;
      const byId = new Map(rows.map((r) => [r.id, r]));
      const batchIds = new Set(args.items.map((i) => i.id));
      if (batchIds.size !== args.items.length) throw new Error("批量重命名列表中有重复项目。");
      // Validate everything before writing anything.
      const finalNames = new Map<string, number>();
      for (const item of args.items) {
        const row = byId.get(item.id);
        if (!row) throw new Error("有项目不存在，可能已被删除。");
        requireWrite(access, row);
        if (row.trashed === 1) throw new Error(`“${row.name}”在回收站中，不能重命名。`);
        const key = `${row.parentId ?? "root"}\u0000${item.name}`;
        if (finalNames.has(key)) throw new Error(`新名称“${item.name}”在所选项目中重复。`);
        finalNames.set(key, item.id);
        // Items closed to collaborators don't clash: reporting one would
        // confirm a hidden item's exact name.
        const clash = rows.find(
          (r) =>
            !batchIds.has(r.id) &&
            r.trashed === 0 &&
            r.parentId === row.parentId &&
            r.name === item.name &&
            (access.owner || access.effective.get(r.id) !== "none"),
        );
        if (clash) throw new Error(`名称“${item.name}”已被同目录下的项目占用。`);
      }
      const now = new Date();
      let renamed = 0;
      for (const item of args.items) {
        const row = byId.get(item.id);
        if (!row || row.name === item.name) continue;
        await db
          .update(schema.nodes)
          .set({ name: item.name, modifiedAt: now })
          .where(eq(schema.nodes.id, item.id));
        renamed++;
      }
      ctx.invalidateQueries();
      return { ok: true, renamed };
    },
  }),

  setNote: defineAction({
    description: "保存文件或文件夹的备注，备注可被搜索。",
    request: z.object({
      id: z.number().int().positive(),
      note: z.string().trim().max(500, "备注太长了，最多 500 字"),
    }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const row = await requireNode(ctx, args.id);
      requireWrite(await accessContext(ctx), row);
      const [updated] = await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ note: args.note, modifiedAt: new Date() })
        .where(eq(schema.nodes.id, args.id))
        .returning();
      if (!updated) throw new Error("保存备注失败。");
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, updated) };
    },
  }),

  moveNode: defineAction({
    description: "把文件或文件夹移动到另一个文件夹（或根目录）。",
    request: z.object({ id: z.number().int().positive(), parentId: parentField }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      const rows = access.rows;
      // Moving a folder moves everything inside it, hidden items included.
      for (const id of subtreeIds(rows, row.id)) {
        const item = rows.find((r) => r.id === id);
        if (item) requireWrite(access, item);
      }
      requireWriteInFolder(access, args.parentId);
      if (args.parentId !== null) {
        if (subtreeIds(rows, row.id).includes(args.parentId)) {
          throw new Error("不能把文件夹移动到它自己里面。");
        }
        const target = rows.find((r) => r.id === args.parentId);
        if (!target || target.kind !== "folder") throw new Error("目标文件夹不存在。");
      }
      const name = uniqueName(access, rows, args.parentId, row.name, row.id);
      const [updated] = await db
        .update(schema.nodes)
        .set({ parentId: args.parentId, name, modifiedAt: new Date() })
        .where(eq(schema.nodes.id, args.id))
        .returning();
      if (!updated) throw new Error("移动失败。");
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, updated) };
    },
  }),

  makeCopy: defineAction({
    description: "为一个文件制作副本（名称加“的副本”后缀）。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      requireWrite(access, row);
      if (row.kind !== "file") throw new Error("文件夹不能直接制作副本。");
      // The copy lands in the same folder: planting a new item there needs
      // write access on that folder too, not just on the source file (a
      // separately opened file inside a read-only/closed folder must not
      // let collaborators add content to that folder).
      requireWriteInFolder(access, row.parentId);
      const rows = access.rows;
      const dot = row.name.lastIndexOf(".");
      const copyName =
        dot > 0 ? `${row.name.slice(0, dot)} 的副本${row.name.slice(dot)}` : `${row.name} 的副本`;
      const name = uniqueName(access, rows, row.parentId, copyName);
      const [inserted] = await db
        .insert(schema.nodes)
        .values({
          name,
          kind: "file",
          parentId: row.parentId,
          blobKey: row.blobKey,
          mimeType: row.mimeType,
          size: row.size,
          note: row.note,
          collabAccess: row.collabAccess,
        })
        .returning();
      if (!inserted) throw new Error("制作副本失败。");
      ctx.invalidateQueries();
      return { node: await toNodeOut(ctx, inserted) };
    },
  }),

  batchMove: defineAction({
    description: "把多个文件/文件夹批量移动到目标文件夹（或根目录）；任一项目无全读写权限时整批不执行。",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(500),
      parentId: parentField,
    }),
    response: z.object({ ok: z.boolean(), moved: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const access = await accessContext(ctx);
      const rows = access.rows;
      const byId = new Map(rows.map((r) => [r.id, r]));
      const uniqueIds = [...new Set(args.ids)];
      // Drop items already carried along by a selected ancestor folder.
      const topIds = uniqueIds.filter(
        (id) => !uniqueIds.some((other) => other !== id && subtreeIds(rows, other).includes(id)),
      );
      requireWriteInFolder(access, args.parentId);
      for (const id of topIds) {
        const row = byId.get(id);
        if (!row) throw new Error("有项目不存在，可能已被删除。");
        // Permission first: a name-bearing error must never reveal an item
        // that is closed to collaborators.
        for (const subId of subtreeIds(rows, id)) {
          const item = byId.get(subId);
          if (item) requireWrite(access, item);
        }
        if (row.trashed === 1) throw new Error(`“${row.name}”在回收站中，不能移动。`);
        if (args.parentId !== null && subtreeIds(rows, id).includes(args.parentId)) {
          throw new Error("不能把文件夹移动到它自己里面。");
        }
      }
      // Resolve name collisions against the target folder, including
      // items moved earlier in this batch.
      const working = rows.map((r) => ({ ...r }));
      const now = new Date();
      let moved = 0;
      for (const id of topIds) {
        const row = working.find((r) => r.id === id);
        if (!row || row.parentId === args.parentId) continue;
        const name = uniqueName(access, working, args.parentId, row.name, row.id);
        await db
          .update(schema.nodes)
          .set({ parentId: args.parentId, name, modifiedAt: now })
          .where(eq(schema.nodes.id, id));
        row.parentId = args.parentId;
        row.name = name;
        moved++;
      }
      ctx.invalidateQueries();
      return { ok: true, moved };
    },
  }),

  batchCopy: defineAction({
    description: "把多个文件/文件夹批量复制到目标文件夹（或根目录），文件夹连同内容一起复制；任一项目无全读写权限时整批不执行。",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(500),
      parentId: parentField,
    }),
    response: z.object({ ok: z.boolean(), copied: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const access = await accessContext(ctx);
      const rows = access.rows;
      const byId = new Map(rows.map((r) => [r.id, r]));
      const uniqueIds = [...new Set(args.ids)];
      const topIds = uniqueIds.filter(
        (id) => !uniqueIds.some((other) => other !== id && subtreeIds(rows, other).includes(id)),
      );
      requireWriteInFolder(access, args.parentId);
      for (const id of topIds) {
        const row = byId.get(id);
        if (!row) throw new Error("有项目不存在，可能已被删除。");
        // Permission first: a name-bearing error must never reveal an item
        // that is closed to collaborators.
        for (const subId of subtreeIds(rows, id)) {
          const item = byId.get(subId);
          if (item) requireWrite(access, item);
        }
        if (row.trashed === 1) throw new Error(`“${row.name}”在回收站中，不能复制。`);
        if (args.parentId !== null && subtreeIds(rows, id).includes(args.parentId)) {
          throw new Error("不能把文件夹复制到它自己里面。");
        }
      }
      const working = rows.map((r) => ({ ...r }));
      const copyTree = async (row: NodeRow, parentId: number | null, name: string): Promise<void> => {
        const [inserted] = await db
          .insert(schema.nodes)
          .values({
            name,
            kind: row.kind,
            parentId,
            blobKey: row.blobKey,
            mimeType: row.mimeType,
            size: row.size,
            note: row.note,
            starred: row.starred,
            collabAccess: row.collabAccess,
          })
          .returning();
        if (!inserted) throw new Error("复制失败。");
        working.push(inserted);
        if (row.kind === "folder") {
          for (const child of rows.filter((r) => r.parentId === row.id && r.trashed === 0)) {
            await copyTree(child, inserted.id, child.name);
          }
        }
      };
      let copied = 0;
      for (const id of topIds) {
        const row = byId.get(id);
        if (!row) continue;
        await copyTree(row, args.parentId, uniqueName(access, working, args.parentId, row.name));
        copied++;
      }
      ctx.invalidateQueries();
      return { ok: true, copied };
    },
  }),

  setStarred: defineAction({
    description: "给文件或文件夹加星标或取消星标。",
    request: z.object({ id: z.number().int().positive(), starred: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await requireNode(ctx, args.id);
      requireWrite(await accessContext(ctx), row);
      await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ starred: args.starred ? 1 : 0 })
        .where(eq(schema.nodes.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  trashNode: defineAction({
    description: "把文件或文件夹（连同其内容）移至回收站。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      const rows = access.rows;
      for (const id of subtreeIds(rows, args.id)) {
        const item = rows.find((r) => r.id === id);
        if (item) requireWrite(access, item);
      }
      await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ trashed: 1, modifiedAt: new Date() })
        .where(inArray(schema.nodes.id, subtreeIds(rows, args.id)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  restoreNode: defineAction({
    description: "从回收站还原文件或文件夹；原位置已不存在时还原到根目录。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      const rows = access.rows;
      for (const id of subtreeIds(rows, args.id)) {
        const item = rows.find((r) => r.id === id);
        if (item) requireWrite(access, item);
      }
      const parent = row.parentId ? rows.find((r) => r.id === row.parentId) : undefined;
      const parentId = parent && parent.trashed === 0 ? row.parentId : null;
      requireWriteInFolder(access, parentId);
      await db
        .update(schema.nodes)
        .set({ trashed: 0, modifiedAt: new Date() })
        .where(inArray(schema.nodes.id, subtreeIds(rows, args.id)));
      if (parentId !== row.parentId) {
        await db
          .update(schema.nodes)
          .set({ parentId })
          .where(eq(schema.nodes.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteNode: defineAction({
    description: "永久删除文件或文件夹（连同其内容），无法恢复。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      const rows = access.rows;
      const ids = subtreeIds(rows, args.id);
      for (const id of ids) {
        const item = rows.find((r) => r.id === id);
        if (item) requireWrite(access, item);
      }
      const doomed = rows.filter((r) => ids.includes(r.id));
      const survivors = rows.filter((r) => !ids.includes(r.id));
      const survivorKeys = new Set(survivors.map((r) => r.blobKey).filter(Boolean));
      await ctx.db<typeof schema>().delete(schema.nodes).where(inArray(schema.nodes.id, ids));
      for (const row of doomed) {
        if (row.blobKey && !survivorKeys.has(row.blobKey)) {
          await ctx.blobs.delete(row.blobKey).catch(() => undefined);
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  emptyTrash: defineAction({
    description: "清空回收站，永久删除其中全部内容。",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), deleted: z.number() }),
    async handler(ctx) {
      if (!isOwner(ctx)) throw new Error("只有云盘主人可以清空回收站。");
      const rows = await allNodes(ctx);
      const doomed = rows.filter((r) => r.trashed === 1);
      if (doomed.length === 0) return { ok: true, deleted: 0 };
      const survivorKeys = new Set(
        rows.filter((r) => r.trashed === 0).map((r) => r.blobKey).filter(Boolean),
      );
      await ctx
        .db<typeof schema>()
        .delete(schema.nodes)
        .where(inArray(schema.nodes.id, doomed.map((r) => r.id)));
      for (const row of doomed) {
        if (row.blobKey && !survivorKeys.has(row.blobKey)) {
          await ctx.blobs.delete(row.blobKey).catch(() => undefined);
        }
      }
      ctx.invalidateQueries();
      return { ok: true, deleted: doomed.length };
    },
  }),

  getFileUrl: defineAction({
    description: "获取文件的预览/下载地址，并记录最近访问时间（缩略图加载传 recordAccess=false，不算访问）。",
    request: z.object({
      id: z.number().int().positive(),
      recordAccess: z.boolean().optional(),
    }),
    response: z.object({ url: z.string(), contentType: z.string(), size: z.number() }),
    async handler(ctx, args) {
      const row = await requireNode(ctx, args.id);
      const access = await accessContext(ctx);
      const level = access.effective.get(row.id) ?? access.global;
      if (!access.owner && level === "none") throw new Error("文件不存在，可能已被删除。");
      if (row.kind !== "file" || !row.blobKey) throw new Error("这个项目没有可下载的内容。");
      const [url, meta] = await Promise.all([
        ctx.blobs.getUrl(row.blobKey),
        ctx.blobs.head(row.blobKey).catch(() => null),
      ]);
      if (args.recordAccess !== false && (access.owner || level === "write")) {
        await ctx
          .db<typeof schema>()
          .update(schema.nodes)
          .set({ accessedAt: new Date() })
          .where(eq(schema.nodes.id, args.id));
      }
      return {
        url,
        contentType: meta?.contentType ?? row.mimeType,
        size: meta?.sizeBytes ?? row.size,
      };
    },
  }),
} satisfies ActionsModule;
