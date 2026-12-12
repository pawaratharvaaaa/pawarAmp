import { useCallback, useEffect, useRef } from "react";
import { api } from "../api";
import type { PlaybackTelemetry, TrackInfo } from "../types";

interface UseMediaSessionParams {
  track: TrackInfo | null;
  telemetry: PlaybackTelemetry;
  onTransport: (action: "play" | "pause" | "toggle" | "next" | "prev-force") => void;
  onSeek: (posMs: number) => void;
}

/**
 * Generate an inaudible 10 Hz sub-sonic (-54 dBFS) 1-second stereo PCM WAV Blob URL.
 * Above Chromium's -70 dBFS silence monitor threshold so OS SMTC (Windows/Chrome/macOS)
 * keeps media controls, album artwork, and seek timeline active while remaining silent.
 */
function createSubAudibleWavUrl(): string {
  const sampleRate = 8000;
  const channels = 2;
  const samples = sampleRate;
  const dataBytes = samples * channels * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 10 * i) / sampleRate) * 64);
    view.setInt16(44 + i * 4, val, true);
    view.setInt16(46 + i * 4, val, true);
  }

  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

export async function requestMediaNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "granted" || Notification.permission === "denied") {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function useMediaSession({ track, telemetry, onTransport, onSeek }: UseMediaSessionParams) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);
  const onTransportRef = useRef(onTransport);
  const onSeekRef = useRef(onSeek);
  const posRef = useRef(telemetry.position_ms);
  const durRef = useRef(telemetry.duration_ms || track?.duration_ms || 0);
  const stateRef = useRef(telemetry.state);
  const lastNotifSigRef = useRef<string>("");
  const nativeToastActiveRef = useRef<boolean>(false);

  onTransportRef.current = onTransport;
  onSeekRef.current = onSeek;
  posRef.current = telemetry.position_ms;
  durRef.current = telemetry.duration_ms || track?.duration_ms || 0;
  stateRef.current = telemetry.state;

  const isAndroid = typeof window !== "undefined" && Boolean((window as unknown as { AetherAndroid?: unknown }).AetherAndroid);

  useEffect(() => {
    if (isAndroid) return;
    api
      .getNotificationsConfig()
      .then((cfg) => {
        nativeToastActiveRef.current = Boolean(cfg.native_toast);
      })
      .catch(() => {});
  }, [isAndroid]);

  // Create persistent keep-alive <audio> element + register media notification Service Worker (Desktop/Browser only)
  useEffect(() => {
    if (isAndroid) return;
    const wavUrl = createSubAudibleWavUrl();
    const audio = new Audio(wavUrl);
    audio.loop = true;
    audio.preload = "auto";
    audio.volume = 1.0;
    audioRef.current = audio;

    const tryStartKeepAlive = () => {
      if (stateRef.current === "playing" && audio.paused) {
        audio.play().catch(() => {});
      }
    };

    const onGesture = () => {
      tryStartKeepAlive();
      if ("Notification" in window && Notification.permission === "default" && stateRef.current === "playing") {
        if (!sessionStorage.getItem("aetheramp_notif_asked")) {
          sessionStorage.setItem("aetheramp_notif_asked", "1");
          requestMediaNotificationPermission().catch(() => {});
        }
      }
    };

    window.addEventListener("pointerdown", onGesture, { passive: true });
    window.addEventListener("keydown", onGesture, { passive: true });

    let swOnMsg: ((ev: MessageEvent) => void) | null = null;
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/media-sw.js", { scope: "/" })
        .then((reg) => {
          swRegRef.current = reg;
        })
        .catch(() => {});

      swOnMsg = (ev: MessageEvent) => {
        if (ev.data?.type === "aetheramp-media-action") {
          const act = ev.data.action;
          if (act === "prev") onTransportRef.current("prev-force");
          else if (act === "next") onTransportRef.current("next");
          else if (act === "toggle") onTransportRef.current("toggle");
        }
      };
      navigator.serviceWorker.addEventListener("message", swOnMsg);
    }

    return () => {
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
      if (swOnMsg && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", swOnMsg);
      }
      audio.pause();
      audio.src = "";
      URL.revokeObjectURL(wavUrl);
      audioRef.current = null;
    };
  }, []);

  // Register MediaSession hardware/OS notification controls once (Desktop/Browser only)
  useEffect(() => {
    if (isAndroid || !("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const safeHandle = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // unsupported action in this browser
      }
    };

    safeHandle("play", () => onTransportRef.current("play"));
    safeHandle("pause", () => onTransportRef.current("pause"));
    safeHandle("stop", () => onTransportRef.current("pause"));
    safeHandle("previoustrack", () => onTransportRef.current("prev-force"));
    safeHandle("nexttrack", () => onTransportRef.current("next"));
    safeHandle("seekto", (d) => {
      if (typeof d.seekTime === "number") {
        onSeekRef.current(Math.max(0, Math.round(d.seekTime * 1000)));
      }
    });
    safeHandle("seekbackward", (d) => {
      const skipMs = Math.round((d.seekOffset || 10) * 1000);
      onSeekRef.current(Math.max(0, posRef.current - skipMs));
    });
    safeHandle("seekforward", (d) => {
      const skipMs = Math.round((d.seekOffset || 10) * 1000);
      onSeekRef.current(Math.min(durRef.current || posRef.current + skipMs, posRef.current + skipMs));
    });
  }, []);

  // Sync keep-alive <audio> + MediaSession playbackState (Desktop/Browser only)
  useEffect(() => {
    if (isAndroid) return;
    const audio = audioRef.current;
    if (audio) {
      if (telemetry.state === "playing") {
        if (audio.paused) audio.play().catch(() => {});
      } else if (!audio.paused) {
        audio.pause();
      }
    }
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState =
        telemetry.state === "playing" ? "playing" : telemetry.state === "paused" ? "paused" : "none";
    }
  }, [telemetry.state]);

  // Sync MediaMetadata when track changes (Desktop/Browser only)
  useEffect(() => {
    if (isAndroid || !track || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    const artUrl = track.artwork_hash ? `${window.location.origin}/api/artwork/${track.artwork_hash}` : undefined;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: artUrl ? [{ src: artUrl, sizes: "512x512", type: "image/jpeg" }] : [],
    });
  }, [track]);

  // Sync live timeline position cleanly to OS media scrub bar (Desktop/Browser only)
  useEffect(() => {
    if (isAndroid || !track || !("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
    const durS = Math.max(0, (telemetry.duration_ms || track.duration_ms || 0) / 1000);
    if (durS <= 0) return;
    const posS = Math.max(0, Math.min(durS, telemetry.position_ms / 1000));
    try {
      navigator.mediaSession.setPositionState({
        duration: durS,
        playbackRate: 1.0,
        position: posS,
      });
    } catch {
      // ignore invalid position state
    }
  }, [track, Math.floor(telemetry.position_ms / 1000), telemetry.duration_ms]);

  // Sync persistent OS toast notification (fallback when backend native Windows toast isn't active)
  const showTrackNotification = useCallback((t: TrackInfo, state: PlaybackTelemetry["state"]) => {
    if (isAndroid || nativeToastActiveRef.current) return;
    if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") {
      return;
    }
    if (state === "stopped") return;

    const enabled = localStorage.getItem("aetheramp_os_notifications") !== "off";
    if (!enabled) return;

    const isPlaying = state === "playing";
    const artUrl = t.artwork_hash ? `${window.location.origin}/api/artwork/${t.artwork_hash}` : undefined;
    const title = t.title;
    const body = `${t.artist}${t.album ? ` — ${t.album}` : ""}`;

    const reg = swRegRef.current;
    if (reg && reg.showNotification) {
      const opts = {
        body,
        icon: artUrl,
        badge: artUrl,
        tag: "pawaramp-now-playing",
        renotify: false,
        silent: true,
        requireInteraction: isPlaying,
        actions: [
          { action: "prev", title: "Previous" },
          { action: "toggle", title: isPlaying ? "Pause" : "Play" },
          { action: "next", title: "Next" },
        ],
      } as NotificationOptions & {
        renotify?: boolean;
        actions?: Array<{ action: string; title: string }>;
      };
      reg.showNotification(title, opts).catch(() => {});
    } else {
      try {
        new Notification(title, {
          body,
          icon: artUrl,
          tag: "pawaramp-now-playing",
          silent: true,
        });
      } catch {
        // Ignore if constructor blocked by WebView policy
      }
    }
  }, [isAndroid]);

  useEffect(() => {
    if (!track || telemetry.state === "stopped") return;
    const sig = `${track.id}:${telemetry.state}`;
    if (sig === lastNotifSigRef.current) return;
    lastNotifSigRef.current = sig;
    showTrackNotification(track, telemetry.state);
  }, [track, telemetry.state, showTrackNotification]);

  return {
    syncNow: () => {
      if (track) showTrackNotification(track, telemetry.state);
    },
  };
}
