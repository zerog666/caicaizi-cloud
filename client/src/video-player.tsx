import { useEffect, useRef, useState } from "react";
import type { ApiResponse } from "./api";
import type { api } from "./api";

type NodeT = ApiResponse<typeof api, "listNodes">["nodes"][number];

const VIDEO_EXT_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
  ogv: "video/ogg",
};

/** Direct streaming gets this long to produce metadata before we give up on
 * it. MP4s with the moov box at the tail (most phone recordings) cannot
 * start until the browser range-fetches the tail; when the desktop web
 * proxy does not honour Range for the media element, no error ever fires —
 * the player just sits black and clicking play does nothing. That stall,
 * not an error event, is what the timeout catches. */
const DIRECT_STALL_MS = 4000;
/** Range-chunk size for the fallback download. Small responses survive
 * proxies that truncate or buffer one large response. */
const RANGE_CHUNK = 1024 * 1024;
const RANGE_PARALLEL = 3;
const MAX_BLOB_BYTES = 256 * 1024 * 1024;

function fmtSize(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

function PlayIcon({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}

function DownloadIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z" />
    </svg>
  );
}

type Phase = "direct" | "loading" | "blob" | "failed";

/**
 * Video preview with controls.
 *
 * Two delivery paths, because each one fails somewhere the other works:
 *
 * 1. Direct: <video src> points at the platform blob URL. Streams and
 *    seeks when the environment honours Range (phone app, audit browser).
 * 2. Chunked Blob: fetch the bytes ourselves in 1 MiB Range requests
 *    (credentials included, fresh URL first), re-wrap them in a Blob typed
 *    video/mp4, and play the object URL. A local Blob always seeks and
 *    needs no Range support from the media stack; the small chunk
 *    responses also survive proxies that stall on one 14 MB response.
 *
 * Path 2 starts when path 1 errors, when it stalls without metadata for
 * DIRECT_STALL_MS, when the stored content type is not video/* (the
 * nosniff blob endpoint would refuse it inline), or the moment the user
 * clicks play on a video that has not loaded yet — a click must never
 * look like it did nothing.
 */
export function VideoPlayer({
  node,
  url,
  storedContentType,
  onDownload,
  onRefreshUrl,
}: {
  node: NodeT;
  url: string;
  /** Content type the blob was stored with, when known. */
  storedContentType?: string;
  onDownload: () => void;
  /** Mint a fresh file URL (the cached one may have expired). */
  onRefreshUrl?: () => Promise<string | null>;
}) {
  const ext = (node.name.split(".").pop() ?? "").toLowerCase();
  const mimeType = node.mimeType.startsWith("video/")
    ? node.mimeType
    : (VIDEO_EXT_MIME[ext] ?? "video/mp4");
  const directUsable =
    !storedContentType || storedContentType.startsWith("video/");
  const [phase, setPhase] = useState<Phase>(directUsable ? "direct" : "loading");
  const [src, setSrc] = useState<string | null>(directUsable ? url : null);
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [paused, setPaused] = useState(true);
  const [detail, setDetail] = useState<string | null>(null);
  const readyRef = useRef(false);
  const wantPlayRef = useRef(true);
  const loadingRef = useRef(false);
  const objectUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  /** Fetch the whole file as a typed Blob, in Range chunks when possible. */
  const fetchAsBlob = async (
    target: string,
    controller: AbortController,
  ): Promise<Blob> => {
    const total = node.size;
    const readBody = async (res: Response): Promise<BlobPart[]> => {
      if (!res.body) return [await res.blob()];
      const reader = res.body.getReader();
      const parts: BlobPart[] = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        parts.push(value);
        loaded += value.byteLength;
        if (total > 0) {
          setLoadPercent(Math.min(100, Math.floor((loaded / total) * 100)));
        }
      }
      return parts;
    };
    const fetchRange = (start: number, end: number) =>
      fetch(target, {
        signal: controller.signal,
        credentials: "include",
        cache: "no-store",
        headers: { Range: `bytes=${start}-${end}` },
      });

    if (total <= 0 || total > MAX_BLOB_BYTES) {
      const res = await fetch(target, {
        signal: controller.signal,
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`服务器返回 ${res.status}`);
      return new Blob(await readBody(res), { type: mimeType });
    }

    // First chunk decides whether Range is honoured at all.
    const firstEnd = Math.min(total, RANGE_CHUNK) - 1;
    const first = await fetchRange(0, firstEnd);
    if (first.status === 200) {
      // Range ignored: this response already carries the whole file.
      return new Blob(await readBody(first), { type: mimeType });
    }
    if (first.status !== 206) {
      throw new Error(`服务器返回 ${first.status}`);
    }
    const chunkCount = Math.ceil(total / RANGE_CHUNK);
    const parts: BlobPart[] = new Array<BlobPart>(chunkCount);
    const firstBytes = await first.arrayBuffer();
    if (firstBytes.byteLength !== firstEnd + 1) {
      throw new Error("分段数据不完整");
    }
    parts[0] = firstBytes;
    let loaded = firstBytes.byteLength;
    setLoadPercent(Math.floor((loaded / total) * 100));

    let nextIndex = 1;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= chunkCount) return;
        const start = index * RANGE_CHUNK;
        const end = Math.min(total, start + RANGE_CHUNK) - 1;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const res = await fetchRange(start, end);
            if (res.status !== 206) throw new Error(`服务器返回 ${res.status}`);
            const bytes = await res.arrayBuffer();
            if (bytes.byteLength !== end - start + 1) {
              throw new Error("分段数据不完整");
            }
            parts[index] = bytes;
            loaded += bytes.byteLength;
            setLoadPercent(Math.min(100, Math.floor((loaded / total) * 100)));
            lastError = null;
            break;
          } catch (err) {
            if (controller.signal.aborted) throw err;
            lastError = err;
          }
        }
        if (lastError) throw lastError;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(RANGE_PARALLEL, chunkCount - 1) }, () =>
        worker(),
      ),
    );
    return new Blob(parts, { type: mimeType });
  };

  const loadBlob = async (): Promise<void> => {
    if (loadingRef.current) return;
    if (node.size > MAX_BLOB_BYTES) {
      setPhase("failed");
      setDetail("文件太大，无法在浏览器内加载播放，可下载后播放。");
      return;
    }
    loadingRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase("loading");
    setSrc(null);
    setLoadPercent(0);
    setDetail(null);
    try {
      // A fresh URL first: the cached one may be an expired token, which
      // is itself a reason direct playback and fetch both fail.
      const fresh = onRefreshUrl
        ? await onRefreshUrl().catch(() => null)
        : null;
      const blob = await fetchAsBlob(fresh || url, controller);
      if (controller.signal.aborted) return;
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      const next = URL.createObjectURL(blob);
      objectUrlRef.current = next;
      readyRef.current = false;
      setLoadPercent(null);
      setPhase("blob");
      setSrc(next);
    } catch (err) {
      if (!controller.signal.aborted) {
        setLoadPercent(null);
        setPhase("failed");
        setDetail(
          err instanceof Error ? `加载失败：${err.message}` : "加载失败",
        );
      }
    } finally {
      loadingRef.current = false;
    }
  };

  // Stored as a non-video type: direct playback is refused by nosniff, so
  // go straight to the chunked Blob path.
  useEffect(() => {
    if (!directUsable) void loadBlob();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Stall watchdog for the direct path: no metadata in time means the
  // media stack cannot range-fetch the moov tail here. Switch paths
  // instead of leaving a black, unresponsive player.
  useEffect(() => {
    if (phase !== "direct") return;
    const timer = window.setTimeout(() => {
      if (!readyRef.current) void loadBlob();
    }, DIRECT_STALL_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, src]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  const onPlayClick = () => {
    wantPlayRef.current = true;
    const video = videoRef.current;
    if (video && video.readyState >= 2) {
      void video.play().catch(() => {
        if (phase === "direct") void loadBlob();
      });
      // play() can also hang forever when the direct stream stalls after
      // metadata: if it still has not started shortly after the click,
      // switch paths instead of leaving the click unanswered.
      if (phase === "direct") {
        window.setTimeout(() => {
          if (videoRef.current?.paused) void loadBlob();
        }, 3000);
      }
    } else if (phase === "direct") {
      // Clicked play on a video that never loaded: switch to the chunked
      // path now, with visible progress, instead of doing nothing.
      void loadBlob();
    } else if (video) {
      void video.play().catch(() => undefined);
    }
  };

  const retry = () => {
    wantPlayRef.current = true;
    void loadBlob();
  };

  if (phase === "failed") {
    return (
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="flex h-24 w-20 items-center justify-center rounded-2xl bg-[#d93025] text-white">
          <PlayIcon size={44} />
        </div>
        <p className="text-white/80">浏览器无法播放此视频，可下载后播放。</p>
        {detail && <p className="max-w-md text-xs text-white/50">{detail}</p>}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            aria-label="重试播放此视频"
            onClick={retry}
            className="flex h-11 items-center gap-2 rounded-full bg-white/10 px-6 text-sm font-medium text-white hover:bg-white/20"
          >
            <PlayIcon size={18} /> 重试播放
          </button>
          <button
            type="button"
            aria-label="下载此视频"
            onClick={onDownload}
            className="flex h-11 items-center gap-2 rounded-full bg-[#a8c7fa] px-6 text-sm font-medium text-[#062e6f]"
          >
            <DownloadIcon /> 下载（{fmtSize(node.size)}）
          </button>
        </div>
      </div>
    );
  }

  if (phase === "loading" || !src) {
    return (
      <div className="w-full max-w-sm text-center">
        <p className="text-white/70">
          正在加载视频…{loadPercent !== null ? ` ${loadPercent}%` : ""}
        </p>
        <div
          role="progressbar"
          aria-label="视频加载进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={loadPercent ?? 0}
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/15"
        >
          <div
            className="h-full rounded-full bg-[#a8c7fa] transition-[width] duration-200"
            style={{ width: `${loadPercent ?? 0}%` }}
          />
        </div>
        <p className="mt-2 text-xs text-white/45">
          {fmtSize(node.size)} · 加载完成后自动播放
        </p>
      </div>
    );
  }

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <video
        key={src}
        ref={videoRef}
        src={src}
        controls
        autoPlay
        playsInline
        preload="auto"
        aria-label={node.name}
        onLoadedMetadata={() => {
          readyRef.current = true;
        }}
        onCanPlay={(e) => {
          readyRef.current = true;
          if (wantPlayRef.current && e.currentTarget.paused) {
            void e.currentTarget.play().catch(() => undefined);
          }
        }}
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onError={(e) => {
          if (phase === "direct") {
            void loadBlob();
          } else {
            const code = e.currentTarget.error?.code;
            setPhase("failed");
            setDetail(
              code ? `播放器错误代码 ${code}` : "播放器无法解码此视频",
            );
          }
        }}
        className="h-full w-full rounded-lg bg-black object-contain"
      />
      {paused && (
        <button
          type="button"
          aria-label="播放视频"
          onClick={onPlayClick}
          className="absolute left-1/2 top-1/2 flex h-[72px] w-[72px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white shadow-[0_2px_12px_rgba(0,0,0,0.45)] transition hover:bg-black/70"
        >
          <PlayIcon size={40} />
        </button>
      )}
    </div>
  );
}
