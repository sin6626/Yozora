"use client";

import { bindLivePhoto, type LivePhotoPlayer } from "@suzuri/editor/live-photo";
import { createMotionPhoto } from "@yozora/live-photo";
import { readImage } from "@yozora/live-photo/browser";
import { createPortal } from "react-dom";
import { Download, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { downloadLivePhoto } from "../lib/live-photo-download";
import { useT } from "./locale-provider";

// Plate 正文里的实况图：封面 + 默认静音短片。按住画面 250ms（或聚焦 LIVE 后按住空格）播放，点一下 LIVE 播完整段；
// 右下角提供静音切换与下载成 Motion Photo（封面 JPEG + 视频），下载需要两个地址都允许跨域读取。播放逻辑用 Suzuri 的无框架播放器。
// 下载限大小边读边数、30 秒超时，离开页面时取消（lib/live-photo-download.ts）。
export default function PlateLivePhoto({ frame, badge, url, videoUrl }: { frame: HTMLElement; badge: HTMLElement; url: string; videoUrl: string }) {
  const t = useT().livePhoto;
  const video = useRef<HTMLVideoElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const player = useRef<LivePhotoPlayer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState<"idle" | "busy" | "failed">("idle");
  const mounted = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const clip = video.current;
    if (!clip || !trigger.current) return;
    setFailed(false);
    player.current = bindLivePhoto(frame, clip, trigger.current, {
      playing: setPlaying,
      muted: setMuted,
      error: () => setFailed(true),
    });
    setMuted(player.current.isMuted());
    return () => {
      player.current?.dispose();
      player.current = null;
    };
  }, [frame, videoUrl]);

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
      setSaving("idle");
    } catch {
      if (!unmount.aborted) setSaving("failed");
    }
  }

  return (
    <>
      <video ref={video} className="plate-live-clip" src={videoUrl} muted playsInline preload="none" data-playing={playing || undefined} aria-hidden="true" />
      {createPortal(
        <button type="button" ref={trigger} className="plate-live-trigger"
          aria-label={failed ? t.unavailable : playing ? t.playing : t.hold}
          title={failed ? t.unavailable : t.hold} aria-pressed={playing}
          onClick={() => player.current?.isPlaying() ? player.current.stop() : player.current?.play()} />,
        badge,
      )}
      <div className="plate-live-actions" data-state={saving}>
        <button
          type="button"
          className="plate-live-mute"
          aria-label={muted ? t.unmute : t.mute}
          title={muted ? t.unmute : t.mute}
          aria-pressed={!muted}
          data-muted={muted ? "true" : "false"}
          onClick={(event) => {
            event.stopPropagation();
            player.current?.toggleMuted();
          }}
        >
          {muted ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="plate-live-download"
          aria-label={saving === "failed" ? t.downloadFailed : t.download}
          title={saving === "failed" ? t.downloadFailed : saving === "busy" ? t.downloading : t.download}
          data-state={saving}
          onClick={(event) => {
            event.stopPropagation();
            void download();
          }}
        >
          <Download size={14} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
