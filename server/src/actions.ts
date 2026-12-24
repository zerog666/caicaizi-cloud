// 文件管理系统 — cloud-drive-style file manager.
// Structured metadata lives in ctx.db (nodes); file bytes live in ctx.blobs.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

type NodeRow = typeof schema.nodes.$inferSelect;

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
  createdAt: z.string(),
  modifiedAt: z.string(),
  accessedAt: z.string().nullable(),
});

function toNode(row: NodeRow): z.infer<typeof nodeShape> {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    parentId: row.parentId,
    mimeType: row.mimeType,
    size: row.size,
    note: row.note,
    starred: row.starred === 1,
    trashed: row.trashed === 1,
    createdAt: row.createdAt.toISOString(),
    modifiedAt: row.modifiedAt.toISOString(),
    accessedAt: row.accessedAt ? row.accessedAt.toISOString() : null,
  };
}

async function allNodes(ctx: Ctx): Promise<NodeRow[]> {
  return ctx.db<typeof schema>().select().from(schema.nodes);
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

/** "name", "name (1)", "name (2)"… like Drive does on collisions. */
function uniqueName(rows: NodeRow[], parentId: number | null, name: string, excludeId?: number): string {
  const taken = new Set(
    rows
      .filter((r) => r.parentId === parentId && r.trashed === 0 && r.id !== excludeId)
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

const nameField = z.string().trim().min(1, "名称不能为空").max(255, "名称太长了");
const parentField = z.number().int().positive().nullable();

export const Actions = {
  listNodes: defineAction({
    description: "列出云盘中的全部文件和文件夹（含回收站），以及已用存储空间。",
    request: z.object({}),
    response: z.object({
      nodes: z.array(nodeShape),
      storageUsed: z.number(),
    }),
    async handler(ctx) {
      const rows = await allNodes(ctx);
      const seen = new Set<string>();
      let storageUsed = 0;
      for (const row of rows) {
        if (row.kind === "file" && row.blobKey && !seen.has(row.blobKey)) {
          seen.add(row.blobKey);
          storageUsed += row.size;
        }
      }
      return { nodes: rows.map(toNode), storageUsed };
    },
  }),

  createFolder: defineAction({
    description: "在指定文件夹（或根目录）下新建一个文件夹。",
    request: z.object({ name: nameField, parentId: parentField }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await allNodes(ctx);
      const name = uniqueName(rows, args.parentId, args.name);
      const [inserted] = await db
        .insert(schema.nodes)
        .values({ name, kind: "folder", parentId: args.parentId })
        .returning();
      if (!inserted) throw new Error("新建文件夹失败。");
      ctx.invalidateQueries();
      return { node: toNode(inserted) };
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
      const rows = await allNodes(ctx);
      const name = uniqueName(rows, args.parentId, args.name);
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
      return { node: toNode(inserted) };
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
      const bytes = Uint8Array.from(atob(args.dataBase64), (c) => c.charCodeAt(0));
      const rows = await allNodes(ctx);
      const name = uniqueName(rows, args.parentId, args.name);
      const blobKey = `files/${crypto.randomUUID()}`;
      await ctx.blobs.put(blobKey, bytes, {
        contentType: args.mimeType || "application/octet-stream",
      });
      const [inserted] = await db
        .insert(schema.nodes)
        .values({
          name,
          kind: "file",
          parentId: args.parentId,
          blobKey,
          mimeType: args.mimeType,
          size: bytes.byteLength,
        })
        .returning();
      if (!inserted) throw new Error("上传失败。");
      ctx.invalidateQueries();
      return { node: toNode(inserted) };
    },
  }),

  updateTextFile: defineAction({
    description: "保存文本文件的新内容。",
    request: z.object({ id: z.number().int().positive(), content: z.string().max(2_000_000) }),
    response: z.object({ ok: z.boolean(), size: z.number() }),
    async handler(ctx, args) {
      const row = await requireNode(ctx, args.id);
      if (row.kind !== "file" || !row.blobKey) throw new Error("这个文件不能在线编辑。");
      const bytes = new TextEncoder().encode(args.content);
      await ctx.blobs.put(row.blobKey, bytes, { contentType: "text/plain; charset=utf-8" });
      await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ size: bytes.byteLength, modifiedAt: new Date() })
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
      const rows = await allNodes(ctx);
      const name = uniqueName(rows, row.parentId, args.name, row.id);
      const [updated] = await db
        .update(schema.nodes)
        .set({ name, modifiedAt: new Date() })
        .where(eq(schema.nodes.id, args.id))
        .returning();
      if (!updated) throw new Error("重命名失败。");
      ctx.invalidateQueries();
      return { node: toNode(updated) };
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
      await requireNode(ctx, args.id);
      const [updated] = await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ note: args.note, modifiedAt: new Date() })
        .where(eq(schema.nodes.id, args.id))
        .returning();
      if (!updated) throw new Error("保存备注失败。");
      ctx.invalidateQueries();
      return { node: toNode(updated) };
    },
  }),

  moveNode: defineAction({
    description: "把文件或文件夹移动到另一个文件夹（或根目录）。",
    request: z.object({ id: z.number().int().positive(), parentId: parentField }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await requireNode(ctx, args.id);
      const rows = await allNodes(ctx);
      if (args.parentId !== null) {
        if (subtreeIds(rows, row.id).includes(args.parentId)) {
          throw new Error("不能把文件夹移动到它自己里面。");
        }
        const target = rows.find((r) => r.id === args.parentId);
        if (!target || target.kind !== "folder") throw new Error("目标文件夹不存在。");
      }
      const name = uniqueName(rows, args.parentId, row.name, row.id);
      const [updated] = await db
        .update(schema.nodes)
        .set({ parentId: args.parentId, name, modifiedAt: new Date() })
        .where(eq(schema.nodes.id, args.id))
        .returning();
      if (!updated) throw new Error("移动失败。");
      ctx.invalidateQueries();
      return { node: toNode(updated) };
    },
  }),

  makeCopy: defineAction({
    description: "为一个文件制作副本（名称加“的副本”后缀）。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ node: nodeShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await requireNode(ctx, args.id);
      if (row.kind !== "file") throw new Error("文件夹不能直接制作副本。");
      const rows = await allNodes(ctx);
      const dot = row.name.lastIndexOf(".");
      const copyName =
        dot > 0 ? `${row.name.slice(0, dot)} 的副本${row.name.slice(dot)}` : `${row.name} 的副本`;
      const name = uniqueName(rows, row.parentId, copyName);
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
        })
        .returning();
      if (!inserted) throw new Error("制作副本失败。");
      ctx.invalidateQueries();
      return { node: toNode(inserted) };
    },
  }),

  setStarred: defineAction({
    description: "给文件或文件夹加星标或取消星标。",
    request: z.object({ id: z.number().int().positive(), starred: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireNode(ctx, args.id);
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
      const rows = await allNodes(ctx);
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
      const rows = await allNodes(ctx);
      const parent = row.parentId ? rows.find((r) => r.id === row.parentId) : undefined;
      const parentId = parent && parent.trashed === 0 ? row.parentId : null;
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
      const rows = await allNodes(ctx);
      const ids = subtreeIds(rows, args.id);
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
    description: "获取文件的预览/下载地址，并记录最近访问时间。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ url: z.string() }),
    async handler(ctx, args) {
      const row = await requireNode(ctx, args.id);
      if (row.kind !== "file" || !row.blobKey) throw new Error("这个项目没有可下载的内容。");
      const url = await ctx.blobs.getUrl(row.blobKey);
      await ctx
        .db<typeof schema>()
        .update(schema.nodes)
        .set({ accessedAt: new Date() })
        .where(eq(schema.nodes.id, args.id));
      return { url };
    },
  }),
} satisfies ActionsModule;
