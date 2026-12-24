import { useEffect, useMemo, useRef, useState, type DragEvent, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { PdfViewer } from "@hatch/space-sdk/pdf";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type NodeT = ApiResponse<typeof api, "listNodes">["nodes"][number];
type View = "drive" | "recent" | "starred" | "trash";
type Layout = "grid" | "list";
type SortKey = "name" | "modified" | "size";
type Dialog =
  | { type: "folder" }
  | { type: "text" }
  | { type: "rename"; node: NodeT }
  | { type: "move"; node: NodeT }
  | { type: "delete"; nodes: NodeT[] }
  | { type: "emptyTrash" }
  | { type: "details"; node: NodeT }
  | null;

const MAX_UPLOAD = 25 * 1024 * 1024;

/* ---------------- icons (Material-style paths) ---------------- */
const PATHS: Record<string, string> = {
  plus: "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z",
  search:
    "M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
  folder: "M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z",
  star: "M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z",
  trash:
    "M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z",
  clock:
    "M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z",
  dots: "M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z",
  grid: "M3 3h8v8H3V3zm10 0h8v8h-8V3zM3 13h8v8H3v-8zm10 0h8v8h-8v-8z",
  list: "M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z",
  upload: "M9 16h6v-6h4l-7-7-7 7h4v6zm-4 2h14v2H5v-2z",
  download: "M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z",
  close:
    "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
  edit: "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z",
  copy: "M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z",
  restore:
    "M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z",
  check: "M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z",
  selectAll:
    "M19 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.11 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-9 14l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z",
  chevron: "M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z",
  sort: "M16 17.01V10h-2v7.01h-3L15 21l4-3.99h-3zM9 3L5 6.99h3V14h2V6.99h3L9 3z",
  info: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z",
  doc: "M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z",
  eye: "M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z",
  back: "M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z",
  move: "M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2zm5 9.59L11.41 10 10 11.41 13.17 14.58 10 17.75l1.41 1.41L15 15.59V20h2v-6.41h-2z",
};

function Icon({ name, size = 20, className = "" }: { name: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.doc} />
    </svg>
  );
}

/* ---------------- file type ---------------- */
interface FileKind {
  label: string;
  color: string;
  glyph: string;
}
function fileKind(node: NodeT): FileKind {
  if (node.kind === "folder") return { label: "文件夹", color: "#f9ab00", glyph: "" };
  const ext = (node.name.split(".").pop() ?? "").toLowerCase();
  const mime = node.mimeType;
  if (mime === "application/pdf" || ext === "pdf") return { label: "PDF", color: "#d93025", glyph: "PDF" };
  if (mime.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic"].includes(ext))
    return { label: "图片", color: "#d93025", glyph: "IMG" };
  if (mime.startsWith("video/") || ["mp4", "mov", "mkv", "webm", "avi"].includes(ext))
    return { label: "视频", color: "#d93025", glyph: "▶" };
  if (mime.startsWith("audio/") || ["mp3", "wav", "m4a", "flac", "ogg"].includes(ext))
    return { label: "音频", color: "#e37400", glyph: "♪" };
  if (["xls", "xlsx", "csv", "ods", "numbers"].includes(ext) || mime.includes("spreadsheet"))
    return { label: "电子表格", color: "#188038", glyph: "▦" };
  if (["ppt", "pptx", "odp", "key"].includes(ext) || mime.includes("presentation"))
    return { label: "演示文稿", color: "#e37400", glyph: "▭" };
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return { label: "压缩文件", color: "#5f6368", glyph: "ZIP" };
  if (["js", "ts", "tsx", "py", "java", "c", "cpp", "html", "css", "json", "sh"].includes(ext))
    return { label: "代码", color: "#5f6368", glyph: "</>" };
  if (["doc", "docx", "odt", "rtf", "pages"].includes(ext) || mime.includes("word"))
    return { label: "文档", color: "#1a73e8", glyph: "≡" };
  if (mime.startsWith("text/") || ["txt", "md", "log"].includes(ext))
    return { label: "文本", color: "#1a73e8", glyph: "≡" };
  return { label: "文件", color: "#5f6368", glyph: ext ? ext.slice(0, 4).toUpperCase() : "FILE" };
}

function NodeIcon({ node, size = 24 }: { node: NodeT; size?: number }) {
  if (node.kind === "folder") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z" fill="#f9ab00" />
        <path d="M20 8H4v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8z" fill="#fbc02d" opacity="0.55" />
      </svg>
    );
  }
  const kind = fileKind(node);
  const w = size * 0.82;
  return (
    <svg width={w} height={size} viewBox="0 0 20 24" aria-hidden="true">
      <path d="M13 0H3a3 3 0 0 0-3 3v18a3 3 0 0 0 3 3h14a3 3 0 0 0 3-3V7z" fill={kind.color} />
      <path d="M13 0v7h7z" fill="#fff" opacity="0.35" />
      <text x="10" y="17.5" textAnchor="middle" fontSize={kind.glyph.length > 2 ? 5.2 : 8} fontWeight="700" fill="#fff">
        {kind.glyph}
      </text>
    </svg>
  );
}

function fmtSize(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  if (d.getFullYear() === now.getFullYear())
    return d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });
}

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

/* ---------------- app ---------------- */
export function App() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>("drive");
  const [folderId, setFolderId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [layout, setLayout] = useState<Layout>("grid");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [menu, setMenu] = useState<{ node: NodeT; x: number; y: number } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [preview, setPreview] = useState<NodeT | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploads, setUploads] = useState<{ id: number; name: string; status: string }[]>([]);
  // HTML5 drag-and-drop only with a mouse/trackpad: on touch screens
  // draggable cards hijack long-press (drag session / system callout)
  // and make taps and menus feel frozen.
  const [finePointer] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  };

  const nodesQuery = useQuery({ queryKey: ["nodes"], queryFn: () => api.listNodes({}) });
  const nodes = useMemo(() => nodesQuery.data?.nodes ?? [], [nodesQuery.data]);
  const storageUsed = nodesQuery.data?.storageUsed ?? 0;
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["nodes"] });
  const mutate = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onError: (e) => showToast(e instanceof Error ? e.message : "操作失败，请重试"),
    onSettled: invalidate,
  });
  const run = (fn: () => Promise<unknown>, doneMsg?: string) =>
    mutate.mutate(fn, { onSuccess: () => doneMsg && showToast(doneMsg) });

  /* derived lists */
  const breadcrumbs = useMemo(() => {
    const chain: NodeT[] = [];
    let cur = folderId ? byId.get(folderId) : undefined;
    while (cur) {
      chain.unshift(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain;
  }, [folderId, byId]);

  const pathOf = (node: NodeT): string => {
    const parts: string[] = [];
    let cur = node.parentId ? byId.get(node.parentId) : undefined;
    while (cur) {
      parts.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return ["我的文件", ...parts].join(" / ");
  };

  const visible = useMemo(() => {
    let list: NodeT[];
    const q = search.trim().toLowerCase();
    if (q) {
      list = nodes.filter(
        (n) => !n.trashed && (n.name.toLowerCase().includes(q) || n.note.toLowerCase().includes(q)),
      );
    } else if (view === "drive") {
      list = nodes.filter((n) => !n.trashed && n.parentId === folderId);
    } else if (view === "recent") {
      list = nodes
        .filter((n) => !n.trashed)
        .sort((a, b) => (b.accessedAt ?? b.modifiedAt).localeCompare(a.accessedAt ?? a.modifiedAt))
        .slice(0, 100);
      return list;
    } else if (view === "starred") {
      list = nodes.filter((n) => !n.trashed && n.starred);
    } else {
      list = nodes.filter((n) => {
        if (!n.trashed) return false;
        const parent = n.parentId ? byId.get(n.parentId) : undefined;
        return !parent || !parent.trashed;
      });
    }
    const dir = sortAsc ? 1 : -1;
    return [...list].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      if (sortKey === "name") return a.name.localeCompare(b.name, "zh-CN") * dir;
      if (sortKey === "size") return (a.size - b.size) * dir;
      return a.modifiedAt.localeCompare(b.modifiedAt) * dir;
    });
  }, [nodes, view, folderId, search, sortKey, sortAsc, byId]);

  const selectedNodes = useMemo(() => nodes.filter((n) => selected.has(n.id)), [nodes, selected]);

  /* navigation / opening / selection */
  const clearSelection = () => {
    setSelected(new Set());
    setSelectMode(false);
  };
  const toggleSelect = (node: NodeT) => {
    setSelectMode(true);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  };
  const longPressSelect = (node: NodeT) => {
    setSelectMode(true);
    setSelected((prev) => new Set(prev).add(node.id));
  };
  const goView = (v: View) => {
    setView(v);
    setSearch("");
    clearSelection();
    if (v === "drive") setFolderId(null);
  };
  /** Top-bar back arrow: unwind one level at a time, like a file manager. */
  const canGoBack = selectMode || search.trim() !== "" || view !== "drive" || folderId !== null;
  const goBack = () => {
    if (selectMode) {
      clearSelection();
    } else if (search.trim()) {
      setSearch("");
    } else if (view !== "drive") {
      goView("drive");
    } else if (folderId !== null) {
      const parent = breadcrumbs.length > 1 ? breadcrumbs[breadcrumbs.length - 2] : undefined;
      setFolderId(parent ? parent.id : null);
      clearSelection();
    }
  };
  const openNode = (node: NodeT) => {
    if (node.trashed) return;
    if (node.kind === "folder") {
      setView("drive");
      setFolderId(node.id);
      setSearch("");
      clearSelection();
    } else {
      setPreview(node);
    }
  };

  /**
   * One tap/click opens (folder or preview) — double-tap is unreliable on
   * touch. Multi-select goes through long-press, the 多选 toggle, or
   * Ctrl/Shift-click; while in select mode taps toggle instead.
   */
  const onItemClick = (e: MouseEvent, node: NodeT, index: number) => {
    if (e.metaKey || e.ctrlKey) {
      toggleSelect(node);
    } else if (e.shiftKey && selected.size > 0) {
      const anchor = visible.findIndex((n) => selected.has(n.id));
      const [lo, hi] = anchor < index ? [anchor, index] : [index, anchor];
      setSelectMode(true);
      setSelected(new Set(visible.slice(lo, hi + 1).map((n) => n.id)));
    } else if (selectMode || node.trashed) {
      toggleSelect(node);
    } else {
      openNode(node);
    }
  };

  /* upload */
  const uploadFiles = async (files: File[], targetFolder: number | null) => {
    for (const file of files) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      const uploadId = Date.now() + Math.random();
      setUploads((u) => [...u, { id: uploadId, name: file.name, status: "正在上传…" }]);
      try {
        if (file.size > MAX_UPLOAD) throw new Error(`超过 ${fmtSize(MAX_UPLOAD)} 上限`);
        let parentId = targetFolder;
        if (rel && rel.includes("/")) {
          const parts = rel.split("/").slice(0, -1);
          for (const part of parts) {
            const fresh = await api.listNodes({});
            const existing = fresh.nodes.find(
              (n) => n.kind === "folder" && !n.trashed && n.parentId === parentId && n.name === part,
            );
            parentId = existing ? existing.id : (await api.createFolder({ name: part, parentId })).node.id;
          }
        }
        const dataBase64 = await readAsBase64(file);
        await api.uploadFile({ name: file.name, parentId, mimeType: file.type, dataBase64 });
        setUploads((u) => u.map((x) => (x.id === uploadId ? { ...x, status: "上传完成" } : x)));
      } catch (err) {
        setUploads((u) =>
          u.map((x) =>
            x.id === uploadId ? { ...x, status: `失败：${err instanceof Error ? err.message : "未知错误"}` } : x,
          ),
        );
      }
      invalidate();
    }
    showToast("上传处理完成");
  };

  const download = async (node: NodeT) => {
    try {
      const { url } = await api.getFileUrl({ id: node.id });
      const a = document.createElement("a");
      a.href = url;
      a.download = node.name;
      a.target = "_blank";
      a.rel = "noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
      invalidate();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "下载失败");
    }
  };

  /* keyboard */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(null);
        setNewOpen(false);
        setSortOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || dialog || preview) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selectedNodes.length > 0) {
        e.preventDefault();
        if (view === "trash") setDialog({ type: "delete", nodes: selectedNodes });
        else
          run(async () => {
            for (const n of selectedNodes) await api.trashNode({ id: n.id });
            clearSelection();
          }, "已移至回收站");
      }
      if (e.key === "Enter" && selectedNodes.length === 1 && selectedNodes[0]) openNode(selectedNodes[0]);
      if (e.key === "F2" && selectedNodes.length === 1 && selectedNodes[0])
        setDialog({ type: "rename", node: selectedNodes[0] });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const title = search.trim()
    ? `“${search.trim()}”的搜索结果`
    : view === "drive"
      ? breadcrumbs.length
        ? breadcrumbs[breadcrumbs.length - 1]?.name
        : "我的文件"
      : view === "recent"
        ? "最近"
        : view === "starred"
          ? "已加星标"
          : "回收站";

  const navItems: { view: View; label: string; icon: string }[] = [
    { view: "drive", label: "我的文件", icon: "folder" },
    { view: "recent", label: "最近", icon: "clock" },
    { view: "starred", label: "已加星标", icon: "star" },
    { view: "trash", label: "回收站", icon: "trash" },
  ];

  const newMenuItems = (
    <>
      <MenuItem icon="folder" label="新建文件夹" onClick={() => { setNewOpen(false); setDialog({ type: "folder" }); }} />
      <MenuItem icon="doc" label="新建文本文件" onClick={() => { setNewOpen(false); setDialog({ type: "text" }); }} />
      <div className="my-0.5 border-t border-[var(--border)]" />
      <MenuItem icon="upload" label="上传文件" onClick={() => { setNewOpen(false); fileInput.current?.click(); }} />
      <MenuItem icon="folder" label="上传文件夹" onClick={() => { setNewOpen(false); folderInput.current?.click(); }} />
    </>
  );

  return (
    <div className="flex min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        aria-label="选择要上传的文件"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) void uploadFiles(files, view === "drive" ? folderId : null);
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        className="hidden"
        aria-label="选择要上传的文件夹"
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) void uploadFiles(files, view === "drive" ? folderId : null);
        }}
      />

      {/* ------- sidebar (desktop) ------- */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col px-3 pb-safe-offset-4 pt-safe md:flex">
        <div className="px-2 pb-4 pt-3">
          <span className="text-[22px] text-[var(--dim)]">我的文件</span>
        </div>
        <div className="relative px-1">
          <button
            type="button"
            aria-label="新建"
            onClick={() => setNewOpen((v) => !v)}
            className="flex h-14 items-center gap-3 rounded-2xl bg-[var(--surface)] px-5 text-sm font-medium shadow-[0_1px_3px_rgba(0,0,0,0.25)] transition hover:shadow-[0_2px_6px_rgba(0,0,0,0.3)]"
          >
            <Icon name="plus" size={24} />
            新建
          </button>
          {newOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setNewOpen(false)} />
              <div className="absolute left-1 top-16 z-40 w-60 rounded-lg bg-[var(--surface)] py-2 shadow-[0_4px_16px_rgba(0,0,0,0.3)]">
                {newMenuItems}
              </div>
            </>
          )}
        </div>
        <nav className="mt-4 space-y-0.5" aria-label="云盘导航">
          {navItems.map((item) => {
            const active = view === item.view && !search.trim();
            return (
              <button
                key={item.view}
                type="button"
                aria-label={item.label}
                onClick={() => goView(item.view)}
                className={`flex h-10 w-full items-center gap-4 rounded-full px-4 text-sm ${
                  active ? "bg-[var(--selected)] font-medium" : "hover:bg-[var(--surface-hover)]"
                }`}
              >
                <Icon name={item.icon} size={20} />
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="mt-auto px-4 pt-6">
          <div className="text-sm">存储空间</div>
          <p className="mt-2 text-[13px] text-[var(--dim)]">已使用 {fmtSize(storageUsed)}</p>
          <p className="text-[13px] text-[var(--dim)]">
            共 {nodes.filter((n) => !n.trashed && n.kind === "file").length} 个文件 ·{" "}
            {nodes.filter((n) => !n.trashed && n.kind === "folder").length} 个文件夹
          </p>
        </div>
      </aside>

      {/* ------- main column ------- */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* top bar */}
        <header className="sticky top-0 z-20 bg-[var(--bg)] px-3 pb-2 pt-safe md:px-6">
          {/* title bar: back arrow left, app name centered */}
          <div className="grid h-11 grid-cols-[2.5rem_1fr_2.5rem] items-center">
            <button
              type="button"
              aria-label="返回"
              disabled={!canGoBack}
              onClick={goBack}
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-[var(--surface-hover)] disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <Icon name="back" size={24} />
            </button>
            <h1 className="truncate text-center text-lg font-medium">菜菜子云盘</h1>
            <span aria-hidden="true" className="h-10 w-10" />
          </div>
          <div className="flex items-center gap-2 pt-1 md:gap-4">
            <div className="relative w-full flex-1 md:mx-auto md:max-w-2xl">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim)]">
                <Icon name="search" size={20} />
              </span>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索文件名/备注"
                aria-label="搜索文件名/备注"
                className="h-12 w-full rounded-full bg-[var(--sidebar)] pl-12 pr-11 text-base outline-none transition placeholder:text-[var(--dim)] focus:bg-[var(--surface)] focus:shadow-[0_1px_6px_rgba(0,0,0,0.25)]"
              />
              {search && (
                <button
                  type="button"
                  aria-label="清除搜索"
                  onClick={() => setSearch("")}
                  className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full hover:bg-[var(--surface-hover)]"
                >
                  <Icon name="close" size={20} />
                </button>
              )}
            </div>
            <div className="hidden h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-base font-medium text-[var(--on-accent)] md:flex" aria-hidden="true">
              L
            </div>
          </div>
        </header>

        {/* content panel */}
        <main
          className="relative mx-2 mb-safe-offset-40 flex-1 rounded-3xl bg-[var(--surface)] px-3 py-3 md:mx-4 md:mb-safe-offset-4 md:px-6 md:py-4"
          onDragOver={(e) => {
            e.preventDefault();
            if (e.dataTransfer.types.includes("Files")) setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const files = Array.from(e.dataTransfer.files);
            if (files.length) void uploadFiles(files, view === "drive" && !search ? folderId : null);
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) clearSelection();
          }}
        >
          {dragOver && (
            <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--selected-soft)]/80">
              <p className="flex items-center gap-2 text-lg font-medium text-[var(--accent)]">
                <Icon name="upload" size={28} /> 松开以上传到此处
              </p>
            </div>
          )}

          {/* title row */}
          <div className="flex flex-wrap items-center gap-1">
            {view === "drive" && !search.trim() ? (
              <nav aria-label="面包屑" className="flex min-w-0 flex-wrap items-center">
                <button
                  type="button"
                  aria-label="我的文件"
                  onClick={() => { setFolderId(null); clearSelection(); }}
                  className={`rounded-full px-2 py-1 text-xl hover:bg-[var(--surface-hover)] md:text-2xl ${breadcrumbs.length === 0 ? "font-normal" : "text-[var(--dim)]"}`}
                >
                  我的文件
                </button>
                {breadcrumbs.map((crumb, i) => (
                  <span key={crumb.id} className="flex items-center">
                    <Icon name="chevron" size={20} className="text-[var(--dim)]" />
                    <button
                      type="button"
                      aria-label={crumb.name}
                      onClick={() => { setFolderId(crumb.id); clearSelection(); }}
                      className={`max-w-[40vw] truncate rounded-full px-2 py-1 text-xl hover:bg-[var(--surface-hover)] md:text-2xl ${i === breadcrumbs.length - 1 ? "" : "text-[var(--dim)]"}`}
                    >
                      {crumb.name}
                    </button>
                  </span>
                ))}
              </nav>
            ) : (
              <p className="px-2 py-1 text-xl md:text-2xl">{title}</p>
            )}

            <div className="ml-auto flex items-center gap-1">
              {visible.length > 0 && (
                <button
                  type="button"
                  aria-label={selectMode ? "退出多选" : "多选"}
                  aria-pressed={selectMode}
                  onClick={() => (selectMode ? clearSelection() : setSelectMode(true))}
                  className={`flex h-10 items-center gap-1.5 rounded-full px-3 text-sm ${
                    selectMode
                      ? "bg-[var(--selected)] font-medium"
                      : "text-[var(--dim)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <Icon name="selectAll" size={20} />
                  <span>多选</span>
                </button>
              )}
              {view === "trash" && !search.trim() && visible.length > 0 && (
                <button
                  type="button"
                  aria-label="清空回收站"
                  onClick={() => setDialog({ type: "emptyTrash" })}
                  className="mr-1 h-10 rounded-full px-4 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]"
                >
                  清空回收站
                </button>
              )}
              <div className="relative">
                <button
                  type="button"
                  aria-label="排序方式"
                  onClick={() => setSortOpen((v) => !v)}
                  className="flex h-10 items-center gap-1 rounded-full px-3 text-sm text-[var(--dim)] hover:bg-[var(--surface-hover)]"
                >
                  <Icon name="sort" size={20} />
                  <span className="hidden sm:inline">
                    {sortKey === "name" ? "名称" : sortKey === "modified" ? "修改时间" : "大小"}
                  </span>
                </button>
                {sortOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setSortOpen(false)} />
                    <div className="absolute right-0 top-11 z-40 w-52 rounded-lg bg-[var(--surface)] py-2 shadow-[0_4px_16px_rgba(0,0,0,0.3)]">
                      {(
                        [
                          ["name", "按名称排序"],
                          ["modified", "按修改时间排序"],
                          ["size", "按大小排序"],
                        ] as [SortKey, string][]
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          aria-label={label}
                          onClick={() => { setSortKey(key); setSortOpen(false); }}
                          className="flex h-10 w-full items-center gap-3 px-4 text-left text-sm hover:bg-[var(--surface-hover)]"
                        >
                          <span className="w-5">{sortKey === key && <Icon name="check" size={18} />}</span>
                          {label}
                        </button>
                      ))}
                      <div className="my-0.5 border-t border-[var(--border)]" />
                      <button
                        type="button"
                        aria-label={sortAsc ? "切换为降序" : "切换为升序"}
                        onClick={() => { setSortAsc((v) => !v); setSortOpen(false); }}
                        className="flex h-10 w-full items-center gap-3 px-4 text-left text-sm hover:bg-[var(--surface-hover)]"
                      >
                        <span className="w-5" />
                        {sortAsc ? "升序（点击切换为降序）" : "降序（点击切换为升序）"}
                      </button>
                    </div>
                  </>
                )}
              </div>
              <div className="flex overflow-hidden rounded-full border border-[var(--border)]" role="group" aria-label="视图切换">
                <button
                  type="button"
                  aria-label="列表视图"
                  onClick={() => setLayout("list")}
                  className={`flex h-10 w-12 items-center justify-center ${layout === "list" ? "bg-[var(--selected)]" : "hover:bg-[var(--surface-hover)]"}`}
                >
                  <Icon name="list" size={20} />
                </button>
                <button
                  type="button"
                  aria-label="网格视图"
                  onClick={() => setLayout("grid")}
                  className={`flex h-10 w-12 items-center justify-center border-l border-[var(--border)] ${layout === "grid" ? "bg-[var(--selected)]" : "hover:bg-[var(--surface-hover)]"}`}
                >
                  <Icon name="grid" size={20} />
                </button>
              </div>
            </div>
          </div>

          {view === "trash" && !search.trim() && (
            <p className="px-2 pb-1 pt-2 text-sm text-[var(--dim)]">
              回收站中的项目会一直保留，直到你将它们永久删除。
            </p>
          )}

          {/* selection bar */}
          {(selectMode || selectedNodes.length > 0) && (
            <div className="sticky top-28 z-10 mt-2 flex flex-wrap items-center gap-1 rounded-full bg-[var(--selected-soft)] px-3 py-1.5">
              <button
                type="button"
                aria-label="取消选择"
                onClick={() => clearSelection()}
                className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--surface)]"
              >
                <Icon name="close" size={20} />
              </button>
              <span className="px-1 text-sm font-medium">
                {selectedNodes.length > 0 ? `已选择 ${selectedNodes.length} 项` : "点选要操作的文件"}
              </span>
              <button
                type="button"
                aria-label="全选"
                onClick={() => {
                  setSelectMode(true);
                  setSelected(new Set(visible.map((n) => n.id)));
                }}
                className="flex h-9 items-center rounded-full px-3 text-sm font-medium text-[var(--accent)] hover:bg-[var(--surface)]"
              >
                全选
              </button>
              {selectedNodes.length === 0 ? null : view !== "trash" ? (
                <>
                  <BarButton icon="star" label="加星标" onClick={() => run(async () => { for (const n of selectedNodes) await api.setStarred({ id: n.id, starred: true }); }, "已加星标")} />
                  <BarButton icon="download" label="下载" onClick={() => { for (const n of selectedNodes.filter((x) => x.kind === "file")) void download(n); }} />
                  <BarButton
                    icon="trash"
                    label="移至回收站"
                    onClick={() => run(async () => { for (const n of selectedNodes) await api.trashNode({ id: n.id }); clearSelection(); }, "已移至回收站")}
                  />
                </>
              ) : (
                <>
                  <BarButton icon="restore" label="还原" onClick={() => run(async () => { for (const n of selectedNodes) await api.restoreNode({ id: n.id }); clearSelection(); }, "已还原")} />
                  <BarButton icon="trash" label="永久删除" onClick={() => setDialog({ type: "delete", nodes: selectedNodes })} />
                </>
              )}
            </div>
          )}

          {/* body */}
          {nodesQuery.isPending ? (
            <div className="flex flex-col items-center gap-3 py-24 text-[var(--dim)]">
              <p>正在加载…</p>
            </div>
          ) : nodesQuery.isError ? (
            <div className="py-24 text-center">
              <p className="text-[var(--danger)]">加载失败，请重试。</p>
              <button
                type="button"
                aria-label="重新加载"
                onClick={() => nodesQuery.refetch()}
                className="mt-4 h-10 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)]"
              >
                重新加载
              </button>
            </div>
          ) : visible.length === 0 ? (
            <EmptyState
              view={search.trim() ? "search" : view}
              inFolder={breadcrumbs.length > 0}
              onUpload={() => fileInput.current?.click()}
              onNewFolder={() => setDialog({ type: "folder" })}
            />
          ) : layout === "grid" ? (
            <div className="mt-3">
              {visible.some((n) => n.kind === "folder") && (
                <>
                  <h2 className="px-2 pb-2 pt-1 text-sm font-medium text-[var(--dim)]">文件夹</h2>
                  <div className="grid grid-cols-4 gap-2 sm:gap-3">
                    {visible.filter((n) => n.kind === "folder").map((node) => (
                      <FolderCard
                        key={node.id}
                        node={node}
                        selected={selected.has(node.id)}
                        onClick={(e) => onItemClick(e, node, visible.indexOf(node))}
                        onOpen={() => openNode(node)}
                        selectMode={selectMode}
                        finePointer={finePointer}
                        onLongPress={() => longPressSelect(node)}
                        onMenu={(x, y) => setMenu({ node, x, y })}
                        onDropNode={(dragId) => run(() => api.moveNode({ id: dragId, parentId: node.id }), "已移动")}
                      />
                    ))}
                  </div>
                </>
              )}
              {visible.some((n) => n.kind === "file") && (
                <>
                  <h2 className="px-2 pb-2 pt-5 text-sm font-medium text-[var(--dim)]">文件</h2>
                  <div className="grid grid-cols-4 gap-2 sm:gap-3">
                    {visible.filter((n) => n.kind === "file").map((node) => (
                      <FileCard
                        key={node.id}
                        node={node}
                        selected={selected.has(node.id)}
                        onClick={(e) => onItemClick(e, node, visible.indexOf(node))}
                        onOpen={() => openNode(node)}
                        selectMode={selectMode}
                        finePointer={finePointer}
                        onLongPress={() => longPressSelect(node)}
                        onMenu={(x, y) => setMenu({ node, x, y })}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[340px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left text-[var(--dim)]">
                    <th className="py-2 pl-2 pr-2 font-medium">名称</th>
                    <th className="hidden px-2 py-2 font-medium sm:table-cell">位置</th>
                    <th className="px-2 py-2 font-medium">修改时间</th>
                    <th className="hidden px-2 py-2 font-medium md:table-cell">文件大小</th>
                    <th className="w-20 px-2 py-2" aria-label="操作" />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((node, i) => (
                    <ListRow
                      key={node.id}
                      node={node}
                      selected={selected.has(node.id)}
                      selectMode={selectMode}
                      finePointer={finePointer}
                      path={pathOf(node)}
                      onClick={(e) => onItemClick(e, node, i)}
                      onLongPress={() => longPressSelect(node)}
                      onMenu={(x, y) => setMenu({ node, x, y })}
                      onDropNode={(dragId) => run(() => api.moveNode({ id: dragId, parentId: node.id }), "已移动")}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>

      {/* ------- mobile bottom nav + FAB ------- */}
      <div className="fixed bottom-safe-offset-20 right-4 z-40 md:hidden">
        <div className="relative">
          <button
            type="button"
            aria-label="新建"
            onClick={() => setNewOpen((v) => !v)}
            className="flex h-14 items-center gap-2 rounded-2xl bg-[var(--surface)] px-5 text-sm font-medium shadow-[0_2px_8px_rgba(0,0,0,0.35)]"
          >
            <Icon name="plus" size={24} /> 新建
          </button>
          {newOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setNewOpen(false)} />
              <div className="absolute bottom-16 right-0 z-40 w-60 rounded-lg bg-[var(--surface)] py-2 shadow-[0_4px_16px_rgba(0,0,0,0.3)]">
                {newMenuItems}
              </div>
            </>
          )}
        </div>
      </div>
      <nav
        aria-label="云盘导航"
        className="fixed inset-x-0 bottom-0 z-40 flex bg-[var(--sidebar)] pb-safe md:hidden"
      >
        {navItems.map((item) => {
          const active = view === item.view && !search.trim();
          return (
            <button
              key={item.view}
              type="button"
              aria-label={item.label}
              onClick={() => goView(item.view)}
              className="flex flex-1 flex-col items-center gap-0.5 py-2 text-xs"
            >
              <span className={`flex h-8 w-16 items-center justify-center rounded-full ${active ? "bg-[var(--selected)]" : ""}`}>
                <Icon name={item.icon} size={22} />
              </span>
              <span className={active ? "font-medium" : "text-[var(--dim)]"}>
                {item.view === "drive" ? "我的文件" : item.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* ------- context menu ------- */}
      {menu && (
        <>
          <div
            className="fixed inset-0 z-50 bg-black/40"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => { e.preventDefault(); setMenu(null); }}
          />
          <div
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-3xl bg-[var(--surface)] pb-safe-offset-20 pt-1 shadow-[0_-4px_24px_rgba(0,0,0,0.3)] sm:inset-x-auto sm:bottom-auto sm:left-[var(--menu-x)] sm:top-[var(--menu-y)] sm:max-h-[calc(100dvh-16px)] sm:w-64 sm:rounded-lg sm:pb-1.5 sm:shadow-[0_4px_20px_rgba(0,0,0,0.35)]"
            style={
              {
                "--menu-x": `${Math.max(8, Math.min(menu.x, window.innerWidth - 272))}px`,
                "--menu-y": `${Math.max(8, Math.min(menu.y, window.innerHeight - 440))}px`,
              } as CSSProperties
            }
            role="menu"
            aria-label={`${menu.node.name} 的操作菜单`}
          >
            <div className="flex items-center gap-1 px-4 pb-0.5 pt-0.5">
              <p className="min-w-0 flex-1 truncate text-sm font-medium">{menu.node.name}</p>
              <button
                type="button"
                aria-label="关闭菜单"
                onClick={() => setMenu(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-hover)]"
              >
                <Icon name="close" size={20} />
              </button>
            </div>
            <div className="my-0.5 border-t border-[var(--border)]" />
            {menu.node.trashed ? (
              <>
                <MenuItem icon="restore" label="还原" onClick={() => { setMenu(null); run(() => api.restoreNode({ id: menu.node.id }), "已还原"); }} />
                <MenuItem icon="trash" label="永久删除" danger onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "delete", nodes: [n] }); }} />
                <MenuItem icon="info" label="详情" onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "details", node: n }); }} />
              </>
            ) : (
              <>
                <MenuItem
                  icon={menu.node.kind === "folder" ? "folder" : "eye"}
                  label={menu.node.kind === "folder" ? "打开" : "预览"}
                  onClick={() => { const n = menu.node; setMenu(null); openNode(n); }}
                />
                {menu.node.kind === "file" && (
                  <MenuItem icon="download" label="下载" onClick={() => { const n = menu.node; setMenu(null); void download(n); }} />
                )}
                <div className="my-0.5 border-t border-[var(--border)]" />
                <MenuItem icon="edit" label="重命名" onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "rename", node: n }); }} />
                <MenuItem icon="move" label="移动到…" onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "move", node: n }); }} />
                {menu.node.kind === "file" && (
                  <MenuItem icon="copy" label="制作副本" onClick={() => { setMenu(null); run(() => api.makeCopy({ id: menu.node.id }), "已制作副本"); }} />
                )}
                <MenuItem
                  icon="star"
                  label={menu.node.starred ? "取消星标" : "加星标"}
                  onClick={() => { setMenu(null); run(() => api.setStarred({ id: menu.node.id, starred: !menu.node.starred }), menu.node.starred ? "已取消星标" : "已加星标"); }}
                />
                <MenuItem icon="info" label="详情" onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "details", node: n }); }} />
                <div className="my-0.5 border-t border-[var(--border)]" />
                <MenuItem
                  icon="trash"
                  label="移至回收站"
                  onClick={() => { setMenu(null); run(() => api.trashNode({ id: menu.node.id }), "已移至回收站"); }}
                />
              </>
            )}
          </div>
        </>
      )}

      {/* ------- dialogs ------- */}
      {dialog?.type === "folder" && (
        <NameDialog
          title="新建文件夹"
          label="文件夹名称"
          initial="未命名文件夹"
          confirmLabel="创建"
          onClose={() => setDialog(null)}
          onConfirm={(name) => { setDialog(null); run(() => api.createFolder({ name, parentId: view === "drive" ? folderId : null }), "文件夹已创建"); }}
        />
      )}
      {dialog?.type === "text" && (
        <NameDialog
          title="新建文本文件"
          label="文件名称"
          initial="未命名.txt"
          confirmLabel="创建"
          onClose={() => setDialog(null)}
          onConfirm={(name) =>
            run(async () => {
              const { node } = await api.createTextFile({ name, parentId: view === "drive" ? folderId : null, content: "" });
              setDialog(null);
              setPreview(node);
            })
          }
        />
      )}
      {dialog?.type === "rename" && (
        <NameDialog
          title="重命名"
          label="新名称"
          initial={dialog.node.name}
          confirmLabel="确定"
          onClose={() => setDialog(null)}
          onConfirm={(name) => { const id = dialog.node.id; setDialog(null); run(() => api.renameNode({ id, name }), "已重命名"); }}
        />
      )}
      {dialog?.type === "move" && (
        <MoveDialog
          node={dialog.node}
          nodes={nodes}
          onClose={() => setDialog(null)}
          onConfirm={(parentId) => { const id = dialog.node.id; setDialog(null); run(() => api.moveNode({ id, parentId }), "已移动"); }}
        />
      )}
      {dialog?.type === "delete" && (
        <ConfirmDialog
          title="永久删除？"
          body={`“${dialog.nodes.map((n) => n.name).join("、")}”将被永久删除，此操作无法撤销。`}
          confirmLabel="永久删除"
          danger
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const list = dialog.nodes;
            setDialog(null);
            run(async () => { for (const n of list) await api.deleteNode({ id: n.id }); clearSelection(); }, "已永久删除");
          }}
        />
      )}
      {dialog?.type === "emptyTrash" && (
        <ConfirmDialog
          title="清空回收站？"
          body="回收站中的所有项目都将被永久删除，此操作无法撤销。"
          confirmLabel="清空回收站"
          danger
          onClose={() => setDialog(null)}
          onConfirm={() => { setDialog(null); run(() => api.emptyTrash({}), "回收站已清空"); }}
        />
      )}
      {dialog?.type === "details" && (
        <DetailsDialog
          node={byId.get(dialog.node.id) ?? dialog.node}
          path={pathOf(dialog.node)}
          onClose={() => setDialog(null)}
          onSaveNote={(note) => run(() => api.setNote({ id: dialog.node.id, note }), "备注已保存")}
        />
      )}

      {/* ------- preview ------- */}
      {preview && (
        <Preview
          node={preview}
          onClose={() => { setPreview(null); invalidate(); }}
          onDownload={() => void download(preview)}
          showToast={showToast}
        />
      )}

      {/* ------- upload panel ------- */}
      {uploads.length > 0 && (
        <div className="fixed bottom-safe-offset-40 right-3 z-50 w-80 max-w-[calc(100vw-24px)] overflow-hidden rounded-xl bg-[#202124] text-white shadow-[0_4px_20px_rgba(0,0,0,0.4)] md:bottom-6 md:right-6">
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm">
              {uploads.some((u) => u.status === "正在上传…") ? "正在上传…" : "上传完成"}
            </span>
            <button
              type="button"
              aria-label="关闭上传面板"
              onClick={() => setUploads([])}
              className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/10"
            >
              <Icon name="close" size={18} />
            </button>
          </div>
          <ul className="max-h-56 overflow-y-auto bg-[var(--surface)] text-[var(--text)]">
            {uploads.map((u) => (
              <li key={u.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className={u.status === "上传完成" ? "text-[#188038]" : u.status.startsWith("失败") ? "text-[var(--danger)]" : "text-[var(--dim)]"}>
                  <Icon name={u.status === "上传完成" ? "check" : u.status.startsWith("失败") ? "close" : "upload"} size={18} />
                </span>
                <span className="min-w-0 flex-1 truncate">{u.name}</span>
                <span className="shrink-0 text-xs text-[var(--dim)]">{u.status}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ------- toast ------- */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-safe-offset-20 left-3 z-[60] max-w-[calc(100vw-24px)] rounded-lg bg-[#202124] px-4 py-3 text-sm text-white shadow-lg md:bottom-6 md:left-6"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

/* ---------------- pieces ---------------- */
function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={label}
      onClick={onClick}
      className={`flex h-10 w-full items-center gap-3 px-4 text-left text-[15px] active:bg-[var(--surface-hover)] sm:h-9 sm:text-sm sm:hover:bg-[var(--surface-hover)] ${danger ? "text-[var(--danger)]" : ""}`}
    >
      <Icon name={icon} size={20} className="text-[var(--dim)]" />
      {label}
    </button>
  );
}

function BarButton({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex h-9 items-center gap-1.5 rounded-full px-3 text-sm hover:bg-[var(--surface)]"
    >
      <Icon name={icon} size={18} />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

interface CardProps {
  node: NodeT;
  selected: boolean;
  selectMode: boolean;
  finePointer: boolean;
  onClick: (e: MouseEvent) => void;
  onOpen: () => void;
  onLongPress: () => void;
  onMenu: (x: number, y: number) => void;
}

/**
 * Long-press (touch) enters multi-select, like mobile file managers.
 * Cancels if the finger moves (scrolling) or lifts early; the click that
 * follows a fired long-press is suppressed by the caller via `fired`.
 */
function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  return {
    fired,
    handlers: {
      onPointerDown: (e: ReactPointerEvent) => {
        if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
        fired.current = false;
        cancel();
        start.current = { x: e.clientX, y: e.clientY };
        timer.current = setTimeout(() => {
          fired.current = true;
          timer.current = null;
          navigator.vibrate?.(15);
          onLongPress();
        }, 450);
      },
      onPointerMove: (e: ReactPointerEvent) => {
        if (!start.current) return;
        if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 12) cancel();
      },
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
    },
  };
}

/** Check badge shown only on selected items while multi-selecting. */
function SelectedBadge() {
  return (
    <span
      aria-hidden="true"
      className="absolute left-1 top-1 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] shadow"
    >
      <Icon name="check" size={16} />
    </span>
  );
}

function MoreButton({ node, onMenu }: { node: NodeT; onMenu: (x: number, y: number) => void }) {
  return (
    <button
      type="button"
      aria-label={`${node.name} 的更多操作`}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); onMenu(e.clientX, e.clientY); }}
      className="absolute right-0 top-0 z-10 flex h-9 w-9 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface)]"
    >
      <Icon name="dots" size={20} />
    </button>
  );
}

function FolderCard({ node, selected, selectMode, finePointer, onClick, onOpen, onLongPress, onMenu, onDropNode }: CardProps & { onDropNode: (id: number) => void }) {
  const [over, setOver] = useState(false);
  const lp = useLongPress(onLongPress);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`文件夹 ${node.name}`}
      aria-pressed={selectMode ? selected : undefined}
      draggable={finePointer && !node.trashed}
      onDragStart={(e) => e.dataTransfer.setData("text/node-id", String(node.id))}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        const dragId = Number(e.dataTransfer.getData("text/node-id"));
        setOver(false);
        if (dragId && dragId !== node.id) { e.preventDefault(); e.stopPropagation(); onDropNode(dragId); }
      }}
      {...lp.handlers}
      onClick={(e) => {
        if (lp.fired.current) { lp.fired.current = false; return; }
        onClick(e);
      }}
      onContextMenu={(e) => {
        // Touch long-press already entered multi-select; only a mouse
        // right-click opens the menu.
        e.preventDefault();
        if (finePointer && !lp.fired.current) onMenu(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}
      className={`relative flex min-h-[6.5rem] cursor-pointer select-none touch-pan-y flex-col items-center rounded-xl px-1.5 pb-2 pt-3 text-center [-webkit-touch-callout:none] ${
        over ? "bg-[var(--selected)] ring-2 ring-[var(--accent)]" : selected ? "bg-[var(--selected-soft)] ring-2 ring-[var(--accent)]" : "bg-[var(--sidebar)] hover:bg-[var(--surface-hover)]"
      }`}
    >
      {selected && <SelectedBadge />}
      <NodeIcon node={node} size={44} />
      <span className="mt-1 line-clamp-2 w-full break-words text-xs font-medium leading-tight sm:text-sm">{node.name}</span>
      {node.starred && <Icon name="star" size={14} className="absolute bottom-1.5 left-1.5 text-[var(--dim)]" />}
      {!selectMode && <MoreButton node={node} onMenu={onMenu} />}
    </div>
  );
}

function FileCard({ node, selected, selectMode, finePointer, onClick, onOpen, onLongPress, onMenu }: CardProps) {
  const kind = fileKind(node);
  const lp = useLongPress(onLongPress);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`文件 ${node.name}`}
      aria-pressed={selectMode ? selected : undefined}
      draggable={finePointer && !node.trashed}
      onDragStart={(e) => e.dataTransfer.setData("text/node-id", String(node.id))}
      {...lp.handlers}
      onClick={(e) => {
        if (lp.fired.current) { lp.fired.current = false; return; }
        onClick(e);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (finePointer && !lp.fired.current) onMenu(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}
      className={`relative cursor-pointer select-none touch-pan-y overflow-hidden rounded-xl [-webkit-touch-callout:none] ${
        selected ? "bg-[var(--selected-soft)] ring-2 ring-[var(--accent)]" : "bg-[var(--sidebar)] hover:bg-[var(--surface-hover)]"
      }`}
    >
      {selected && <SelectedBadge />}
      {!selectMode && <MoreButton node={node} onMenu={onMenu} />}
      <div className="mx-1.5 mt-1.5 flex h-20 flex-col items-center justify-center gap-1 rounded-lg bg-[var(--surface)] px-1 sm:h-28">
        <NodeIcon node={node} size={40} />
        <span className="max-w-full truncate whitespace-nowrap text-[10px] tracking-tight text-[var(--dim)] sm:text-[11px]">
          {kind.label} · {fmtSize(node.size)}
        </span>
      </div>
      <div className="line-clamp-2 min-h-[2em] break-words px-1.5 pt-1.5 text-center text-xs font-medium leading-tight sm:text-sm">
        {node.name}
      </div>
      <div className="flex items-center justify-center gap-1 truncate px-1 pb-2 pt-0.5 text-[11px] text-[var(--dim)]">
        {node.starred && <Icon name="star" size={12} className="shrink-0" />}
        <span className="truncate">{fmtDate(node.modifiedAt)} 修改</span>
      </div>
    </div>
  );
}

function ListRow({
  node,
  selected,
  selectMode,
  finePointer,
  path,
  onClick,
  onLongPress,
  onMenu,
  onDropNode,
}: {
  node: NodeT;
  selected: boolean;
  selectMode: boolean;
  finePointer: boolean;
  path: string;
  onClick: (e: MouseEvent) => void;
  onLongPress: () => void;
  onMenu: (x: number, y: number) => void;
  onDropNode: (id: number) => void;
}) {
  const lp = useLongPress(onLongPress);
  return (
    <tr
      draggable={finePointer && !node.trashed}
      onDragStart={(e) => e.dataTransfer.setData("text/node-id", String(node.id))}
      onDragOver={(e) => { if (node.kind === "folder") e.preventDefault(); }}
      onDrop={(e) => {
        const dragId = Number(e.dataTransfer.getData("text/node-id"));
        if (node.kind === "folder" && dragId && dragId !== node.id) {
          e.preventDefault();
          onDropNode(dragId);
        }
      }}
      {...lp.handlers}
      onClick={(e) => {
        if (lp.fired.current) { lp.fired.current = false; return; }
        onClick(e);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (finePointer && !lp.fired.current) onMenu(e.clientX, e.clientY);
      }}
      className={`cursor-pointer select-none touch-pan-y border-b border-[var(--border)] [-webkit-touch-callout:none] ${selected ? "bg-[var(--selected-soft)]" : "hover:bg-[var(--surface-hover)]"}`}
    >
      <td className="max-w-[46vw] py-2 pl-2 pr-2">
        <span className="flex items-center gap-2">
          <span className="relative shrink-0">
            <NodeIcon node={node} size={24} />
            {selected && (
              <span
                aria-hidden="true"
                className="absolute -left-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] shadow"
              >
                <Icon name="check" size={11} />
              </span>
            )}
          </span>
          <span className="truncate">{node.name}</span>
          {node.starred && <Icon name="star" size={16} className="shrink-0 text-[var(--dim)]" />}
        </span>
      </td>
      <td className="hidden max-w-[180px] truncate px-2 py-2 text-[var(--dim)] sm:table-cell">{path}</td>
      <td className="whitespace-nowrap px-2 py-2 text-[var(--dim)]">{fmtDate(node.modifiedAt)}</td>
      <td className="hidden whitespace-nowrap px-2 py-2 text-[var(--dim)] md:table-cell">
        {node.kind === "file" ? fmtSize(node.size) : "—"}
      </td>
      <td className="px-2 py-2">
        <span className="flex justify-end">
          {!selectMode && (
            <button
              type="button"
              aria-label={`${node.name} 的更多操作`}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onMenu(e.clientX, e.clientY); }}
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-hover)]"
            >
              <Icon name="dots" size={20} />
            </button>
          )}
        </span>
      </td>
    </tr>
  );
}

function EmptyState({
  view,
  inFolder,
  onUpload,
  onNewFolder,
}: {
  view: View | "search";
  inFolder: boolean;
  onUpload: () => void;
  onNewFolder: () => void;
}) {
  const content: Record<string, { title: string; body: string }> = {
    drive: inFolder
      ? { title: "此文件夹为空", body: "将文件拖到此处，或点击下方按钮上传。" }
      : { title: "暂无文件", body: "将文件拖到此处，或点击下方按钮上传、新建文件夹。" },
    recent: { title: "暂无最近使用的项目", body: "你打开或修改过的文件会出现在这里。" },
    starred: { title: "暂无已加星标的项目", body: "给重要文件加星标，就能在这里快速找到它们。" },
    trash: { title: "回收站为空", body: "移至回收站的项目会出现在这里。" },
    search: { title: "未找到匹配的结果", body: "试试其他关键词，或检查拼写。" },
  };
  const c = content[view] ?? content.drive!;
  return (
    <div className="flex flex-col items-center px-4 py-20 text-center">
      <div className="flex h-28 w-28 items-center justify-center rounded-full bg-[var(--sidebar)]">
        {view === "trash" ? (
          <Icon name="trash" size={52} className="text-[var(--dim)]" />
        ) : view === "starred" ? (
          <Icon name="star" size={52} className="text-[var(--dim)]" />
        ) : view === "search" ? (
          <Icon name="search" size={52} className="text-[var(--dim)]" />
        ) : view === "recent" ? (
          <Icon name="clock" size={52} className="text-[var(--dim)]" />
        ) : (
          <Icon name="folder" size={52} className="text-[var(--dim)]" />
        )}
      </div>
      <h2 className="mt-5 text-xl">{c.title}</h2>
      <p className="mt-1 max-w-sm text-sm text-[var(--dim)]">{c.body}</p>
      {view === "drive" && (
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            aria-label="上传文件"
            onClick={onUpload}
            className="flex h-10 items-center gap-2 rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-[var(--on-accent)]"
          >
            <Icon name="upload" size={18} /> 上传文件
          </button>
          <button
            type="button"
            aria-label="新建文件夹"
            onClick={onNewFolder}
            className="flex h-10 items-center gap-2 rounded-full border border-[var(--border)] px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]"
          >
            <Icon name="folder" size={18} /> 新建文件夹
          </button>
        </div>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        className="w-full max-w-md rounded-t-3xl bg-[var(--surface)] p-6 pb-safe shadow-xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-xl">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function NameDialog({
  title,
  label,
  initial,
  confirmLabel,
  onClose,
  onConfirm,
}: {
  title: string;
  label: string;
  initial: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: (name: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (el) {
      el.focus();
      const dot = initial.lastIndexOf(".");
      el.setSelectionRange(0, dot > 0 ? dot : initial.length);
    }
  }, [initial]);
  const submit = () => {
    if (!value.trim()) {
      setError("名称不能为空");
      return;
    }
    onConfirm(value.trim());
  };
  return (
    <Modal title={title} onClose={onClose}>
      <label htmlFor="name-input" className="mt-4 block text-sm text-[var(--dim)]">
        {label}
      </label>
      <input
        {...FIELDS.createFolder.name}
        id="name-input"
        ref={inputRef}
        value={value}
        onChange={(e) => { setValue(e.target.value); setError(""); }}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
        className="mt-1 h-12 w-full rounded-lg border-2 border-[var(--accent)] bg-transparent px-3 text-base outline-none"
      />
      {error && <p className="mt-1 text-sm text-[var(--danger)]">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" aria-label="取消" onClick={onClose} className="h-10 rounded-full px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]">
          取消
        </button>
        <button type="button" aria-label={confirmLabel} onClick={submit} className="h-10 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)]">
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

function ConfirmDialog({
  title,
  body,
  confirmLabel,
  danger,
  onClose,
  onConfirm,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <p className="mt-3 text-sm text-[var(--dim)]">{body}</p>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" aria-label="取消" onClick={onClose} className="h-10 rounded-full px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]">
          取消
        </button>
        <button
          type="button"
          aria-label={confirmLabel}
          onClick={onConfirm}
          className={`h-10 rounded-full px-6 text-sm font-medium text-white ${danger ? "bg-[#d93025]" : "bg-[var(--accent)] text-[var(--on-accent)]"}`}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

function MoveDialog({
  node,
  nodes,
  onClose,
  onConfirm,
}: {
  node: NodeT;
  nodes: NodeT[];
  onClose: () => void;
  onConfirm: (parentId: number | null) => void;
}) {
  const [target, setTarget] = useState<number | null>(node.parentId);
  const subtree = useMemo(() => {
    const ids = new Set([node.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of nodes) {
        if (n.parentId && ids.has(n.parentId) && !ids.has(n.id)) {
          ids.add(n.id);
          grew = true;
        }
      }
    }
    return ids;
  }, [node.id, nodes]);

  const rows: { folder: NodeT; depth: number }[] = [];
  const walk = (parentId: number | null, depth: number) => {
    for (const n of nodes.filter((x) => x.kind === "folder" && !x.trashed && x.parentId === parentId && !subtree.has(x.id))) {
      rows.push({ folder: n, depth });
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);

  return (
    <Modal title={`将“${node.name}”移动到`} onClose={onClose}>
      <div className="mt-4 max-h-[45vh] overflow-y-auto rounded-xl border border-[var(--border)] py-1">
        <button
          type="button"
          aria-label="移动到我的文件"
          onClick={() => setTarget(null)}
          className={`flex h-11 w-full items-center gap-3 px-3 text-left text-sm ${target === null ? "bg-[var(--selected-soft)] font-medium" : "hover:bg-[var(--surface-hover)]"}`}
        >
          <Icon name="folder" size={20} className="text-[#f9ab00]" /> 我的文件
          {target === null && <Icon name="check" size={18} className="ml-auto text-[var(--accent)]" />}
        </button>
        {rows.map(({ folder, depth }) => (
          <button
            key={folder.id}
            type="button"
            aria-label={`移动到 ${folder.name}`}
            onClick={() => setTarget(folder.id)}
            style={{ paddingLeft: 12 + depth * 24 }}
            className={`flex h-11 w-full items-center gap-3 pr-3 text-left text-sm ${target === folder.id ? "bg-[var(--selected-soft)] font-medium" : "hover:bg-[var(--surface-hover)]"}`}
          >
            <NodeIcon node={folder} size={22} />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            {target === folder.id && <Icon name="check" size={18} className="text-[var(--accent)]" />}
          </button>
        ))}
        {rows.length === 0 && <p className="px-4 py-3 text-sm text-[var(--dim)]">暂无其他文件夹。</p>}
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" aria-label="取消" onClick={onClose} className="h-10 rounded-full px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]">
          取消
        </button>
        <button
          type="button"
          aria-label="移动到此处"
          disabled={target === node.parentId}
          onClick={() => onConfirm(target)}
          className="h-10 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)] disabled:opacity-40"
        >
          移动到此处
        </button>
      </div>
    </Modal>
  );
}

function DetailsDialog({
  node,
  path,
  onClose,
  onSaveNote,
}: {
  node: NodeT;
  path: string;
  onClose: () => void;
  onSaveNote: (note: string) => void;
}) {
  const [note, setNote] = useState(node.note);
  const kind = fileKind(node);
  const rows: [string, string][] = [
    ["类型", kind.label],
    ...(node.kind === "file" ? ([["大小", fmtSize(node.size)]] as [string, string][]) : []),
    ["位置", path],
    ["创建时间", new Date(node.createdAt).toLocaleString("zh-CN")],
    ["修改时间", new Date(node.modifiedAt).toLocaleString("zh-CN")],
    ...(node.accessedAt ? ([["最近打开", new Date(node.accessedAt).toLocaleString("zh-CN")]] as [string, string][]) : []),
    ["星标", node.starred ? "已加星标" : "未加星标"],
  ];
  return (
    <Modal title="详情" onClose={onClose}>
      <div className="mt-4 flex items-center gap-3">
        <NodeIcon node={node} size={40} />
        <p className="min-w-0 flex-1 break-words font-medium">{node.name}</p>
      </div>
      <dl className="mt-5 space-y-3 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-4">
            <dt className="w-20 shrink-0 text-[var(--dim)]">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5">
        <label htmlFor="node-note" className="text-sm text-[var(--dim)]">
          备注
        </label>
        <textarea
          {...FIELDS.setNote.note}
          id="node-note"
          aria-label="备注"
          value={note}
          placeholder="添加备注，之后可用搜索框按备注查找"
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          className="mt-2 w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
        />
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" aria-label="关闭详情" onClick={onClose} className="h-10 rounded-full px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]">
          关闭
        </button>
        <button
          type="button"
          aria-label="保存备注"
          disabled={note.trim() === node.note}
          onClick={() => onSaveNote(note.trim())}
          className="h-10 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)] disabled:opacity-40"
        >
          保存备注
        </button>
      </div>
    </Modal>
  );
}

/* ---------------- preview ---------------- */
function Preview({
  node,
  onClose,
  onDownload,
  showToast,
}: {
  node: NodeT;
  onClose: () => void;
  onDownload: () => void;
  showToast: (msg: string) => void;
}) {
  const urlQuery = useQuery({
    queryKey: ["fileUrl", node.id],
    queryFn: () => api.getFileUrl({ id: node.id }),
    staleTime: Infinity,
  });
  const url = urlQuery.data?.url;
  const ext = (node.name.split(".").pop() ?? "").toLowerCase();
  const isImage = node.mimeType.startsWith("image/");
  const isPdf = node.mimeType === "application/pdf" || ext === "pdf";
  const isVideo = node.mimeType.startsWith("video/");
  const isAudio = node.mimeType.startsWith("audio/");
  const isText =
    node.mimeType.startsWith("text/") ||
    ["txt", "md", "json", "csv", "log", "js", "ts", "tsx", "py", "html", "css", "xml", "yml", "yaml"].includes(ext);

  const [text, setText] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!isText || !url || node.size > 1024 * 1024) return;
    let cancelled = false;
    fetch(url)
      .then((r) => r.text())
      .then((t) => { if (!cancelled) setText(t); })
      .catch(() => { if (!cancelled) setText(""); });
    return () => { cancelled = true; };
  }, [isText, url, node.size]);

  const saveText = async () => {
    if (text === null) return;
    setSaving(true);
    try {
      await api.updateTextFile({ id: node.id, content: text });
      setDirty(false);
      showToast("已保存");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-[#202124] text-white">
      <div className="flex items-center gap-1 px-2 pb-2 pt-safe md:px-4">
        <button type="button" aria-label="关闭预览" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10">
          <Icon name="back" size={22} />
        </button>
        <NodeIcon node={node} size={24} />
        <p className="min-w-0 flex-1 truncate text-base">{node.name}</p>
        {isText && dirty && (
          <button
            type="button"
            aria-label="保存文本"
            disabled={saving}
            onClick={() => void saveText()}
            className="h-10 shrink-0 rounded-full bg-[#a8c7fa] px-5 text-sm font-medium text-[#062e6f] disabled:opacity-50"
          >
            {saving ? "保存中…" : "保存"}
          </button>
        )}
        <button type="button" aria-label="下载文件" onClick={onDownload} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10">
          <Icon name="download" size={22} />
        </button>
        <button type="button" aria-label="关闭" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10">
          <Icon name="close" size={22} />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto px-3 pb-safe md:px-8">
        {urlQuery.isPending ? (
          <p className="text-white/70">正在加载预览…</p>
        ) : urlQuery.isError || !url ? (
          <div className="text-center">
            <p>无法加载此文件。</p>
            <button type="button" aria-label="重试加载预览" onClick={() => urlQuery.refetch()} className="mt-4 h-10 rounded-full bg-[#a8c7fa] px-6 text-sm font-medium text-[#062e6f]">
              重试
            </button>
          </div>
        ) : isImage ? (
          <img src={url} alt={node.name} className="max-h-full max-w-full rounded-lg object-contain" />
        ) : isPdf ? (
          <div className="h-full w-full max-w-4xl overflow-hidden rounded-lg bg-white">
            <PdfViewer
              src={url}
              ariaLabel={`${node.name} 预览`}
              className="h-full w-full"
              labels={{
                loading: "正在加载 PDF…",
                loadError: "无法打开此 PDF。",
                pageError: "此页无法显示。",
                previousPage: "上一页",
                nextPage: "下一页",
                pageIndicator: (p, t) => `第 ${p} 页，共 ${t} 页`,
                navigationAriaLabel: "PDF 页面导航",
                pageAriaLabel: (p, t) => `第 ${p} 页，共 ${t} 页`,
              }}
            />
          </div>
        ) : isVideo ? (
          <video src={url} controls className="max-h-full max-w-full rounded-lg" aria-label={node.name} />
        ) : isAudio ? (
          <div className="flex w-full max-w-md flex-col items-center gap-6">
            <NodeIcon node={node} size={96} />
            <audio src={url} controls className="w-full" aria-label={node.name} />
          </div>
        ) : isText && node.size <= 1024 * 1024 ? (
          <div className="flex h-full w-full max-w-3xl flex-col py-2">
            <textarea
              {...FIELDS.updateTextFile.content}
              aria-label={`${node.name} 内容`}
              value={text ?? ""}
              placeholder={text === null ? "正在加载…" : "在此输入内容…"}
              onChange={(e) => { setText(e.target.value); setDirty(true); }}
              className="min-h-0 flex-1 resize-none rounded-lg bg-white p-4 font-mono text-sm leading-6 text-[#1f1f1f] outline-none"
            />
            <p className="pt-2 text-center text-xs text-white/60">
              {dirty ? "有未保存的修改，点击右上角“保存”。" : "可直接编辑，修改后点击“保存”。"}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 text-center">
            <NodeIcon node={node} size={96} />
            <p className="text-white/80">此文件类型暂不支持在线预览。</p>
            <button type="button" aria-label="下载此文件" onClick={onDownload} className="flex h-11 items-center gap-2 rounded-full bg-[#a8c7fa] px-6 text-sm font-medium text-[#062e6f]">
              <Icon name="download" size={18} /> 下载（{fmtSize(node.size)}）
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
