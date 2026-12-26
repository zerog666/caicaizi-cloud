import { useEffect, useMemo, useRef, useState, type DragEvent, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { PdfViewer } from "@hatch/space-sdk/pdf";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { VideoPlayer } from "./video-player";

const FIELDS = actionFields<typeof Actions>();

type NodeT = ApiResponse<typeof api, "listNodes">["nodes"][number];
type View = "drive" | "recent" | "starred" | "trash";
type Layout = "grid" | "list";
type SortKey = "name" | "size" | "modified" | "type";
type Dialog =
  | { type: "folder" }
  | { type: "text" }
  | { type: "rename"; node: NodeT }
  | { type: "batchRename"; nodes: NodeT[] }
  | { type: "move"; node: NodeT }
  | { type: "batchMove"; nodes: NodeT[] }
  | { type: "batchCopy"; nodes: NodeT[] }
  | { type: "delete"; nodes: NodeT[] }
  | { type: "emptyTrash" }
  | { type: "details"; node: NodeT }
  | { type: "collab"; node: NodeT }
  | null;

const MAX_UPLOAD = 25 * 1024 * 1024;
/** Upload slice size for the background transfer queue (matches server). */
const UPLOAD_CHUNK = 512 * 1024;
/**
 * Downloads stream through the page so progress is real; past this size the
 * file goes straight to the browser instead of being buffered in memory.
 */
const MAX_STREAM_DOWNLOAD = 64 * 1024 * 1024;

/* ---------------- background transfers ---------------- */
type TransferStatus = "queued" | "active" | "done" | "error" | "canceled";
type TransferFilter = "all" | "upload" | "download" | "done" | "failed";
interface Transfer {
  id: string;
  kind: "upload" | "download";
  name: string;
  size: number;
  loaded: number;
  status: TransferStatus;
  /** Bytes/sec while active; 0 when unknown. */
  speed: number;
  /** Phase note ("正在准备…", "大文件已交给浏览器下载", …). */
  detail?: string;
  error?: string;
}
interface TransferJob {
  id: string;
  kind: "upload" | "download";
  name: string;
  size: number;
  /** Upload payload. */
  file?: File;
  targetFolder?: number | null;
  uploadId?: string;
  /** Download payload. */
  nodeId?: number;
  mimeType?: string;
  canceled: boolean;
  abort?: AbortController;
  lastLoaded: number;
  lastAt: number;
  speed: number;
}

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
  chevronLeft: "M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z",
  sort: "M16 17.01V10h-2v7.01h-3L15 21l4-3.99h-3zM9 3L5 6.99h3V14h2V6.99h3L9 3z",
  info: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z",
  doc: "M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z",
  eye: "M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z",
  back: "M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z",
  arrowUp: "M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z",
  arrowDown: "M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z",
  drag: "M20 9H4v2h16V9zM4 15h16v-2H4v2z",
  shield: "M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z",
  dropdown: "M7 10l5 5 5-5z",
  move: "M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2zm5 9.59L11.41 10 10 11.41 13.17 14.58 10 17.75l1.41 1.41L15 15.59V20h2v-6.41h-2z",
  transfer:
    "M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z",
  image:
    "M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z",
  music: "M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z",
  play: "M8 5v14l11-7z",
  pause: "M6 19h4V5H6v14zm8-14v14h4V5h-4z",
  video:
    "M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z",
  archive:
    "M20.54 5.23l-1.39-1.68C18.88 3.21 18.47 3 18 3H6c-.47 0-.88.21-1.15.55L3.46 5.23C3.17 5.57 3 6.02 3 6.5V20c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6.5c0-.48-.17-.93-.46-1.27zM12 17.5L6.5 12H10V4h4v8h3.5L12 17.5z",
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

/* ---------------- type filter （类型筛选） ---------------- */
type TypeFilter = "all" | "folder" | "image" | "audio" | "video" | "document" | "archive" | "other";

const TYPE_OPTIONS: { key: TypeFilter; label: string; icon: string }[] = [
  { key: "all", label: "全部", icon: "grid" },
  { key: "folder", label: "文件夹", icon: "folder" },
  { key: "image", label: "图片", icon: "image" },
  { key: "audio", label: "音乐", icon: "music" },
  { key: "video", label: "视频", icon: "video" },
  { key: "document", label: "文档", icon: "doc" },
  { key: "archive", label: "压缩包", icon: "archive" },
  { key: "other", label: "其他", icon: "doc" },
];

/** Bucket a node into one type-filter category, by MIME type then extension. */
function typeCategory(node: NodeT): Exclude<TypeFilter, "all"> {
  if (node.kind === "folder") return "folder";
  const ext = (node.name.split(".").pop() ?? "").toLowerCase();
  const mime = node.mimeType;
  if (mime.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic", "avif"].includes(ext))
    return "image";
  if (mime.startsWith("audio/") || ["mp3", "wav", "m4a", "flac", "ogg", "aac", "opus", "wma"].includes(ext))
    return "audio";
  if (mime.startsWith("video/") || ["mp4", "mov", "mkv", "webm", "avi", "m4v", "3gp"].includes(ext))
    return "video";
  if (
    ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "zst", "iso"].includes(ext) ||
    mime.includes("zip") ||
    mime.includes("compressed") ||
    mime.includes("archive")
  )
    return "archive";
  if (
    mime === "application/pdf" ||
    mime.startsWith("text/") ||
    mime.includes("word") ||
    mime.includes("spreadsheet") ||
    mime.includes("presentation") ||
    mime.includes("opendocument") ||
    [
      "pdf", "doc", "docx", "odt", "rtf", "pages", "txt", "md", "log", "epub",
      "xls", "xlsx", "csv", "ods", "numbers", "ppt", "pptx", "odp", "key",
    ].includes(ext)
  )
    return "document";
  return "other";
}

/* ---------------- sorting （排序：名称/大小/日期/类型 × 升序/降序） ---------------- */
const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "name", label: "名称" },
  { key: "size", label: "大小" },
  { key: "modified", label: "日期" },
  { key: "type", label: "类型" },
];

/** Category rank for 类型 sorting, in the type-filter menu's order. */
const TYPE_RANK: Record<Exclude<TypeFilter, "all">, number> = {
  folder: 0,
  image: 1,
  audio: 2,
  video: 3,
  document: 4,
  archive: 5,
  other: 6,
};

function extOf(node: NodeT): string {
  const i = node.name.lastIndexOf(".");
  return i > 0 ? node.name.slice(i + 1).toLowerCase() : "";
}

function compareName(a: NodeT, b: NodeT): number {
  return a.name.localeCompare(b.name, "zh-CN", { numeric: true });
}

/**
 * Folders always come first and never mix with files, in either direction;
 * folders sort among themselves and files among themselves by the chosen
 * key and direction. Ties fall back to name (same direction).
 */
function compareNodes(a: NodeT, b: NodeT, sortKey: SortKey, sortAsc: boolean): number {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  const dir = sortAsc ? 1 : -1;
  let primary = 0;
  if (sortKey === "name") primary = compareName(a, b);
  else if (sortKey === "size") primary = a.size - b.size;
  else if (sortKey === "modified") primary = a.modifiedAt.localeCompare(b.modifiedAt);
  else {
    primary = TYPE_RANK[typeCategory(a)] - TYPE_RANK[typeCategory(b)];
    if (primary === 0) primary = extOf(a).localeCompare(extOf(b));
  }
  if (primary !== 0) return primary * dir;
  return compareName(a, b) * dir;
}

const SORT_STORAGE_KEY = "caicaizi-cloud:sort";

function loadSortPref(): { key: SortKey; asc: boolean } {
  try {
    const raw = window.localStorage.getItem(SORT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { key?: unknown; asc?: unknown };
      if (SORT_OPTIONS.some((o) => o.key === parsed.key)) {
        return { key: parsed.key as SortKey, asc: parsed.asc !== false };
      }
    }
  } catch {
    /* storage unavailable (sandboxed iframe) — fall through to default */
  }
  return { key: "name", asc: true };
}

/** Image files get a real thumbnail in grid (icon) mode. */
function isImageNode(node: NodeT): boolean {
  if (node.kind !== "file") return false;
  const ext = (node.name.split(".").pop() ?? "").toLowerCase();
  return (
    node.mimeType.startsWith("image/") ||
    ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic", "avif"].includes(ext)
  );
}

/** Audio files (same detection as the preview player: MIME, then extension). */
function isAudioNode(node: NodeT): boolean {
  if (node.kind !== "file") return false;
  const ext = (node.name.split(".").pop() ?? "").toLowerCase();
  return (
    node.mimeType.startsWith("audio/") ||
    ["mp3", "wav", "m4a", "flac", "ogg", "aac", "opus", "wma"].includes(ext)
  );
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

function fmtSpeed(bytesPerSec: number): string {
  return `${fmtSize(Math.round(bytesPerSec))}/s`;
}

function fmtEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `约剩 ${Math.ceil(seconds)} 秒`;
  if (seconds < 3600) return `约剩 ${Math.ceil(seconds / 60)} 分钟`;
  return `约剩 ${(seconds / 3600).toFixed(1)} 小时`;
}

function readAsBase64(file: Blob): Promise<string> {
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

/* ---------------- popup menu positioning ---------------- */
/**
 * Dropdown menus are positioned `fixed` from the trigger button's rect and
 * clamped inside the viewport (12px margins), instead of `absolute`
 * relative to a small wrapper — absolute menus aligned to a narrow button
 * near a screen edge overflow and get clipped on phones.
 */
interface MenuPlacement {
  left: number;
  right: number;
  top: number;
  bottom: number;
  align: "left" | "right";
  side: "below" | "above";
}

function placementOf(
  e: MouseEvent<HTMLButtonElement>,
  align: MenuPlacement["align"],
  side: MenuPlacement["side"],
): MenuPlacement {
  const r = e.currentTarget.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, align, side };
}

function menuStyle(p: MenuPlacement | null, width: number, estHeight: number): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(160, Math.min(width, vw - 24));
  const preferredLeft = !p ? 12 : p.align === "left" ? p.left : p.right - w;
  const left = Math.max(12, Math.min(preferredLeft, vw - w - 12));
  const preferredTop = !p ? 12 : p.side === "below" ? p.bottom + 4 : p.top - estHeight - 4;
  const top = Math.max(12, Math.min(preferredTop, vh - estHeight - 12));
  return { left, top, width: w, maxHeight: vh - 24 };
}

/* ---------------- app ---------------- */
export function App() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>("drive");
  const [folderId, setFolderId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [layout, setLayout] = useState<Layout>("grid");
  const [sortPref] = useState(loadSortPref);
  const [sortKey, setSortKey] = useState<SortKey>(sortPref.key);
  const [sortAsc, setSortAsc] = useState(sortPref.asc);
  useEffect(() => {
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify({ key: sortKey, asc: sortAsc }));
    } catch {
      /* storage unavailable — sorting still works for this session */
    }
  }, [sortKey, sortAsc]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [menu, setMenu] = useState<{ node: NodeT; x: number; y: number } | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [typeOpen, setTypeOpen] = useState(false);
  // Anchor rect of whichever dropdown is open, for viewport-clamped placement.
  const [menuAnchor, setMenuAnchor] = useState<MenuPlacement | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [preview, setPreview] = useState<NodeT | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferFilter, setTransferFilter] = useState<TransferFilter>("all");
  // HTML5 drag-and-drop only with a mouse/trackpad: on touch screens
  // draggable cards hijack long-press (drag session / system callout)
  // and make taps and menus feel frozen.
  const [finePointer] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* Transfer queue lives outside render state: jobs carry File payloads and
     abort handles, and the processor must keep running (in the background)
     while the user browses other folders/views. */
  const transferJobs = useRef(new Map<string, TransferJob>());
  const transferQueue = useRef<string[]>([]);
  const transferRunning = useRef(false);
  const transferOpenRef = useRef(false);
  transferOpenRef.current = transferOpen;

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  };

  const nodesQuery = useQuery({ queryKey: ["nodes"], queryFn: () => api.listNodes({}) });
  const nodes = useMemo(() => nodesQuery.data?.nodes ?? [], [nodesQuery.data]);
  const storageUsed = nodesQuery.data?.storageUsed ?? 0;
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const isOwner = nodesQuery.data?.isOwner ?? false;
  const globalCollabAccess = nodesQuery.data?.globalCollabAccess ?? null;
  /** Owner can modify everything; collaborators only "全读写" items. */
  const canModify = (node: NodeT) => isOwner || node.effectiveCollabAccess === "write";
  const canCreateIn = (parentId: number | null) =>
    isOwner ||
    (parentId === null
      ? nodesQuery.data?.rootCollabAccess === "write"
      : byId.get(parentId)?.effectiveCollabAccess === "write");
  const canCreateHere = canCreateIn(view === "drive" && !search.trim() ? folderId : null);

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

  /** Everything in the current folder/view/search, before the 类型 filter. */
  const baseVisible = useMemo(() => {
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
    return [...list].sort((a, b) => compareNodes(a, b, sortKey, sortAsc));
  }, [nodes, view, folderId, search, sortKey, sortAsc, byId]);

  /** Real per-category counts for the 类型 menu, from the current scope. */
  const typeCounts = useMemo(() => {
    const counts: Record<TypeFilter, number> = {
      all: baseVisible.length,
      folder: 0,
      image: 0,
      audio: 0,
      video: 0,
      document: 0,
      archive: 0,
      other: 0,
    };
    for (const n of baseVisible) counts[typeCategory(n)] += 1;
    return counts;
  }, [baseVisible]);

  const visible = useMemo(
    () =>
      typeFilter === "all"
        ? baseVisible
        : baseVisible.filter((n) => typeCategory(n) === typeFilter),
    [baseVisible, typeFilter],
  );

  /**
   * Images in the same folder as the previewed one, in the current sort
   * order — the sequence continuous preview (swipe / 上一张 / 下一张)
   * walks through, whichever view the image was opened from.
   */
  const previewSiblings = useMemo(() => {
    if (!preview || !isImageNode(preview)) return [];
    return nodes
      .filter((n) => !n.trashed && n.parentId === preview.parentId && isImageNode(n))
      .sort((a, b) => compareNodes(a, b, sortKey, sortAsc));
  }, [preview, nodes, sortKey, sortAsc]);
  /** Freshest copy of the previewed node (renames etc. while it is open). */
  const previewNode = preview ? (byId.get(preview.id) ?? preview) : null;

  const selectedNodes = useMemo(() => nodes.filter((n) => selected.has(n.id)), [nodes, selected]);
  /** Selected items in current list order — batch-rename numbering follows it. */
  const orderedSelected = useMemo(() => {
    const inView = visible.filter((n) => selected.has(n.id));
    const rest = selectedNodes.filter((n) => !inView.some((v) => v.id === n.id));
    return [...inView, ...rest];
  }, [visible, selected, selectedNodes]);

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
    setTypeFilter("all");
    clearSelection();
    if (v === "drive") setFolderId(null);
  };
  /** Top-bar back arrow: unwind one level at a time, like a file manager. */
  const canGoBack =
    selectMode || search.trim() !== "" || typeFilter !== "all" || view !== "drive" || folderId !== null;
  const goBack = () => {
    if (selectMode) {
      clearSelection();
    } else if (search.trim()) {
      setSearch("");
    } else if (typeFilter !== "all") {
      setTypeFilter("all");
      clearSelection();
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
      setTypeFilter("all");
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

  /* ---------------- background transfers ----------------
   * Uploads and downloads run in a queue behind the page: enqueueing
   * returns immediately, the user keeps browsing, and progress is checked
   * from the 传输 button (after 多选). One transfer at a time keeps folder
   * creation race-free and the progress numbers honest.
   */
  const updateTransfer = (id: string, patch: Partial<Transfer>) =>
    setTransfers((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const noteProgress = (job: TransferJob, loaded: number) => {
    const now = Date.now();
    if (job.lastAt > 0 && now > job.lastAt && loaded > job.lastLoaded) {
      const instant = ((loaded - job.lastLoaded) / (now - job.lastAt)) * 1000;
      job.speed = job.speed > 0 ? job.speed * 0.6 + instant * 0.4 : instant;
    }
    job.lastLoaded = loaded;
    job.lastAt = now;
    updateTransfer(job.id, { loaded, speed: job.speed, detail: undefined });
  };

  const runUpload = async (job: TransferJob) => {
    const file = job.file;
    if (!file) throw new Error("文件已失效，请重新选择上传。");
    if (file.size > MAX_UPLOAD) throw new Error(`超过 ${fmtSize(MAX_UPLOAD)} 上限`);
    updateTransfer(job.id, { detail: "正在准备…" });
    let parentId = job.targetFolder ?? null;
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
    if (rel && rel.includes("/")) {
      for (const part of rel.split("/").slice(0, -1)) {
        if (job.canceled) return;
        const fresh = await api.listNodes({});
        const existing = fresh.nodes.find(
          (n) => n.kind === "folder" && !n.trashed && n.parentId === parentId && n.name === part,
        );
        parentId = existing ? existing.id : (await api.createFolder({ name: part, parentId })).node.id;
      }
    }
    if (job.canceled) return;
    const chunkCount = Math.max(1, Math.ceil(file.size / UPLOAD_CHUNK));
    const { uploadId } = await api.beginUpload({
      name: file.name,
      parentId,
      mimeType: file.type,
      size: file.size,
      chunkCount,
    });
    job.uploadId = uploadId;
    try {
      for (let i = 0; i < chunkCount; i++) {
        if (job.canceled) break;
        const slice = file.slice(i * UPLOAD_CHUNK, (i + 1) * UPLOAD_CHUNK);
        const dataBase64 = await readAsBase64(slice);
        if (job.canceled) break;
        await api.uploadChunk({ uploadId, index: i, dataBase64 });
        noteProgress(job, Math.min(file.size, (i + 1) * UPLOAD_CHUNK));
      }
      if (job.canceled) {
        await api.abortUpload({ uploadId }).catch(() => undefined);
        return;
      }
      updateTransfer(job.id, { detail: "正在保存到云盘…" });
      await api.finishUpload({ uploadId });
    } catch (err) {
      await api.abortUpload({ uploadId }).catch(() => undefined);
      throw err;
    }
    job.uploadId = undefined;
    updateTransfer(job.id, { status: "done", loaded: file.size, speed: 0, detail: undefined });
    invalidate();
    if (!transferOpenRef.current) showToast(`上传完成：${file.name}`);
  };

  const runDownload = async (job: TransferJob) => {
    if (!job.nodeId) throw new Error("文件已失效，请重新下载。");
    updateTransfer(job.id, { detail: "正在准备…" });
    const { url } = await api.getFileUrl({ id: job.nodeId });
    if (job.canceled) return;
    if (job.size > MAX_STREAM_DOWNLOAD) {
      // Too large to buffer in the page: hand it to the browser directly.
      const a = document.createElement("a");
      a.href = url;
      a.download = job.name;
      a.target = "_blank";
      a.rel = "noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
      updateTransfer(job.id, {
        status: "done",
        loaded: job.size,
        speed: 0,
        detail: "大文件已交给浏览器下载",
      });
      invalidate();
      return;
    }
    const controller = new AbortController();
    job.abort = controller;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`下载失败（${res.status}）`);
    const total = Number(res.headers.get("content-length")) || job.size;
    job.size = total;
    updateTransfer(job.id, { size: total, detail: undefined });
    let blob: Blob;
    if (!res.body) {
      blob = await res.blob();
      noteProgress(job, total);
    } else {
      const reader = res.body.getReader();
      const parts: BlobPart[] = [];
      let loaded = 0;
      let lastUi = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        parts.push(value);
        loaded += value.byteLength;
        const now = Date.now();
        if (now - lastUi > 200 || loaded >= total) {
          noteProgress(job, Math.min(loaded, total));
          lastUi = now;
        }
      }
      blob = new Blob(parts, {
        type: res.headers.get("content-type") || job.mimeType || "application/octet-stream",
      });
    }
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = job.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    updateTransfer(job.id, { status: "done", loaded: total, speed: 0, detail: undefined });
    invalidate();
    if (!transferOpenRef.current) showToast(`下载完成：${job.name}`);
  };

  const processTransfers = async () => {
    if (transferRunning.current) return;
    transferRunning.current = true;
    try {
      for (;;) {
        const id = transferQueue.current.shift();
        if (!id) break;
        const job = transferJobs.current.get(id);
        if (!job || job.canceled) continue;
        job.lastLoaded = 0;
        job.lastAt = 0;
        job.speed = 0;
        updateTransfer(id, { status: "active", loaded: 0, speed: 0, error: undefined, detail: undefined });
        try {
          if (job.kind === "upload") await runUpload(job);
          else await runDownload(job);
          if (job.canceled) updateTransfer(id, { status: "canceled", speed: 0, detail: undefined });
        } catch (err) {
          if (job.canceled) {
            updateTransfer(id, { status: "canceled", speed: 0, detail: undefined });
          } else {
            const message = err instanceof Error ? err.message : "未知错误";
            updateTransfer(id, { status: "error", speed: 0, detail: undefined, error: message });
            if (!transferOpenRef.current)
              showToast(`${job.kind === "upload" ? "上传" : "下载"}失败：${job.name}（${message}）`);
          }
        }
      }
    } finally {
      transferRunning.current = false;
    }
  };

  const enqueueTransfers = (jobs: Omit<TransferJob, "id" | "canceled" | "lastLoaded" | "lastAt" | "speed">[]) => {
    const created: Transfer[] = [];
    for (const input of jobs) {
      const id = crypto.randomUUID();
      transferJobs.current.set(id, { ...input, id, canceled: false, lastLoaded: 0, lastAt: 0, speed: 0 });
      transferQueue.current.push(id);
      created.push({
        id,
        kind: input.kind,
        name: input.name,
        size: input.size,
        loaded: 0,
        status: "queued",
        speed: 0,
      });
    }
    setTransfers((ts) => [...ts, ...created]);
    void processTransfers();
  };

  const uploadFiles = (files: File[], targetFolder: number | null) => {
    if (files.length === 0) return;
    enqueueTransfers(
      files.map((file) => ({
        kind: "upload" as const,
        name: file.name,
        size: file.size,
        file,
        targetFolder,
      })),
    );
    showToast(`已加入后台上传（${files.length} 个文件），点「传输」查看进度`);
  };

  const downloadNodes = (list: NodeT[]) => {
    const files = list.filter((n) => n.kind === "file");
    if (files.length === 0) return;
    enqueueTransfers(
      files.map((node) => ({
        kind: "download" as const,
        name: node.name,
        size: node.size,
        nodeId: node.id,
        mimeType: node.mimeType,
      })),
    );
    showToast(`已加入后台下载（${files.length} 个文件），点「传输」查看进度`);
  };
  const download = (node: NodeT) => downloadNodes([node]);

  const cancelTransfer = (id: string, silent = false) => {
    const job = transferJobs.current.get(id);
    if (!job) return;
    job.canceled = true;
    job.abort?.abort();
    transferQueue.current = transferQueue.current.filter((q) => q !== id);
    updateTransfer(id, { status: "canceled", speed: 0, detail: undefined });
    if (!silent) showToast(job.kind === "upload" ? "已取消上传" : "已取消下载");
  };

  const cancelAllTransfers = () => {
    let canceled = 0;
    for (const t of transfers) {
      if (t.status === "queued" || t.status === "active") {
        cancelTransfer(t.id, true);
        canceled += 1;
      }
    }
    if (canceled > 0) showToast("已取消全部传输");
  };

  const retryTransfer = (id: string) => {
    const job = transferJobs.current.get(id);
    if (!job) return;
    job.canceled = false;
    job.abort = undefined;
    job.uploadId = undefined;
    updateTransfer(id, { status: "queued", loaded: 0, speed: 0, error: undefined, detail: undefined });
    transferQueue.current.push(id);
    void processTransfers();
  };

  const removeTransfer = (id: string) => {
    transferJobs.current.delete(id);
    setTransfers((ts) => ts.filter((t) => t.id !== id));
  };

  const clearFinishedTransfers = () => {
    setTransfers((ts) => {
      for (const t of ts) {
        if (t.status !== "queued" && t.status !== "active") transferJobs.current.delete(t.id);
      }
      return ts.filter((t) => t.status === "queued" || t.status === "active");
    });
  };

  /* Fixed-position dropdowns detach from their button if the page scrolls
     or the viewport changes size, so close them then (scrolling inside the
     menu itself is fine). */
  useEffect(() => {
    if (!newOpen && !sortOpen && !authOpen) return;
    const close = () => {
      setNewOpen(false);
      setSortOpen(false);
      setAuthOpen(false);
    };
    const onScroll = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (t && typeof t.closest === "function" && t.closest("[data-popup-menu]")) return;
      close();
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [newOpen, sortOpen, authOpen]);

  /* keyboard */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(null);
        setNewOpen(false);
        setSortOpen(false);
        setAuthOpen(false);
        setTransferOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || dialog || preview) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selectedNodes.length > 0 && selectedNodes.every(canModify)) {
        e.preventDefault();
        if (view === "trash") setDialog({ type: "delete", nodes: selectedNodes });
        else
          run(async () => {
            for (const n of selectedNodes) await api.trashNode({ id: n.id });
            clearSelection();
          }, "已移至回收站");
      }
      if (e.key === "Enter" && selectedNodes.length === 1 && selectedNodes[0]) openNode(selectedNodes[0]);
      if (e.key === "F2" && selectedNodes.length === 1 && selectedNodes[0] && canModify(selectedNodes[0]))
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

  /* transfer summary for the 传输 button badge + panel header */
  const pendingTransfers = transfers.filter((t) => t.status === "queued" || t.status === "active");
  const finishedTransfers = transfers.length - pendingTransfers.length;
  const pendingBytes = pendingTransfers.reduce((sum, t) => sum + t.size, 0);
  const pendingLoaded = pendingTransfers.reduce((sum, t) => sum + Math.min(t.loaded, t.size), 0);
  const pendingPercent =
    pendingTransfers.length > 0 && pendingBytes > 0
      ? Math.min(100, Math.floor((pendingLoaded / pendingBytes) * 100))
      : null;
  const transferFilters: { key: TransferFilter; label: string; count: number }[] = [
    { key: "all", label: "全部", count: transfers.length },
    { key: "upload", label: "上传", count: transfers.filter((t) => t.kind === "upload").length },
    { key: "download", label: "下载", count: transfers.filter((t) => t.kind === "download").length },
    { key: "done", label: "已完成", count: transfers.filter((t) => t.status === "done").length },
    {
      key: "failed",
      label: "已失败",
      count: transfers.filter((t) => t.status === "error" || t.status === "canceled").length,
    },
  ];
  const filteredTransfers = transfers.filter((t) =>
    transferFilter === "all"
      ? true
      : transferFilter === "upload" || transferFilter === "download"
        ? t.kind === transferFilter
        : transferFilter === "done"
          ? t.status === "done"
          : t.status === "error" || t.status === "canceled",
  );

  return (
    <div className="flex min-h-screen w-full bg-[var(--bg)] text-[var(--text)] md:mx-auto md:max-w-[1320px]">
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
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col px-2.5 pb-safe-offset-4 pt-safe md:flex">
        <div className="px-2 pb-3 pt-2">
          <span className="text-[22px] text-[var(--dim)]">我的文件</span>
        </div>
        <div className="relative px-1">
          {canCreateHere && (
          <button
            type="button"
            aria-label="新建"
            aria-expanded={newOpen}
            onClick={(e) => {
              if (newOpen) setNewOpen(false);
              else {
                setMenuAnchor(placementOf(e, "left", "below"));
                setNewOpen(true);
              }
            }}
            className="flex h-12 items-center gap-3 rounded-2xl bg-[var(--surface)] px-4 text-sm font-medium shadow-[0_1px_3px_rgba(0,0,0,0.25)] transition hover:shadow-[0_2px_6px_rgba(0,0,0,0.3)]"
          >
            <Icon name="plus" size={24} />
            新建
          </button>
          )}
          {newOpen && canCreateHere && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setNewOpen(false)} />
              <div
                data-popup-menu
                role="menu"
                aria-label="新建菜单"
                style={menuStyle(menuAnchor, 240, 200)}
                className="fixed z-40 overflow-y-auto rounded-lg bg-[var(--surface)] py-2 shadow-[0_4px_16px_rgba(0,0,0,0.3)]"
              >
                {newMenuItems}
              </div>
            </>
          )}
        </div>
        <nav className="mt-3 space-y-0.5" aria-label="云盘导航">
          {navItems.map((item) => {
            const active = view === item.view && !search.trim();
            return (
              <button
                key={item.view}
                type="button"
                aria-label={item.label}
                onClick={() => goView(item.view)}
                className={`flex h-9 w-full items-center gap-3 rounded-full px-3.5 text-sm ${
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
        <header className="sticky top-0 z-20 bg-[var(--bg)] px-3 pb-2 pt-safe md:px-4 md:pb-1.5">
          {/* back arrow + search box on one row */}
          <div className="flex items-center gap-1 pt-1 md:gap-4">
            <button
              type="button"
              aria-label="返回"
              disabled={!canGoBack}
              onClick={goBack}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-[var(--surface-hover)] disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <Icon name="back" size={24} />
            </button>
            <div className="relative w-full flex-1 md:mx-auto md:max-w-xl">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim)]">
                <Icon name="search" size={20} />
              </span>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索文件名/备注"
                aria-label="搜索文件名/备注"
                className="h-12 w-full rounded-full bg-[var(--sidebar)] pl-12 pr-11 text-base md:h-10 md:text-[15px] outline-none transition placeholder:text-[var(--dim)] focus:bg-[var(--surface)] focus:shadow-[0_1px_6px_rgba(0,0,0,0.25)]"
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

        {/* content panel — mobile bottom margin must clear the whole fixed
            stack: shell/browser bar (~offset-12) + bottom nav (~66px) +
            “新建” FAB (56px at offset-32), so the last list/grid row can
            scroll fully above the FAB and stay tappable. */}
        <main
          className="relative mx-2 mb-safe-offset-52 flex-1 rounded-3xl bg-[var(--surface)] px-3 py-3 md:mx-3 md:mb-safe-offset-4 md:rounded-2xl md:px-4 md:py-3"
          onDragOver={(e) => {
            e.preventDefault();
            if (e.dataTransfer.types.includes("Files")) setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const files = Array.from(e.dataTransfer.files);
            if (!files.length) return;
            if (!canCreateHere) {
              showToast("协作者权限为只读，不能在这里上传。");
              return;
            }
            void uploadFiles(files, view === "drive" && !search ? folderId : null);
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
                  onClick={() => { setFolderId(null); setTypeFilter("all"); clearSelection(); }}
                  className={`rounded-full px-2 py-1 text-xl hover:bg-[var(--surface-hover)] md:text-xl ${breadcrumbs.length === 0 ? "font-normal" : "text-[var(--dim)]"}`}
                >
                  我的文件
                </button>
                {breadcrumbs.map((crumb, i) => (
                  <span key={crumb.id} className="flex items-center">
                    <Icon name="chevron" size={20} className="text-[var(--dim)]" />
                    <button
                      type="button"
                      aria-label={crumb.name}
                      onClick={() => { setFolderId(crumb.id); setTypeFilter("all"); clearSelection(); }}
                      className={`max-w-[40vw] truncate rounded-full px-2 py-1 text-xl hover:bg-[var(--surface-hover)] md:text-xl ${i === breadcrumbs.length - 1 ? "" : "text-[var(--dim)]"}`}
                    >
                      {crumb.name}
                    </button>
                  </span>
                ))}
              </nav>
            ) : (
              <p className="px-2 py-1 text-xl md:text-xl">{title}</p>
            )}

            {/* Toolbar takes its own full-width row on phones so the
                类型/授权/多选/传输 labels stay horizontal and never squeeze;
                on desktop it sits on the title row, right-aligned. */}
            <div className="flex w-full flex-wrap items-center gap-0.5 md:ml-auto md:w-auto md:flex-nowrap md:gap-1">
              <div className="relative shrink-0">
                <button
                  type="button"
                  aria-label={`类型筛选，当前：${TYPE_OPTIONS.find((o) => o.key === typeFilter)?.label ?? "全部"}`}
                  aria-expanded={typeOpen}
                  onClick={(e) => {
                    if (typeOpen) setTypeOpen(false);
                    else {
                      setAuthOpen(false);
                      setSortOpen(false);
                      setMenuAnchor(placementOf(e, "left", "below"));
                      setTypeOpen(true);
                    }
                  }}
                  className={`flex h-9 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-2.5 text-[13px] min-[400px]:text-sm ${
                    typeOpen || typeFilter !== "all"
                      ? "bg-[var(--selected)] font-medium text-[var(--accent)]"
                      : "bg-[var(--sidebar)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <span className="whitespace-nowrap">
                    {typeFilter === "all"
                      ? "类型"
                      : (TYPE_OPTIONS.find((o) => o.key === typeFilter)?.label ?? "类型")}
                  </span>
                  <Icon name="dropdown" size={16} className="shrink-0" />
                </button>
                {typeOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setTypeOpen(false)} />
                    <div
                      data-popup-menu
                      role="menu"
                      aria-label="按类型查看"
                      style={menuStyle(menuAnchor, 248, 356)}
                      className="fixed z-40 overflow-y-auto rounded-2xl bg-[var(--surface)] p-1.5 shadow-[0_4px_20px_rgba(0,0,0,0.3)]"
                    >
                      <p className="px-2.5 pb-0.5 pt-1.5 text-[13px] text-[var(--dim)]">按类型查看</p>
                      {TYPE_OPTIONS.map((opt) => {
                        const active = typeFilter === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            aria-label={`按类型查看：${opt.label}，${typeCounts[opt.key]} 项`}
                            aria-pressed={active}
                            onClick={() => {
                              setTypeFilter(opt.key);
                              setTypeOpen(false);
                              clearSelection();
                            }}
                            className={`flex min-h-10 w-full items-center gap-2.5 rounded-xl px-2.5 py-1 text-left ${
                              active ? "bg-[var(--selected-soft)]" : "hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            <Icon
                              name={opt.icon}
                              size={20}
                              className={`shrink-0 ${active ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}
                            />
                            <span
                              className={`min-w-0 flex-1 whitespace-nowrap text-[15px] ${
                                active ? "font-medium text-[var(--accent)]" : ""
                              }`}
                            >
                              {opt.label}
                            </span>
                            <span className="shrink-0 text-sm tabular-nums text-[var(--dim)]">
                              {typeCounts[opt.key]}
                            </span>
                            <span className="flex w-5 shrink-0 justify-center">
                              {active && <Icon name="check" size={18} className="text-[var(--accent)]" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
              {isOwner && globalCollabAccess && (
                <div className="relative shrink-0">
                  <button
                    type="button"
                    aria-label={`授权，当前全局协作者权限：${collabLabel(globalCollabAccess)}`}
                    aria-expanded={authOpen}
                    onClick={(e) => {
                      if (authOpen) setAuthOpen(false);
                      else {
                        setTypeOpen(false);
                        setSortOpen(false);
                        setMenuAnchor(placementOf(e, "left", "below"));
                        setAuthOpen(true);
                      }
                    }}
                    className={`flex h-9 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-2.5 text-[13px] min-[400px]:text-sm ${
                      authOpen
                        ? "bg-[var(--selected)] font-medium text-[var(--accent)]"
                        : "bg-[var(--sidebar)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <Icon name="shield" size={17} className="hidden shrink-0 min-[400px]:inline-block" />
                    <span className="whitespace-nowrap">授权</span>
                    <Icon name="dropdown" size={16} className="hidden shrink-0 min-[420px]:inline-block" />
                  </button>
                  {authOpen && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setAuthOpen(false)} />
                      <div
                        data-popup-menu
                        role="menu"
                        aria-label="协作者权限（全局）"
                        style={menuStyle(menuAnchor, 272, 232)}
                        className="fixed z-40 overflow-y-auto rounded-2xl bg-[var(--surface)] p-1.5 shadow-[0_4px_20px_rgba(0,0,0,0.3)]"
                      >
                        <p className="px-2.5 pb-0.5 pt-1.5 text-[13px] text-[var(--dim)]">协作者权限（全局）</p>
                        {COLLAB_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            aria-label={`全局协作者权限：${opt.label}`}
                            aria-pressed={globalCollabAccess === opt.value}
                            onClick={() => {
                              setAuthOpen(false);
                              run(
                                () => api.setGlobalCollabAccess({ access: opt.value }),
                                `全局协作者权限已设为${opt.label}`,
                              );
                            }}
                            className="flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-[var(--surface-hover)]"
                          >
                            <span className="min-w-0 flex-1">
                              <span className={`block break-words text-[15px] ${globalCollabAccess === opt.value ? "font-medium text-[var(--accent)]" : ""}`}>
                                {opt.label}
                              </span>
                              <span className="block break-words text-sm text-[var(--dim)]">{opt.desc}</span>
                            </span>
                            {globalCollabAccess === opt.value && (
                              <Icon name="check" size={20} className="shrink-0 text-[var(--accent)]" />
                            )}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
              {baseVisible.length > 0 && (
                <button
                  type="button"
                  aria-label={selectMode ? "退出多选" : "多选"}
                  aria-pressed={selectMode}
                  onClick={() => (selectMode ? clearSelection() : setSelectMode(true))}
                  className={`flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[13px] min-[400px]:text-sm ${
                    selectMode
                      ? "bg-[var(--selected)] font-medium"
                      : "text-[var(--dim)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <Icon name="selectAll" size={17} className="hidden shrink-0 min-[400px]:inline-block" />
                  <span className="whitespace-nowrap">多选</span>
                </button>
              )}
              <button
                type="button"
                aria-label={
                  pendingTransfers.length > 0
                    ? `传输，${pendingTransfers.length} 个进行中${pendingPercent !== null ? `，已完成 ${pendingPercent}%` : ""}，查看进度`
                    : "传输，查看进度"
                }
                aria-expanded={transferOpen}
                onClick={() => {
                  if (!transferOpen) setToast(null);
                  setTransferOpen((v) => !v);
                }}
                className={`relative flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[13px] min-[400px]:text-sm ${
                  transferOpen
                    ? "bg-[var(--selected)] font-medium"
                    : pendingTransfers.length > 0
                      ? "font-medium text-[var(--accent)] hover:bg-[var(--surface-hover)]"
                      : "text-[var(--dim)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                <Icon
                  name="transfer"
                  size={17}
                  className={`hidden shrink-0 min-[400px]:inline-block ${pendingTransfers.length > 0 ? "motion-safe:animate-spin [animation-duration:1.6s]" : ""}`}
                />
                <span className="whitespace-nowrap">传输</span>
                {pendingTransfers.length > 0 && (
                  <span className="absolute -top-2 right-0 z-10 min-w-9 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-center text-xs font-medium tabular-nums text-[var(--on-accent)] ring-2 ring-[var(--surface)]">
                    {pendingPercent !== null ? `${pendingPercent}%` : pendingTransfers.length}
                  </span>
                )}
              </button>
              {isOwner && view === "trash" && !search.trim() && baseVisible.length > 0 && (
                <button
                  type="button"
                  aria-label="清空回收站"
                  onClick={() => setDialog({ type: "emptyTrash" })}
                  className="mr-0.5 h-9 shrink-0 whitespace-nowrap rounded-full px-2.5 text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)] min-[400px]:text-sm"
                >
                  清空回收站
                </button>
              )}
              <div className="relative ml-auto shrink-0">
                <button
                  type="button"
                  aria-label={`排序，当前按${SORT_OPTIONS.find((o) => o.key === sortKey)?.label ?? "名称"}${sortAsc ? "升序" : "降序"}`}
                  aria-expanded={sortOpen}
                  onClick={(e) => {
                    if (sortOpen) setSortOpen(false);
                    else {
                      setTypeOpen(false);
                      setAuthOpen(false);
                      setMenuAnchor(placementOf(e, "right", "below"));
                      setSortOpen(true);
                    }
                  }}
                  className={`flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[13px] min-[400px]:text-sm md:px-2.5 ${
                    sortOpen
                      ? "bg-[var(--selected)] font-medium text-[var(--accent)]"
                      : "text-[var(--dim)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <Icon name="sort" size={18} className="shrink-0" />
                  <span className="hidden whitespace-nowrap sm:inline">
                    {SORT_OPTIONS.find((o) => o.key === sortKey)?.label ?? "名称"}
                    {sortAsc ? "↑" : "↓"}
                  </span>
                </button>
                {sortOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setSortOpen(false)} />
                    <div
                      data-popup-menu
                      role="menu"
                      aria-label="排序菜单"
                      style={menuStyle(menuAnchor, 196, 308)}
                      className="fixed z-40 overflow-y-auto rounded-2xl bg-[var(--surface)] p-1.5 shadow-[0_4px_20px_rgba(0,0,0,0.3)]"
                    >
                      <p className="px-2.5 pb-0.5 pt-1.5 text-[13px] text-[var(--dim)]">排序方式</p>
                      {SORT_OPTIONS.map((opt) => {
                        const active = sortKey === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            aria-label={`按${opt.label}排序`}
                            aria-pressed={active}
                            onClick={() => setSortKey(opt.key)}
                            className={`flex min-h-9 w-full items-center gap-2 rounded-xl px-2.5 py-1 text-left ${
                              active ? "bg-[var(--selected-soft)]" : "hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            <span
                              className={`min-w-0 flex-1 whitespace-nowrap text-[15px] ${
                                active ? "font-medium text-[var(--accent)]" : ""
                              }`}
                            >
                              {opt.label}
                            </span>
                            <span className="flex w-5 shrink-0 justify-center">
                              {active && <Icon name="check" size={18} className="text-[var(--accent)]" />}
                            </span>
                          </button>
                        );
                      })}
                      <div className="mx-1 my-1 border-t border-[var(--border)]" />
                      <p className="px-2.5 pb-0.5 pt-0.5 text-[13px] text-[var(--dim)]">方向</p>
                      {(
                        [
                          [true, "升序", "↑"],
                          [false, "降序", "↓"],
                        ] as [boolean, string, string][]
                      ).map(([asc, label, arrow]) => {
                        const active = sortAsc === asc;
                        return (
                          <button
                            key={label}
                            type="button"
                            aria-label={label}
                            aria-pressed={active}
                            onClick={() => setSortAsc(asc)}
                            className={`flex min-h-9 w-full items-center gap-2 rounded-xl px-2.5 py-1 text-left ${
                              active ? "bg-[var(--selected-soft)]" : "hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            <span
                              className={`min-w-0 flex-1 whitespace-nowrap text-[15px] ${
                                active ? "font-medium text-[var(--accent)]" : ""
                              }`}
                            >
                              {label}
                              <span className="ml-1 text-[var(--dim)]">{arrow}</span>
                            </span>
                            <span className="flex w-5 shrink-0 justify-center">
                              {active && <Icon name="check" size={18} className="text-[var(--accent)]" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
              <div className="flex shrink-0 overflow-hidden rounded-full border border-[var(--border)]" role="group" aria-label="视图切换">
                <button
                  type="button"
                  aria-label="列表视图"
                  onClick={() => setLayout("list")}
                  className={`flex h-9 w-8 items-center justify-center md:w-11 ${layout === "list" ? "bg-[var(--selected)]" : "hover:bg-[var(--surface-hover)]"}`}
                >
                  <Icon name="list" size={18} />
                </button>
                <button
                  type="button"
                  aria-label="网格视图"
                  onClick={() => setLayout("grid")}
                  className={`flex h-9 w-8 items-center justify-center border-l border-[var(--border)] md:w-11 ${layout === "grid" ? "bg-[var(--selected)]" : "hover:bg-[var(--surface-hover)]"}`}
                >
                  <Icon name="grid" size={18} />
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
                  {selectedNodes.every(canModify) && (
                  <button
                    type="button"
                    aria-label="批量重命名"
                    onClick={() => setDialog({ type: "batchRename", nodes: orderedSelected })}
                    className="flex h-11 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-[var(--accent)] hover:bg-[var(--surface)]"
                  >
                    <Icon name="edit" size={18} />
                    <span>批量重命名</span>
                  </button>
                  )}
                  {selectedNodes.every(canModify) && (
                    <>
                      <BarButton icon="copy" label="复制" onClick={() => setDialog({ type: "batchCopy", nodes: orderedSelected })} />
                      <BarButton icon="move" label="移动" onClick={() => setDialog({ type: "batchMove", nodes: orderedSelected })} />
                    </>
                  )}
                  {selectedNodes.every(canModify) && (
                    <BarButton icon="star" label="加星标" onClick={() => run(async () => { for (const n of selectedNodes) await api.setStarred({ id: n.id, starred: true }); }, "已加星标")} />
                  )}
                  <BarButton icon="download" label="下载" onClick={() => { downloadNodes(selectedNodes); clearSelection(); }} />
                  {selectedNodes.every(canModify) && (
                    <BarButton
                      icon="trash"
                      label="移至回收站"
                      onClick={() => run(async () => { for (const n of selectedNodes) await api.trashNode({ id: n.id }); clearSelection(); }, "已移至回收站")}
                    />
                  )}
                </>
              ) : selectedNodes.every(canModify) ? (
                <>
                  <BarButton icon="restore" label="还原" onClick={() => run(async () => { for (const n of selectedNodes) await api.restoreNode({ id: n.id }); clearSelection(); }, "已还原")} />
                  <BarButton icon="trash" label="永久删除" onClick={() => setDialog({ type: "delete", nodes: selectedNodes })} />
                </>
              ) : null}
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
          ) : visible.length === 0 && typeFilter !== "all" && baseVisible.length > 0 ? (
            <div className="flex flex-col items-center px-4 py-16 text-center">
              <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--sidebar)]">
                <Icon
                  name={TYPE_OPTIONS.find((o) => o.key === typeFilter)?.icon ?? "doc"}
                  size={38}
                  className="text-[var(--dim)]"
                />
              </div>
              <h2 className="mt-4 text-lg">
                {typeFilter === "other"
                  ? "这里没有其他类型的文件"
                  : `这里没有${TYPE_OPTIONS.find((o) => o.key === typeFilter)?.label ?? ""}`}
              </h2>
              <p className="mt-1 text-sm text-[var(--dim)]">当前类型筛选下暂无项目。</p>
              <button
                type="button"
                aria-label="清除类型筛选，查看全部"
                onClick={() => setTypeFilter("all")}
                className="mt-5 flex h-9 items-center rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-[var(--on-accent)]"
              >
                查看全部
              </button>
            </div>
          ) : visible.length === 0 ? (
            <EmptyState
              view={search.trim() ? "search" : view}
              inFolder={breadcrumbs.length > 0}
              canCreate={canCreateHere}
              onUpload={() => fileInput.current?.click()}
              onNewFolder={() => setDialog({ type: "folder" })}
            />
          ) : layout === "grid" ? (
            <div className="mt-3 md:mt-1.5">
              {visible.some((n) => n.kind === "folder") && (
                <>
                  <h2 className="px-1 pb-2 pt-1 text-sm font-medium text-[var(--dim)] md:pb-1.5">文件夹</h2>
                  <div className="grid grid-cols-4 gap-2 sm:gap-3 md:grid-cols-5 md:gap-2.5 lg:grid-cols-7 xl:grid-cols-8">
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
                  <h2 className="px-1 pb-2 pt-5 text-sm font-medium text-[var(--dim)] md:pb-1.5 md:pt-4">文件</h2>
                  <div className="grid grid-cols-4 gap-2 sm:gap-3 md:grid-cols-5 md:gap-2.5 lg:grid-cols-7 xl:grid-cols-8">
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
                    <th className="py-2 pl-2 pr-2 font-medium md:py-1.5">名称</th>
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
      {canCreateHere && (
      <div className="fixed bottom-safe-offset-32 right-4 z-40 md:hidden">
        <div className="relative">
          <button
            type="button"
            aria-label="新建"
            aria-expanded={newOpen}
            onClick={(e) => {
              if (newOpen) setNewOpen(false);
              else {
                setMenuAnchor(placementOf(e, "right", "above"));
                setNewOpen(true);
              }
            }}
            className="flex h-14 w-14 items-center justify-center rounded-full bg-[#1a73e8] text-white shadow-[0_4px_14px_rgba(26,115,232,0.45)] active:bg-[#1765cc]"
          >
            <Icon name="plus" size={30} />
          </button>
          {newOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setNewOpen(false)} />
              <div
                data-popup-menu
                role="menu"
                aria-label="新建菜单"
                style={menuStyle(menuAnchor, 240, 200)}
                className="fixed z-40 overflow-y-auto rounded-lg bg-[var(--surface)] py-2 shadow-[0_4px_16px_rgba(0,0,0,0.3)]"
              >
                {newMenuItems}
              </div>
            </>
          )}
        </div>
      </div>
      )}
      {/* pb-safe-offset-12 lifts the nav items just above the Muse/browser
          bottom bar that overlays the page bottom on phones, flush with
          it; the nav background extends down behind that bar. */}
      <nav
        aria-label="云盘导航"
        className="fixed inset-x-0 bottom-0 z-40 flex bg-[var(--sidebar)] pb-safe-offset-12 md:hidden"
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
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-3xl bg-[var(--surface)] pb-safe-offset-20 pt-1 shadow-[0_-4px_24px_rgba(0,0,0,0.3)] md:inset-x-auto md:bottom-auto md:left-[var(--menu-x)] md:top-[var(--menu-y)] md:max-h-[calc(100dvh-16px)] md:w-64 md:rounded-lg md:pb-1.5 md:shadow-[0_4px_20px_rgba(0,0,0,0.35)]"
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
                {canModify(menu.node) && (
                  <>
                    <MenuItem icon="restore" label="还原" onClick={() => { setMenu(null); run(() => api.restoreNode({ id: menu.node.id }), "已还原"); }} />
                    <MenuItem icon="trash" label="永久删除" danger onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "delete", nodes: [n] }); }} />
                  </>
                )}
                {isOwner && (
                  <MenuItem
                    icon="shield"
                    label={`协作者权限：${collabLabel(menu.node.effectiveCollabAccess)}`}
                    hint="单独设置"
                    onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "collab", node: n }); }}
                  />
                )}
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
                {isOwner && (
                  <MenuItem
                    icon="shield"
                    label={`协作者权限：${collabLabel(menu.node.effectiveCollabAccess)}`}
                    hint="单独设置"
                    onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "collab", node: n }); }}
                  />
                )}
                {canModify(menu.node) && (
                  <>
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
                  </>
                )}
                <MenuItem icon="info" label="详情" onClick={() => { const n = menu.node; setMenu(null); setDialog({ type: "details", node: n }); }} />
                {canModify(menu.node) && (
                  <>
                    <div className="my-0.5 border-t border-[var(--border)]" />
                    <MenuItem
                      icon="trash"
                      label="移至回收站"
                      onClick={() => { setMenu(null); run(() => api.trashNode({ id: menu.node.id }), "已移至回收站"); }}
                    />
                  </>
                )}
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
      {dialog?.type === "batchRename" && (
        <BatchRenameDialog
          nodes={dialog.nodes}
          allNodes={nodes}
          onClose={() => setDialog(null)}
          onConfirm={(items) => {
            setDialog(null);
            run(async () => {
              const { renamed } = await api.batchRename({ items });
              clearSelection();
              return renamed;
            }, `已批量重命名 ${items.length} 项`);
          }}
        />
      )}
      {dialog?.type === "move" && (
        <MoveDialog
          items={[dialog.node]}
          mode="move"
          nodes={nodes}
          isWritable={(target) => (target === null ? canCreateIn(null) : canModify(target))}
          onClose={() => setDialog(null)}
          onConfirm={(parentId) => { const id = dialog.node.id; setDialog(null); run(() => api.moveNode({ id, parentId }), "已移动"); }}
        />
      )}
      {dialog?.type === "batchMove" && (
        <MoveDialog
          items={dialog.nodes}
          mode="move"
          nodes={nodes}
          isWritable={(target) => (target === null ? canCreateIn(null) : canModify(target))}
          onClose={() => setDialog(null)}
          onConfirm={(parentId) => {
            const ids = dialog.nodes.map((n) => n.id);
            setDialog(null);
            run(async () => {
              const { moved } = await api.batchMove({ ids, parentId });
              clearSelection();
              return moved;
            }, `已移动 ${ids.length} 项`);
          }}
        />
      )}
      {dialog?.type === "batchCopy" && (
        <MoveDialog
          items={dialog.nodes}
          mode="copy"
          nodes={nodes}
          isWritable={(target) => (target === null ? canCreateIn(null) : canModify(target))}
          onClose={() => setDialog(null)}
          onConfirm={(parentId) => {
            const ids = dialog.nodes.map((n) => n.id);
            setDialog(null);
            run(async () => {
              const { copied } = await api.batchCopy({ ids, parentId });
              clearSelection();
              return copied;
            }, `已复制 ${ids.length} 项`);
          }}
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
          isOwner={isOwner}
          canEditNote={canModify(byId.get(dialog.node.id) ?? dialog.node)}
          onClose={() => setDialog(null)}
          onSaveNote={(note) => run(() => api.setNote({ id: dialog.node.id, note }), "备注已保存")}
          onSetCollab={() => setDialog({ type: "collab", node: byId.get(dialog.node.id) ?? dialog.node })}
        />
      )}
      {dialog?.type === "collab" && (
        <CollabAccessDialog
          node={byId.get(dialog.node.id) ?? dialog.node}
          onClose={() => setDialog(null)}
          onSelect={(access) => {
            const id = dialog.node.id;
            setDialog(null);
            run(
              () => api.setNodeCollabAccess({ id, access }),
              access === null
                ? "已恢复跟随上级/全局权限"
                : `协作者权限已单独设为${collabLabel(access)}`,
            );
          }}
        />
      )}

      {/* ------- preview ------- */}
      {previewNode && (
        <Preview
          node={previewNode}
          siblings={previewSiblings}
          onNavigate={(node) => setPreview(node)}
          canEdit={canModify(previewNode)}
          onClose={() => { setPreview(null); invalidate(); }}
          onDownload={() => void download(previewNode)}
          showToast={showToast}
        />
      )}

      {/* ------- transfer panel (background queue progress) -------
          Desktop: centered over the file/folder content panel, edges aligned
          with it — outer column is max-w-[1320px] centered, sidebar w-56
          (224px), main panel md:mx-3 (12px), so left = centering offset +
          236px and width = column − 248px. Inner px-4/mx-4 matches the
          main panel's md:px-4, so the task table spans the folder grid. */}
      {transferOpen && (
        <>
          <div className="fixed inset-0 z-50 bg-black/40" onClick={() => setTransferOpen(false)} />
          <div
            role="dialog"
            aria-label="传输进度"
            className="fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-3xl bg-[var(--bg)] pb-safe-offset-20 shadow-[0_-4px_24px_rgba(0,0,0,0.3)] md:bottom-auto md:left-[calc((100vw-min(1320px,100vw))/2+236px)] md:right-auto md:top-1/2 md:max-h-[calc(100dvh-48px)] md:w-[calc(min(1320px,100vw)-248px)] md:-translate-y-1/2 md:rounded-3xl md:pb-2 md:shadow-[0_4px_24px_rgba(0,0,0,0.35)]"
          >
            {/* header: title + subtitle left; 全部取消 / 清除… right
                (on phones 清除… wraps to its own row under the title) */}
            <div className="flex flex-wrap items-center gap-2 px-4 pt-4">
              <p className="order-1 min-w-0 flex-1 whitespace-nowrap text-xl font-semibold">
                传输
                <span className="ml-2 text-[13px] font-normal text-[var(--dim)] min-[400px]:text-sm">
                  全部上传与下载进程
                </span>
              </p>
              <button
                type="button"
                aria-label="全部取消"
                disabled={pendingTransfers.length === 0}
                onClick={cancelAllTransfers}
                className="order-2 flex h-10 shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                全部取消
              </button>
              <div className="order-4 w-full pt-1 md:order-3 md:w-auto md:pt-0">
                <button
                  type="button"
                  aria-label="清除已完成/失败记录"
                  disabled={finishedTransfers === 0}
                  onClick={clearFinishedTransfers}
                  className="flex h-10 items-center whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  清除已完成/失败记录
                </button>
              </div>
              <button
                type="button"
                aria-label="关闭传输面板"
                onClick={() => setTransferOpen(false)}
                className="order-3 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-hover)] md:order-4"
              >
                <Icon name="close" size={20} />
              </button>
            </div>
            {/* filter capsules with counts; selected is the dark pill */}
            <div className="flex flex-wrap items-center justify-center gap-2 px-4 pt-3" role="group" aria-label="传输筛选">
              {transferFilters.map((f) => {
                const selected = transferFilter === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    aria-label={`筛选：${f.label}，${f.count} 个`}
                    aria-pressed={selected}
                    onClick={() => setTransferFilter(f.key)}
                    className={`flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 text-sm ${
                      selected
                        ? "border-transparent bg-[var(--text)] font-medium text-[var(--bg)] md:bg-[#e4572e] md:text-white"
                        : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <span className="whitespace-nowrap">{f.label}</span>
                    <span
                      className={`min-w-6 rounded-full px-1 py-0.5 text-center text-xs tabular-nums ${
                        selected
                          ? "bg-[var(--bg)]/25 md:bg-white/25 md:text-white"
                          : "bg-[var(--sidebar)] text-[var(--dim)]"
                      }`}
                    >
                      {f.count}
                    </span>
                  </button>
                );
              })}
            </div>
            {pendingTransfers.length > 0 && pendingPercent !== null && (
              <div className="px-4 pt-3">
                <p className="pb-1.5 text-xs tabular-nums text-[var(--dim)]">
                  {pendingTransfers.length} 个进行中 · {pendingPercent}%
                </p>
                <div
                  role="progressbar"
                  aria-label="全部传输总进度"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pendingPercent}
                  className="h-1.5 overflow-hidden rounded-full bg-[var(--sidebar)]"
                >
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300"
                    style={{ width: `${pendingPercent}%` }}
                  />
                </div>
              </div>
            )}
            {/* task card: empty state or the filtered list; on desktop the
                list is a table （文件/方向/大小/进度/速度·状态/操作） */}
            <div className="mx-4 mb-2 mt-3 overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] md:rounded-2xl">
            {filteredTransfers.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-[1.4rem] bg-gradient-to-br from-[#2f7bff] to-[#7b3ff2] text-white shadow-[0_8px_20px_rgba(63,90,246,0.35)]">
                  <svg
                    width="40"
                    height="40"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M7 17V5" />
                    <path d="M3.5 8.5L7 5l3.5 3.5" />
                    <path d="M17 7v12" />
                    <path d="M13.5 15.5L17 19l3.5-3.5" />
                  </svg>
                </div>
                <p className="mt-5 text-lg font-medium">
                  {transfers.length === 0 ? "暂无传输任务" : "该分类下暂无传输任务"}
                </p>
                <p className="mt-1.5 text-sm text-[var(--dim)]">
                  {transfers.length === 0
                    ? "上传或下载时这里会列出全部进程"
                    : "切换上方筛选查看其他进程"}
                </p>
              </div>
            ) : (
              <>
              <div
                aria-hidden="true"
                className="hidden border-b border-[var(--border)] px-4 py-2.5 text-sm text-[var(--dim)] md:grid md:grid-cols-[minmax(0,2.4fr)_5.5rem_9.5rem_minmax(0,1.8fr)_minmax(0,1.2fr)_5.5rem] md:items-center md:gap-3"
              >
                <span>文件</span>
                <span>方向</span>
                <span>大小</span>
                <span>进度</span>
                <span>速度/状态</span>
                <span className="text-right">操作</span>
              </div>
              <ul className="divide-y divide-[var(--border)]">
                {filteredTransfers.map((t) => {
                  const percent =
                    t.status === "done"
                      ? 100
                      : t.size > 0
                        ? Math.min(100, Math.floor((t.loaded / t.size) * 100))
                        : 0;
                  const statusText =
                    t.status === "queued"
                      ? "等待中"
                      : t.status === "active"
                        ? (t.detail ?? (t.kind === "upload" ? "上传中" : "下载中"))
                        : t.status === "done"
                          ? (t.detail ?? "已完成")
                          : t.status === "error"
                            ? `失败：${t.error ?? "未知错误"}`
                            : "已取消";
                  const eta =
                    t.status === "active" && t.speed > 0 && t.size > t.loaded
                      ? fmtEta((t.size - t.loaded) / t.speed)
                      : "";
                  const shortStatus =
                    t.status === "queued"
                      ? "等待中"
                      : t.status === "active"
                        ? t.kind === "upload"
                          ? "上传中"
                          : "下载中"
                        : t.status === "done"
                          ? "已完成"
                          : t.status === "error"
                            ? "失败"
                            : "已取消";
                  const actionCount =
                    (t.status === "queued" || t.status === "active" ? 1 : 0) +
                    (t.status === "error" || t.status === "canceled" ? 1 : 0) +
                    (t.status !== "queued" && t.status !== "active" ? 1 : 0);
                  return (
                    <li
                      key={t.id}
                      className="relative px-4 py-3 md:grid md:grid-cols-[minmax(0,2.4fr)_5.5rem_9.5rem_minmax(0,1.8fr)_minmax(0,1.2fr)_5.5rem] md:items-center md:gap-3 md:py-2.5 md:hover:bg-[var(--surface-hover)]"
                    >
                      {/* Phone: stacked task card （文件名/状态/方向·大小·状态/进度条+百分比）.
                          Desktop: this wrapper dissolves (md:contents) and each
                          child becomes a table cell in its column. */}
                      <div className="flex min-w-0 flex-col md:contents">
                        <p
                          title={t.name}
                          className={`min-w-0 truncate text-[15px] font-medium md:col-start-1 md:row-start-1 md:pr-0 md:text-sm ${
                            actionCount > 1 ? "pr-20" : "pr-10"
                          }`}
                        >
                          {t.name}
                        </p>
                        <p
                          className={`mt-0.5 break-words text-[13px] md:hidden ${
                            t.status === "error" ? "text-[var(--danger)]" : "text-[var(--dim)]"
                          }`}
                        >
                          {statusText}
                        </p>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] tabular-nums text-[var(--dim)] md:hidden">
                          <span className="flex items-center gap-1">
                            <Icon name={t.kind === "upload" ? "upload" : "download"} size={14} />
                            {t.kind === "upload" ? "上传" : "下载"}
                          </span>
                          <span>
                            {fmtSize(Math.min(t.loaded, t.size))} / {fmtSize(t.size)}
                          </span>
                          <span>{shortStatus}</span>
                          {t.status === "active" && t.speed > 0 && <span>{fmtSpeed(t.speed)}</span>}
                          {eta && <span>{eta}</span>}
                        </p>
                        <span className="hidden items-center gap-1 whitespace-nowrap text-sm md:col-start-2 md:row-start-1 md:flex">
                          <Icon name={t.kind === "upload" ? "upload" : "download"} size={16} />
                          {t.kind === "upload" ? "上传" : "下载"}
                        </span>
                        <span className="hidden whitespace-nowrap text-sm tabular-nums md:col-start-3 md:row-start-1 md:block">
                          {fmtSize(Math.min(t.loaded, t.size))} / {fmtSize(t.size)}
                        </span>
                        <div className="mt-2 flex items-center gap-2 md:col-start-4 md:row-start-1 md:mt-0">
                          <div
                            role="progressbar"
                            aria-label={`${t.name} 传输进度`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={percent}
                            className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--sidebar)] md:h-1.5"
                          >
                            <div
                              className={`h-full rounded-full transition-[width] duration-300 ${
                                t.status === "error" ? "bg-[var(--danger)]" : "bg-[var(--accent)]"
                              }`}
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                          <span className="w-11 shrink-0 text-right text-sm tabular-nums">
                            {percent}%
                          </span>
                        </div>
                        <span
                          className={`hidden min-w-0 break-words text-sm tabular-nums md:col-start-5 md:row-start-1 md:block ${
                            t.status === "error" ? "text-[var(--danger)]" : ""
                          }`}
                        >
                          {t.status === "active" && t.speed > 0
                            ? `${fmtSpeed(t.speed)}${eta ? ` · ${eta}` : ""}`
                            : statusText}
                        </span>
                      </div>
                      <div className="absolute right-2 top-2 flex shrink-0 items-center justify-end md:static md:col-start-6 md:row-start-1">
                        {(t.status === "queued" || t.status === "active") && (
                          <button
                            type="button"
                            aria-label={`取消传输 ${t.name}`}
                            onClick={() => cancelTransfer(t.id)}
                            className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-hover)]"
                          >
                            <Icon name="close" size={20} />
                          </button>
                        )}
                        {(t.status === "error" || t.status === "canceled") && (
                          <button
                            type="button"
                            aria-label={`重试传输 ${t.name}`}
                            onClick={() => retryTransfer(t.id)}
                            className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] hover:bg-[var(--surface-hover)]"
                          >
                            <Icon name="restore" size={20} />
                          </button>
                        )}
                        {t.status !== "queued" && t.status !== "active" && (
                          <button
                            type="button"
                            aria-label={`移除传输记录 ${t.name}`}
                            onClick={() => removeTransfer(t.id)}
                            className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-hover)]"
                          >
                            <Icon name="close" size={20} />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              </>
            )}
            </div>
          </div>
        </>
      )}

      {/* ------- toast ------- */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-safe-offset-40 left-1/2 z-[60] max-w-[calc(100vw-24px)] -translate-x-1/2 rounded-full bg-[#202124] px-5 py-2.5 text-center text-sm text-white shadow-lg md:bottom-6"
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
  hint,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  danger?: boolean;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-label={hint ? `${label}，${hint}` : label}
      onClick={onClick}
      className={`flex min-h-11 w-full items-center gap-3 px-4 text-left text-[15px] active:bg-[var(--surface-hover)] sm:min-h-9 sm:text-sm sm:hover:bg-[var(--surface-hover)] ${danger ? "text-[var(--danger)]" : ""}`}
    >
      <Icon name={icon} size={20} className="shrink-0 text-[var(--dim)]" />
      <span className="min-w-0 flex-1 break-words py-1">{label}</span>
      {hint && (
        <span className="flex shrink-0 items-center gap-0.5 text-sm text-[var(--dim)]">
          {hint}
          <Icon name="chevron" size={16} />
        </span>
      )}
    </button>
  );
}

function BarButton({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-3 text-sm hover:bg-[var(--surface)]"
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

/* ---------------- collaborator permissions ---------------- */
type CollabAccess = NodeT["effectiveCollabAccess"];
const COLLAB_OPTIONS: { value: CollabAccess; label: string; desc: string }[] = [
  { value: "write", label: "全读写", desc: "协作者可查看、下载和修改" },
  { value: "read", label: "只读", desc: "协作者只能查看和下载" },
  { value: "none", label: "关闭", desc: "协作者看不到（单独开放的除外）" },
];
const collabLabel = (a: CollabAccess) =>
  a === "write" ? "全读写" : a === "read" ? "只读" : "关闭";

/** Badge on cards/rows for items with a per-item collaborator setting. */
function CollabBadge({ node, className = "" }: { node: NodeT; className?: string }) {
  if (!node.collabAccess) return null;
  const style =
    node.collabAccess === "write"
      ? "bg-[#c2e7ff] text-[#004a77]"
      : node.collabAccess === "read"
        ? "bg-[#feefc3] text-[#7a4d00]"
        : "bg-[#f9dedc] text-[#8c1d18]";
  const text =
    node.collabAccess === "write"
      ? "协作者全读写"
      : node.collabAccess === "read"
        ? "协作者只读"
        : "协作者不可见";
  return (
    <span
      className={`inline-flex max-w-full items-center gap-0.5 whitespace-nowrap rounded-md px-1 py-0.5 text-[10px] font-medium leading-tight ${style} ${className}`}
    >
      <Icon name="shield" size={11} className="shrink-0" />
      {text}
    </span>
  );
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
      className={`relative flex min-h-[6.5rem] cursor-pointer select-none touch-pan-y flex-col items-center rounded-xl px-1.5 pb-2 pt-3 text-center md:min-h-[5.25rem] md:px-1 md:pb-1.5 md:pt-2 [-webkit-touch-callout:none] ${
        over ? "bg-[var(--selected)] ring-2 ring-[var(--accent)]" : selected ? "bg-[var(--selected-soft)] ring-2 ring-[var(--accent)]" : "bg-[var(--sidebar)] hover:bg-[var(--surface-hover)]"
      }`}
    >
      {selected && <SelectedBadge />}
      <NodeIcon node={node} size={44} />
      <span className="mt-1 line-clamp-2 w-full break-words text-xs font-medium leading-tight sm:text-sm md:mt-0.5 md:text-[13px]">{node.name}</span>
      <CollabBadge node={node} className="mt-1" />
      {node.starred && <Icon name="star" size={14} className="absolute bottom-1.5 left-1.5 text-[var(--dim)]" />}
      {!selectMode && <MoreButton node={node} onMenu={onMenu} />}
    </div>
  );
}

function FileCard({ node, selected, selectMode, finePointer, onClick, onOpen, onLongPress, onMenu }: CardProps) {
  const kind = fileKind(node);
  const lp = useLongPress(onLongPress);
  const [thumbFailed, setThumbFailed] = useState(false);
  const wantThumb = isImageNode(node) && !thumbFailed;
  const thumbQuery = useQuery({
    queryKey: ["thumbUrl", node.id, node.modifiedAt],
    queryFn: () => api.getFileUrl({ id: node.id, recordAccess: false }),
    enabled: wantThumb,
    staleTime: 10 * 60 * 1000,
    retry: 1,
  });
  const thumbUrl = wantThumb ? thumbQuery.data?.url : undefined;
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
      <div className="relative mx-1.5 mt-1.5 flex h-20 flex-col items-center justify-center gap-1 overflow-hidden rounded-lg bg-[var(--surface)] px-1 sm:h-28 md:mx-1 md:mt-1 md:h-[4.25rem] md:gap-0.5">
        {thumbUrl ? (
          <>
            <img
              src={thumbUrl}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => setThumbFailed(true)}
              className="absolute inset-0 h-full w-full object-cover"
            />
            <span className="absolute bottom-1 left-1 max-w-[calc(100%-0.5rem)] truncate whitespace-nowrap rounded bg-black/50 px-1 py-px text-[10px] tracking-tight text-white">
              {fmtSize(node.size)}
            </span>
          </>
        ) : (
          <>
            <NodeIcon node={node} size={40} />
            <span className="max-w-full truncate whitespace-nowrap text-[10px] tracking-tight text-[var(--dim)] sm:text-[11px]">
              {kind.label} · {fmtSize(node.size)}
            </span>
          </>
        )}
      </div>
      <div className="line-clamp-2 min-h-[2em] break-words px-1.5 pt-1.5 text-center text-xs font-medium leading-tight sm:text-sm md:px-1 md:pt-1 md:text-[13px]">
        {node.name}
      </div>
      <div className="flex items-center justify-center gap-1 truncate px-1 pb-1 pt-0.5 text-[11px] text-[var(--dim)] md:pb-1.5 md:pt-0">
        {node.starred && <Icon name="star" size={12} className="shrink-0" />}
        <span className="truncate">{fmtDate(node.modifiedAt)} 修改</span>
      </div>
      {node.collabAccess && (
        <div className="flex justify-center px-1 pb-2 md:pb-1.5">
          <CollabBadge node={node} />
        </div>
      )}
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
      <td className="max-w-[46vw] py-2 pl-2 pr-2 md:py-1">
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
          <CollabBadge node={node} className="shrink-0" />
          {node.starred && <Icon name="star" size={16} className="shrink-0 text-[var(--dim)]" />}
        </span>
      </td>
      <td className="hidden max-w-[180px] truncate px-2 py-2 text-[var(--dim)] sm:table-cell md:py-1">{path}</td>
      <td className="whitespace-nowrap px-2 py-2 text-[var(--dim)] md:py-1">{fmtDate(node.modifiedAt)}</td>
      <td className="hidden whitespace-nowrap px-2 py-2 text-[var(--dim)] md:table-cell md:py-1">
        {node.kind === "file" ? fmtSize(node.size) : "—"}
      </td>
      <td className="px-2 py-2 md:py-1">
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
  canCreate,
  onUpload,
  onNewFolder,
}: {
  view: View | "search";
  inFolder: boolean;
  canCreate: boolean;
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
      {view === "drive" && canCreate && (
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

function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label={title}
        className={`max-h-[92dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] px-6 pb-safe-offset-20 pt-6 shadow-xl sm:rounded-3xl sm:pb-6 ${wide ? "max-w-lg" : "max-w-md"}`}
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

type BatchRenameMode = "sequence" | "replace" | "affix";

/** Split "照片.jpg" into base + ".jpg"; folders and dotfiles keep the whole name as base. */
function splitName(node: NodeT): { base: string; ext: string } {
  if (node.kind === "folder") return { base: node.name, ext: "" };
  const dot = node.name.lastIndexOf(".");
  return dot > 0
    ? { base: node.name.slice(0, dot), ext: node.name.slice(dot) }
    : { base: node.name, ext: "" };
}

function BatchRenameDialog({
  nodes,
  allNodes,
  onClose,
  onConfirm,
}: {
  nodes: NodeT[];
  allNodes: NodeT[];
  onClose: () => void;
  onConfirm: (items: { id: number; name: string }[]) => void;
}) {
  const [mode, setMode] = useState<BatchRenameMode>("sequence");
  const [seqPrefix, setSeqPrefix] = useState("");
  const [affixPrefix, setAffixPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [start, setStart] = useState("1");
  const [digits, setDigits] = useState(3);
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  // Manual order for numbering: starts as the selection order, then the user
  // can drag rows or tap 上移/下移; sequence numbers follow this order.
  const [ordered, setOrdered] = useState<NodeT[]>(() => nodes);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const dragRef = useRef<{ id: number; pointerId: number } | null>(null);

  const moveRow = (index: number, delta: number) => {
    setOrdered((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(index, 1);
      if (!item) return prev;
      next.splice(target, 0, item);
      return next;
    });
  };

  const onHandlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>, id: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { id, pointerId: e.pointerId };
    setDraggingId(id);
  };

  const onHandlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>, id: number) => {
    const drag = dragRef.current;
    const list = listRef.current;
    if (!drag || drag.id !== id || drag.pointerId !== e.pointerId || !list) return;
    // Nudge-scroll the preview list when dragging near its edges.
    const listRect = list.getBoundingClientRect();
    if (e.clientY < listRect.top + 36) list.scrollTop -= 10;
    else if (e.clientY > listRect.bottom - 36) list.scrollTop += 10;
    const rowEls = Array.from(list.querySelectorAll<HTMLElement>("[data-batch-row]"));
    let target = rowEls.length - 1;
    for (let i = 0; i < rowEls.length; i++) {
      const rect = rowEls[i]?.getBoundingClientRect();
      if (rect && e.clientY < rect.top + rect.height / 2) {
        target = i;
        break;
      }
    }
    setOrdered((prev) => {
      const current = prev.findIndex((n) => n.id === id);
      if (current < 0 || current === target) return prev;
      const next = [...prev];
      const [item] = next.splice(current, 1);
      if (!item) return prev;
      next.splice(target, 0, item);
      return next;
    });
  };

  const endDrag = (e: ReactPointerEvent<HTMLButtonElement>, id: number) => {
    if (dragRef.current?.id !== id || dragRef.current.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDraggingId(null);
  };

  const preview = useMemo(() => {
    const startNum = Math.max(0, Math.floor(Number(start)) || 0);
    const batchIds = new Set(ordered.map((n) => n.id));
    const rows = ordered.map((node, i) => {
      const { base, ext } = splitName(node);
      let newBase: string;
      if (mode === "sequence") {
        newBase = `${seqPrefix}${String(startNum + i).padStart(digits, "0")}`;
      } else if (mode === "replace") {
        newBase = find ? base.split(find).join(replace) : base;
      } else {
        newBase = `${affixPrefix}${base}${suffix}`;
      }
      return { node, newBase, newName: `${newBase}${ext}`, problem: "" };
    });
    // Mirror the server's checks so conflicts show before applying.
    const seen = new Map<string, number>();
    for (const row of rows) {
      const key = `${row.node.parentId ?? "root"} ${row.newName}`;
      if (!row.newBase.trim()) {
        row.problem = "新名称为空";
      } else if (row.newName.length > 255) {
        row.problem = "新名称太长";
      } else if (seen.has(key)) {
        row.problem = "与所选项目的新名称重复";
      } else if (
        allNodes.some(
          (n) =>
            !batchIds.has(n.id) &&
            !n.trashed &&
            n.parentId === row.node.parentId &&
            n.name === row.newName,
        )
      ) {
        row.problem = "与同目录现有项目重名";
      }
      seen.set(key, row.node.id);
    }
    return rows;
  }, [ordered, allNodes, mode, seqPrefix, affixPrefix, suffix, start, digits, find, replace]);

  const problems = preview.filter((r) => r.problem);
  const changed = preview.filter((r) => r.newName !== r.node.name);
  const canApply = problems.length === 0 && changed.length > 0;

  const inputCls =
    "mt-1 h-11 w-full rounded-lg border border-[var(--border)] bg-transparent px-3 text-base outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]";
  const labelCls = "block text-sm text-[var(--dim)]";

  return (
    <Modal title={`批量重命名（${nodes.length} 项）`} onClose={onClose} wide>
      <div className="mt-4 flex rounded-full bg-[var(--sidebar)] p-1" role="group" aria-label="重命名方式">
        {(
          [
            ["sequence", "统一命名"],
            ["replace", "查找替换"],
            ["affix", "加前缀/后缀"],
          ] as [BatchRenameMode, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-label={label}
            aria-pressed={mode === key}
            onClick={() => setMode(key)}
            className={`h-9 flex-1 rounded-full text-sm ${mode === key ? "bg-[var(--surface)] font-medium shadow" : "text-[var(--dim)]"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "sequence" && (
        <div className="mt-4 space-y-3">
          <div>
            <label htmlFor="br-prefix" className={labelCls}>名称前缀（序号自动接在后面）</label>
            <input
              id="br-prefix"
              aria-label="名称前缀"
              value={seqPrefix}
              onChange={(e) => setSeqPrefix(e.target.value)}
              placeholder="如：照片-（生成 照片-001、照片-002…）"
              className={inputCls}
            />
          </div>
          <div className="flex gap-3">
            <div className="flex-1">
              <label htmlFor="br-start" className={labelCls}>起始序号</label>
              <input
                id="br-start"
                aria-label="起始序号"
                type="number"
                min={0}
                value={start}
                onChange={(e) => setStart(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="flex-1">
              <label htmlFor="br-digits" className={labelCls}>序号位数</label>
              <select
                id="br-digits"
                aria-label="序号位数"
                value={digits}
                onChange={(e) => setDigits(Number(e.target.value))}
                className={`${inputCls} appearance-none`}
              >
                <option value={1}>1 位（1、2、3）</option>
                <option value={2}>2 位（01、02）</option>
                <option value={3}>3 位（001、002）</option>
                <option value={4}>4 位（0001）</option>
              </select>
            </div>
          </div>
          <p className="text-xs text-[var(--dim)]">按下方预览列表的顺序编号，文件扩展名保持不变。拖拽每行左侧手柄，或点右侧上移/下移按钮，即可手动调整位置，序号会实时重算。</p>
        </div>
      )}

      {mode === "replace" && (
        <div className="mt-4 space-y-3">
          <div>
            <label htmlFor="br-find" className={labelCls}>查找</label>
            <input
              id="br-find"
              aria-label="查找"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder="要替换掉的文字"
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="br-replace" className={labelCls}>替换为</label>
            <input
              id="br-replace"
              aria-label="替换为"
              value={replace}
              onChange={(e) => setReplace(e.target.value)}
              placeholder="留空表示删除"
              className={inputCls}
            />
          </div>
          <p className="text-xs text-[var(--dim)]">只替换文件名部分，扩展名保持不变。</p>
        </div>
      )}

      {mode === "affix" && (
        <div className="mt-4 space-y-3">
          <div>
            <label htmlFor="br-affix-prefix" className={labelCls}>添加前缀</label>
            <input
              id="br-affix-prefix"
              aria-label="添加前缀"
              value={affixPrefix}
              onChange={(e) => setAffixPrefix(e.target.value)}
              placeholder="加在原名称前面"
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="br-affix-suffix" className={labelCls}>添加后缀</label>
            <input
              id="br-affix-suffix"
              aria-label="添加后缀"
              value={suffix}
              onChange={(e) => setSuffix(e.target.value)}
              placeholder="加在原名称后面（扩展名前）"
              className={inputCls}
            />
          </div>
        </div>
      )}

      <div className="mt-4">
        <p className="text-sm text-[var(--dim)]">
          预览
          {changed.length > 0 && ` · ${changed.length} 项将改名`}
          {preview.length - changed.length > 0 && ` · ${preview.length - changed.length} 项不变`}
        </p>
        <ul ref={listRef} className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-[var(--border)] py-1 sm:max-h-80">
          {preview.map(({ node, newName, problem }, index) => (
            <li
              key={node.id}
              data-batch-row={node.id}
              className={`flex items-center gap-1 px-1.5 py-1 text-sm ${draggingId === node.id ? "relative z-10 bg-[var(--selected-soft)] shadow" : ""}`}
            >
              <button
                type="button"
                aria-label={`拖拽调整位置：${node.name}（当前第 ${index + 1} 位）`}
                title="拖拽调整位置"
                onPointerDown={(e) => onHandlePointerDown(e, node.id)}
                onPointerMove={(e) => onHandlePointerMove(e, node.id)}
                onPointerUp={(e) => endDrag(e, node.id)}
                onPointerCancel={(e) => endDrag(e, node.id)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowUp") { e.preventDefault(); moveRow(index, -1); }
                  if (e.key === "ArrowDown") { e.preventDefault(); moveRow(index, 1); }
                }}
                className="flex h-11 w-9 shrink-0 touch-none cursor-grab items-center justify-center rounded-full text-[var(--dim)] active:cursor-grabbing"
              >
                <Icon name="drag" size={22} />
              </button>
              <span aria-hidden="true" className="w-6 shrink-0 text-center text-xs tabular-nums text-[var(--dim)]">{index + 1}</span>
              <span className="shrink-0"><NodeIcon node={node} size={20} /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[var(--dim)]" title={node.name}>{node.name}</span>
                <span
                  className={`block truncate ${problem ? "font-medium text-[var(--danger)]" : newName === node.name ? "text-[var(--dim)]" : "font-medium"}`}
                  title={problem ? `${newName}（${problem}）` : newName}
                >
                  <span aria-hidden="true" className="text-[var(--dim)]">→ </span>
                  {newName}
                  {problem && <span className="block text-xs font-normal">{problem}</span>}
                </span>
              </span>
              <button
                type="button"
                aria-label={`上移：${node.name}`}
                title="上移"
                disabled={index === 0}
                onClick={() => moveRow(index, -1)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-hover)] disabled:opacity-25"
              >
                <Icon name="arrowUp" size={24} />
              </button>
              <button
                type="button"
                aria-label={`下移：${node.name}`}
                title="下移"
                disabled={index === preview.length - 1}
                onClick={() => moveRow(index, 1)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-hover)] disabled:opacity-25"
              >
                <Icon name="arrowDown" size={24} />
              </button>
            </li>
          ))}
        </ul>
        {problems.length > 0 && (
          <p className="mt-2 text-sm text-[var(--danger)]">
            有 {problems.length} 项新名称有问题（见上方标红），调整后再应用。
          </p>
        )}
        {problems.length === 0 && changed.length === 0 && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            {mode === "replace" && !find ? "输入要查找的文字后，这里会显示改名预览。" : "当前规则不会改变任何名称。"}
          </p>
        )}
      </div>

      <div className="mt-6 flex justify-end gap-2">
        <button type="button" aria-label="取消" onClick={onClose} className="h-10 rounded-full px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]">
          取消
        </button>
        <button
          type="button"
          aria-label="应用批量重命名"
          disabled={!canApply}
          onClick={() => onConfirm(preview.map((r) => ({ id: r.node.id, name: r.newName })))}
          className="h-10 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)] disabled:opacity-40"
        >
          应用重命名
        </button>
      </div>
    </Modal>
  );
}

function MoveDialog({
  items,
  mode,
  nodes,
  isWritable,
  onClose,
  onConfirm,
}: {
  items: NodeT[];
  mode: "move" | "copy";
  nodes: NodeT[];
  isWritable: (target: NodeT | null) => boolean;
  onClose: () => void;
  onConfirm: (parentId: number | null) => void;
}) {
  const verb = mode === "move" ? "移动" : "复制";
  const first = items[0];
  const [target, setTarget] = useState<number | null>(first?.parentId ?? null);
  const subtree = useMemo(() => {
    const ids = new Set(items.map((n) => n.id));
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
  }, [items, nodes]);

  const rows: { folder: NodeT; depth: number }[] = [];
  const walk = (parentId: number | null, depth: number) => {
    for (const n of nodes.filter((x) => x.kind === "folder" && !x.trashed && x.parentId === parentId && !subtree.has(x.id))) {
      rows.push({ folder: n, depth });
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);

  const title =
    items.length === 1 && first ? `将“${first.name}”${verb}到` : `将 ${items.length} 项${verb}到`;
  const confirmDisabled =
    mode === "move" && items.every((n) => n.parentId === target);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="mt-4 max-h-[45vh] overflow-y-auto rounded-xl border border-[var(--border)] py-1">
        <button
          type="button"
          aria-label={`${verb}到我的文件`}
          disabled={!isWritable(null)}
          onClick={() => setTarget(null)}
          className={`flex h-11 w-full items-center gap-3 px-3 text-left text-sm disabled:opacity-40 ${target === null ? "bg-[var(--selected-soft)] font-medium" : "hover:bg-[var(--surface-hover)]"}`}
        >
          <Icon name="folder" size={20} className="text-[#f9ab00]" /> 我的文件
          {!isWritable(null) && <span className="text-xs text-[var(--dim)]">协作者只读</span>}
          {target === null && <Icon name="check" size={18} className="ml-auto text-[var(--accent)]" />}
        </button>
        {rows.map(({ folder, depth }) => (
          <button
            key={folder.id}
            type="button"
            aria-label={`${verb}到 ${folder.name}`}
            disabled={!isWritable(folder)}
            onClick={() => setTarget(folder.id)}
            style={{ paddingLeft: 12 + depth * 24 }}
            className={`flex h-11 w-full items-center gap-3 pr-3 text-left text-sm disabled:opacity-40 ${target === folder.id ? "bg-[var(--selected-soft)] font-medium" : "hover:bg-[var(--surface-hover)]"}`}
          >
            <NodeIcon node={folder} size={22} />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            {!isWritable(folder) && <span className="shrink-0 text-xs text-[var(--dim)]">协作者只读</span>}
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
          aria-label={`${verb}到此处`}
          disabled={confirmDisabled}
          onClick={() => onConfirm(target)}
          className="h-11 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)] disabled:opacity-40"
        >
          {verb}到此处
        </button>
      </div>
    </Modal>
  );
}

function CollabAccessDialog({
  node,
  onClose,
  onSelect,
}: {
  node: NodeT;
  onClose: () => void;
  onSelect: (access: CollabAccess | null) => void;
}) {
  return (
    <Modal title="协作者权限" onClose={onClose}>
      <div className="mt-4 flex items-center gap-3">
        <NodeIcon node={node} size={36} />
        <p className="min-w-0 flex-1 break-words font-medium">{node.name}</p>
        <CollabBadge node={node} />
      </div>
      <p className="mt-3 text-sm text-[var(--dim)]">
        单独设置只影响{node.kind === "folder" ? "这个文件夹和里面未单独设置的项目" : "这个文件"}，优先于全局权限。
      </p>
      <div className="mt-4 space-y-1" role="group" aria-label="单独设置协作者权限">
        <button
          type="button"
          aria-label="跟随上级或全局权限"
          aria-pressed={node.collabAccess === null}
          onClick={() => onSelect(null)}
          className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-[var(--surface-hover)]"
        >
          <span className="min-w-0 flex-1">
            <span className={`block text-base ${node.collabAccess === null ? "font-medium text-[var(--accent)]" : ""}`}>
              跟随上级/全局
            </span>
            <span className="block text-sm text-[var(--dim)]">
              当前生效：{collabLabel(node.effectiveCollabAccess)}
            </span>
          </span>
          {node.collabAccess === null && <Icon name="check" size={20} className="shrink-0 text-[var(--accent)]" />}
        </button>
        {COLLAB_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            aria-label={`单独设置协作者权限：${opt.label}`}
            aria-pressed={node.collabAccess === opt.value}
            onClick={() => onSelect(opt.value)}
            className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-[var(--surface-hover)]"
          >
            <span className="min-w-0 flex-1">
              <span className={`block text-base ${node.collabAccess === opt.value ? "font-medium text-[var(--accent)]" : ""}`}>
                {opt.label}
              </span>
              <span className="block break-words text-sm text-[var(--dim)]">{opt.desc}</span>
            </span>
            {node.collabAccess === opt.value && (
              <Icon name="check" size={20} className="shrink-0 text-[var(--accent)]" />
            )}
          </button>
        ))}
      </div>
      <div className="mt-6 flex justify-end">
        <button type="button" aria-label="取消" onClick={onClose} className="h-10 rounded-full px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]">
          取消
        </button>
      </div>
    </Modal>
  );
}

function DetailsDialog({
  node,
  path,
  isOwner,
  canEditNote,
  onClose,
  onSaveNote,
  onSetCollab,
}: {
  node: NodeT;
  path: string;
  isOwner: boolean;
  canEditNote: boolean;
  onClose: () => void;
  onSaveNote: (note: string) => void;
  onSetCollab: () => void;
}) {
  const [note, setNote] = useState(node.note);
  const kind = fileKind(node);
  // Audio bitrate: average estimated from file size × 8 ÷ duration, the
  // same estimate as the music player. Duration comes from a hidden
  // metadata-only <audio> probe; until it is known (or if it never loads)
  // the row shows — rather than a made-up number. recordAccess=false:
  // opening 详情 is not opening the file, so 最近打开 must not move.
  const isAudio = isAudioNode(node);
  const [audioDuration, setAudioDuration] = useState<{ id: number; seconds: number } | null>(null);
  const audioUrlQuery = useQuery({
    queryKey: ["audioMetaUrl", node.id, node.modifiedAt],
    queryFn: () => api.getFileUrl({ id: node.id, recordAccess: false }),
    enabled: isAudio,
    staleTime: 10 * 60 * 1000,
    retry: 1,
  });
  const duration = audioDuration?.id === node.id ? audioDuration.seconds : 0;
  const bitrate =
    Number.isFinite(duration) && duration > 0 && node.size > 0
      ? `${Math.round((node.size * 8) / duration / 1000)} kbps`
      : "—";
  const rows: [string, string][] = [
    ["类型", kind.label],
    ...(node.kind === "file" ? ([["大小", fmtSize(node.size)]] as [string, string][]) : []),
    ...(isAudio ? ([["比特率", bitrate]] as [string, string][]) : []),
    ["位置", path],
    ["创建时间", new Date(node.createdAt).toLocaleString("zh-CN")],
    ["修改时间", new Date(node.modifiedAt).toLocaleString("zh-CN")],
    ...(node.accessedAt ? ([["最近打开", new Date(node.accessedAt).toLocaleString("zh-CN")]] as [string, string][]) : []),
    ["星标", node.starred ? "已加星标" : "未加星标"],
    [
      "协作者权限",
      `${collabLabel(node.effectiveCollabAccess)}${node.collabAccess ? "（单独设置）" : "（跟随上级/全局）"}`,
    ],
  ];
  return (
    <Modal title="详情" onClose={onClose}>
      <div className="mt-4 flex items-center gap-3">
        <NodeIcon node={node} size={40} />
        <p className="min-w-0 flex-1 break-words font-medium">{node.name}</p>
      </div>
      {isAudio && audioUrlQuery.data?.url && (
        <audio
          src={audioUrlQuery.data.url}
          preload="metadata"
          aria-hidden="true"
          className="hidden"
          onLoadedMetadata={(e) =>
            setAudioDuration({ id: node.id, seconds: e.currentTarget.duration || 0 })
          }
          onDurationChange={(e) =>
            setAudioDuration({ id: node.id, seconds: e.currentTarget.duration || 0 })
          }
          onError={() => setAudioDuration(null)}
        />
      )}
      <dl className="mt-5 space-y-3 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-4">
            <dt className="w-20 shrink-0 text-[var(--dim)]">{k}</dt>
            <dd className="min-w-0 break-words tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {isOwner && (
        <button
          type="button"
          aria-label={`协作者权限：${collabLabel(node.effectiveCollabAccess)}，单独设置`}
          onClick={onSetCollab}
          className="mt-4 flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left hover:bg-[var(--surface-hover)]"
        >
          <Icon name="shield" size={22} className="shrink-0 text-[var(--dim)]" />
          <span className="min-w-0 flex-1 truncate">
            协作者权限：{collabLabel(node.effectiveCollabAccess)}
          </span>
          <span className="flex shrink-0 items-center gap-0.5 text-sm text-[var(--dim)]">
            单独设置
            <Icon name="chevron" size={16} />
          </span>
        </button>
      )}
      <div className="mt-5">
        <label htmlFor="node-note" className="text-sm text-[var(--dim)]">
          备注
        </label>
        <textarea
          {...FIELDS.setNote.note}
          id="node-note"
          aria-label="备注"
          value={note}
          readOnly={!canEditNote}
          placeholder={canEditNote ? "添加备注，之后可用搜索框按备注查找" : "暂无备注"}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          className="mt-2 w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)]"
        />
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" aria-label="关闭详情" onClick={onClose} className="h-10 rounded-full px-5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--selected-soft)]">
          关闭
        </button>
        {canEditNote && (
        <button
          type="button"
          aria-label="保存备注"
          disabled={note.trim() === node.note}
          onClick={() => onSaveNote(note.trim())}
          className="h-10 rounded-full bg-[var(--accent)] px-6 text-sm font-medium text-[var(--on-accent)] disabled:opacity-40"
        >
          保存备注
        </button>
        )}
      </div>
    </Modal>
  );
}

/* ---------------- audio player ---------------- */
function fmtPlaybackTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/**
 * Music preview box: play/pause + draggable progress bar, with the file's
 * real info (bitrate, format, size, duration) on the very bottom line.
 * Bitrate is the average estimated from file size × 8 ÷ duration.
 */
function AudioPlayer({ node, url }: { node: NodeT; url: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const ext = (node.name.split(".").pop() ?? "").toUpperCase();
  const format = ext && ext !== node.name.toUpperCase() ? ext : "音频";
  // Average bitrate estimated from the real file size and duration;
  // null until the duration is known, so no made-up number is shown.
  const bitrateKbps =
    Number.isFinite(duration) && duration > 0 && node.size > 0
      ? Math.round((node.size * 8) / duration / 1000)
      : null;

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused || audio.ended) {
      if (audio.ended) audio.currentTime = 0;
      setError(null);
      audio.play().catch(() => setError("无法播放此音频，可下载后播放。"));
    } else {
      audio.pause();
    }
  };

  const seek = (value: number) => {
    const audio = audioRef.current;
    setCurrent(value);
    if (audio && Number.isFinite(value)) audio.currentTime = value;
  };

  return (
    <div className="w-full max-w-md rounded-3xl border border-white/10 bg-white/[0.07] px-4 py-4 shadow-2xl">
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        aria-label={node.name}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setError("无法播放此音频，可下载后播放。")}
      />
      <div className="flex items-center gap-3">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white/10">
          <NodeIcon node={node} size={40} />
        </div>
        <p className="min-w-0 flex-1 truncate text-base font-medium" title={node.name}>
          {node.name}
        </p>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          aria-label={playing ? "暂停播放" : "播放音乐"}
          onClick={toggle}
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#a8c7fa] text-[#062e6f] hover:bg-[#c2d9fc] active:bg-[#c2d9fc]"
        >
          <Icon name={playing ? "pause" : "play"} size={26} />
        </button>
        <span className="w-11 shrink-0 text-right text-xs tabular-nums text-white/75">
          {fmtPlaybackTime(current)}
        </span>
        <input
          type="range"
          aria-label="播放进度"
          aria-valuetext={`${fmtPlaybackTime(current)} / ${fmtPlaybackTime(duration)}`}
          min={0}
          max={duration > 0 ? duration : 0}
          step={0.1}
          value={Math.min(current, duration || current)}
          disabled={duration <= 0}
          onChange={(e) => seek(Number(e.target.value))}
          className="h-11 min-w-0 flex-1 cursor-pointer accent-[#a8c7fa] disabled:cursor-default disabled:opacity-40"
        />
        <span className="w-11 shrink-0 text-xs tabular-nums text-white/75">
          {duration > 0 ? fmtPlaybackTime(duration) : "--:--"}
        </span>
      </div>

      {error && <p className="mt-1 text-center text-xs text-[#f2b8b5]">{error}</p>}

      {/* File info, always the bottom line of the player box:
          bitrate · format · size · duration. */}
      <div className="mt-2 flex items-baseline gap-2 border-t border-white/10 pt-2.5 text-xs text-white/65">
        <span className="min-w-0 flex-1 truncate tabular-nums">
          {bitrateKbps !== null ? `${bitrateKbps} kbps` : "— kbps"}
        </span>
        <span className="shrink-0 tabular-nums">
          {format} · {fmtSize(node.size)}
          {duration > 0 ? ` · ${fmtPlaybackTime(duration)}` : ""}
        </span>
      </div>
    </div>
  );
}

/* ---------------- preview ---------------- */
function Preview({
  node,
  siblings,
  onNavigate,
  canEdit,
  onClose,
  onDownload,
  showToast,
}: {
  node: NodeT;
  /** Same-folder images in display order; empty for non-image previews. */
  siblings: NodeT[];
  onNavigate: (node: NodeT) => void;
  canEdit: boolean;
  onClose: () => void;
  onDownload: () => void;
  showToast: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const urlQuery = useQuery({
    queryKey: ["fileUrl", node.id],
    queryFn: () => api.getFileUrl({ id: node.id }),
    staleTime: Infinity,
  });
  const url = urlQuery.data?.url;
  const ext = (node.name.split(".").pop() ?? "").toLowerCase();
  // SVG uploads are stored as application/octet-stream (active content is
  // never served inline), so fall back to the extension: an <img> cannot
  // execute SVG script, and HTML falls through to the textarea below.
  const isImage =
    node.mimeType.startsWith("image/") ||
    ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic", "avif"].includes(ext);
  const isPdf = node.mimeType === "application/pdf" || ext === "pdf";
  // Extension fallback (like image/audio): desktop uploads may carry no
  // MIME type, and such a video must still open in the player.
  const isVideo =
    node.mimeType.startsWith("video/") ||
    ["mp4", "mov", "m4v", "webm", "mkv", "avi", "3gp", "ogv"].includes(ext);
  const isAudio =
    node.mimeType.startsWith("audio/") ||
    ["mp3", "wav", "m4a", "flac", "ogg", "aac", "opus", "wma"].includes(ext);
  const isText =
    node.mimeType.startsWith("text/") ||
    ["txt", "md", "json", "csv", "log", "js", "ts", "tsx", "py", "html", "htm", "xhtml", "css", "xml", "yml", "yaml"].includes(ext);

  /* ---- continuous image preview: 上一张 / 下一张 within the folder ---- */
  const imageIndex = siblings.findIndex((n) => n.id === node.id);
  const imageTotal = siblings.length;
  const prevNode = imageIndex > 0 ? siblings[imageIndex - 1] : undefined;
  const nextNode =
    imageIndex >= 0 && imageIndex < imageTotal - 1 ? siblings[imageIndex + 1] : undefined;
  const goPrev = () => { if (prevNode) onNavigate(prevNode); };
  const goNext = () => { if (nextNode) onNavigate(nextNode); };

  /* Keyboard ←/→ switch images (the app-level shortcut handler already
     stands down while a preview is open). */
  useEffect(() => {
    if (!isImage || imageTotal < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && prevNode) {
        e.preventDefault();
        onNavigate(prevNode);
      } else if (e.key === "ArrowRight" && nextNode) {
        e.preventDefault();
        onNavigate(nextNode);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isImage, imageTotal, prevNode, nextNode, onNavigate]);

  /* Preload the neighbouring images (URL into the query cache, bytes into
     the browser cache) so swiping to them renders instantly. Neighbours
     are fetched with recordAccess=false: merely being next in line is not
     a view, so they must not jump to the top of 最近. */
  useEffect(() => {
    if (!isImage) return;
    for (const neighbor of [prevNode, nextNode]) {
      if (!neighbor) continue;
      void queryClient
        .prefetchQuery({
          queryKey: ["fileUrl", neighbor.id],
          queryFn: () => api.getFileUrl({ id: neighbor.id, recordAccess: false }),
          staleTime: Infinity,
        })
        .then(() => {
          const data = queryClient.getQueryData<{ url: string }>(["fileUrl", neighbor.id]);
          if (data?.url) {
            const img = new Image();
            img.src = data.url;
          }
        })
        .catch(() => undefined);
    }
  }, [isImage, prevNode, nextNode, queryClient]);

  /* A navigated-to image serves its URL from the preload cache, so its
     urlQuery never runs and never records the view. Record it explicitly
     (the first-opened image is already recorded by its own urlQuery). */
  const firstPreviewId = useRef(node.id);
  useEffect(() => {
    if (!isImage || node.id === firstPreviewId.current) return;
    void api.getFileUrl({ id: node.id }).catch(() => undefined);
  }, [isImage, node.id]);

  /* Swipe left/right (touch, or mouse drag) to switch images. Vertical
     movement stays a scroll (touch-pan-y on the container); a second
     finger (pinch) cancels the gesture. Swipes starting on a button are
     left to that button so a tap can never navigate twice. */
  const swipeStart = useRef<{ x: number; y: number; t: number } | null>(null);
  const activePointers = useRef(0);
  const onSwipePointerDown = (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    activePointers.current += 1;
    swipeStart.current =
      activePointers.current > 1 ? null : { x: e.clientX, y: e.clientY, t: Date.now() };
  };
  const onSwipePointerUp = (e: ReactPointerEvent) => {
    activePointers.current = Math.max(0, activePointers.current - 1);
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || activePointers.current > 0) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Date.now() - start.t > 1000) return;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) goNext();
    else goPrev();
  };
  const onSwipePointerCancel = () => {
    activePointers.current = Math.max(0, activePointers.current - 1);
    swipeStart.current = null;
  };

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
        {isImage && imageIndex >= 0 && (
          <span className="shrink-0 text-sm tabular-nums text-white/70">
            {imageIndex + 1}/{imageTotal}
          </span>
        )}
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

      <div
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-auto px-3 pb-safe-offset-20 md:px-8 md:pb-safe-offset-4 ${
          isImage && imageTotal > 1 ? "touch-pan-y select-none [-webkit-touch-callout:none]" : ""
        }`}
        {...(isImage && imageTotal > 1
          ? {
              onPointerDown: onSwipePointerDown,
              onPointerUp: onSwipePointerUp,
              onPointerCancel: onSwipePointerCancel,
            }
          : {})}
      >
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
          <img
            key={node.id}
            src={url}
            alt={node.name}
            draggable={false}
            className="max-h-full max-w-full rounded-lg object-contain"
          />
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
          <VideoPlayer
            key={node.id}
            node={node}
            url={url}
            storedContentType={urlQuery.data?.contentType}
            onDownload={onDownload}
            onRefreshUrl={async () => {
              const refreshed = await urlQuery.refetch();
              return refreshed.data?.url ?? null;
            }}
          />
        ) : isAudio ? (
          <AudioPlayer key={node.id} node={node} url={url} />
        ) : isText && node.size <= 1024 * 1024 ? (
          <div className="flex h-full w-full max-w-3xl flex-col py-2">
            <textarea
              {...FIELDS.updateTextFile.content}
              aria-label={`${node.name} 内容`}
              value={text ?? ""}
              readOnly={!canEdit}
              placeholder={text === null ? "正在加载…" : canEdit ? "在此输入内容…" : ""}
              onChange={(e) => { if (!canEdit) return; setText(e.target.value); setDirty(true); }}
              className="min-h-0 flex-1 resize-none rounded-lg bg-white p-4 font-mono text-sm leading-6 text-[#1f1f1f] outline-none"
            />
            <p className="pt-2 text-center text-xs text-white/60">
              {!canEdit
                ? "协作者只读预览，不能修改。"
                : dirty
                  ? "有未保存的修改，点击右上角“保存”。"
                  : "可直接编辑，修改后点击“保存”。"}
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
        {isImage && imageTotal > 1 && (
          <>
            <button
              type="button"
              aria-label="上一张图片"
              disabled={!prevNode}
              onClick={goPrev}
              className="absolute left-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 active:bg-black/60 disabled:pointer-events-none disabled:opacity-25 md:left-4"
            >
              <Icon name="chevronLeft" size={26} />
            </button>
            <button
              type="button"
              aria-label="下一张图片"
              disabled={!nextNode}
              onClick={goNext}
              className="absolute right-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 active:bg-black/60 disabled:pointer-events-none disabled:opacity-25 md:right-4"
            >
              <Icon name="chevron" size={26} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
