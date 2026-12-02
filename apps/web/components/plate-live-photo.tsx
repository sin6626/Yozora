"use client";

import { bindLivePhoto, type LivePhotoPlayer } from "@suzuri/editor/live-photo";
import { createMotionPhoto } from "@yozora/live-photo";
import { readImage } from "@yozora/live-photo/browser";
import { CircleDot, Download, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { downloadLivePhoto } from "../lib/live-photo-download";
import { useT } from "./locale-provider";

function placeholderBgStyle(placeholderUrl: string | undefined): CSSProperties | undefined {
  if (!placeholderUrl) return undefined;
  return {
    backgroundImage: `url(${placeholderUrl})`,
    backgroundPosition: "center",
    backgroundSize: "cover",
  };
}

// Plate 正文里的实况图：封面 + 静音短片。按住画面 250ms（或聚焦 LIVE 后按住空格）播放，点一下 LIVE 播完整段；
// 右上角支持静音切换与下载成 Motion Photo（封面 JPEG + 视频）。播放逻辑由 @suzuri/editor/live-photo 管理。
export default function PlateLivePhoto({
  url,
  videoUrl,
  alt,
  width,
  height,
  placeholderUrl,
}: {
  url: string;
  videoUrl: string;
  alt?: string;
  width?: number;
  height?: number;
  placeholderUrl?: string;
}) {
  const t = useT().livePhoto;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const badgeRef = useRef<HTMLButtonElement | null>(null);
  const playerRef = useRef<LivePhotoPlayer | null>(null);
  const mounted = useRef<AbortController | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState<"idle" | "busy" | "failed">("idle");

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    const video = videoRef.current;
    const badge = badgeRef.current;
    if (!frame || !video || !badge || !videoUrl) return;

    let disposed = false;
    setFailed(false);
    const player = bindLivePhoto(frame, video, badge, {
      playing: (next) => {
        if (!disposed) setPlaying(next);
      },
      muted: (next) => {
        if (!disposed) setMuted(next);
      },
      error: () => {
        if (!disposed) setFailed(true);
      },
    });
    playerRef.current = player;

    return () => {
      disposed = true;
      player.dispose();
      playerRef.current = null;
    };
  }, [videoUrl]);

  async function download() {
    if (saving === "busy") return;
    const unmount = mounted.current?.signal;
    if (!unmount || unmount.aborted) return;
    setSaving("busy");
    try {
      await downloadLivePhoto({
        url,
        videoUrl,
        signal: AbortSignal.any([unmount, AbortSignal.timeout(30_000)]),
        build: async (cover, clip, signal) => {
          const jpeg = await readImage(new File([cover], "cover.jpg", { type: cover.type || "image/jpeg" }), signal);
          return createMotionPhoto(jpeg.blob, clip);
        },
        save: (motion) => {
          const link = document.createElement("a");
          link.href = URL.createObjectURL(motion);
          link.download = "LivePhoto_MP.jpg";
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        },
      });
      if (!unmount.aborted) setSaving("idle");
    } catch {
      if (!unmount.aborted) setSaving("failed");
    }
  }

  return (
    <div
      ref={frameRef}
      className="plate-live"
      data-suzuri-live-photo=""
      data-cover-url={url || undefined}
      data-video-url={videoUrl || undefined}
      data-playing={playing ? "true" : undefined}
      style={placeholderBgStyle(placeholderUrl)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="plate-live-cover"
        src={url || undefined}
        alt={alt ?? ""}
        width={width}
        height={height}
        draggable={false}
      />
      {videoUrl && (
        <>
          <video
            ref={videoRef}
            className="plate-live-clip"
            src={videoUrl}
            muted={muted}
            playsInline
            preload="metadata"
            aria-hidden="true"
            style={{ opacity: playing ? 1 : 0 }}
          />
          <button
            ref={badgeRef}
            type="button"
            className="plate-live-badge"
            data-live-photo-control="true"
            aria-label={failed ? t.unavailable : playing ? t.playing : t.hold}
            title={failed ? t.unavailable : t.hold}
            aria-pressed={playing}
            onClick={(event) => {
              event.stopPropagation();
              const player = playerRef.current;
              if (!player) return;
              if (player.isPlaying()) player.stop();
              else player.play();
            }}
          >
            <CircleDot size={12} aria-hidden="true" />
            <span>{failed ? t.unavailable : playing ? t.playing : t.live}</span>
          </button>
          <div className="plate-live-actions" data-state={saving}>
            <button
              type="button"
              className="plate-live-btn plate-live-mute"
              data-live-photo-control="true"
              aria-label={muted ? t.unmute : t.mute}
              title={muted ? t.unmute : t.mute}
              aria-pressed={!muted}
              data-muted={muted ? "true" : "false"}
              onClick={(event) => {
                event.stopPropagation();
                playerRef.current?.toggleMuted();
              }}
            >
              {muted ? <VolumeX size={13} aria-hidden="true" /> : <Volume2 size={13} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="plate-live-btn plate-live-download"
              data-live-photo-control="true"
              aria-label={saving === "failed" ? t.downloadFailed : t.download}
              title={saving === "failed" ? t.downloadFailed : saving === "busy" ? t.downloading : t.download}
              data-state={saving}
              onClick={(event) => {
                event.stopPropagation();
                void download();
              }}
            >
              <Download size={13} aria-hidden="true" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
