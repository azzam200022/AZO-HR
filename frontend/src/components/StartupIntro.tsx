import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { setIntroActive } from "@/lib/intro-gate";
import { cn } from "@/lib/utils";

const DARK_POSTER =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23020617'/%3E%3C/svg%3E";

export default function StartupIntro() {
  const { isLoading } = useAuth();
  const isNative = Capacitor.isNativePlatform();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canPlayFallbackTimerRef = useRef<number | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [videoStarted, setVideoStarted] = useState(false);
  const [videoFinished, setVideoFinished] = useState(false);
  const [isOnline, setIsOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine,
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const showIntro = !videoFinished || isLoading || !isOnline;

  useEffect(() => {
    setIntroActive(showIntro);
    return () => {
      setIntroActive(false);
    };
  }, [showIntro]);

  useEffect(() => {
    if (showIntro) return;
    if (typeof window === "undefined" || !("caches" in window)) return;
    // Warm the intro video into cache silently after the intro completes so repeat opens never buffer.
    const introUrl = `${import.meta.env.BASE_URL}app-intro.mp4`;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const cacheNames = await caches.keys();
          const swCacheName = cacheNames.find((name) => name.startsWith("azo-hr-pwa-"));
          if (!swCacheName) return;
          const cache = await caches.open(swCacheName);
          if (await cache.match(introUrl)) return;
          const res = await fetch(introUrl, { credentials: "same-origin" });
          if (res.ok && res.status === 200) {
            await cache.put(introUrl, res);
          }
        } catch {
          // Optional background cache warm-up.
        }
      })();
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [showIntro]);

  const attemptAutoplay = useCallback(async () => {
    if (canPlayFallbackTimerRef.current !== null) {
      window.clearTimeout(canPlayFallbackTimerRef.current);
      canPlayFallbackTimerRef.current = null;
    }
    const video = videoRef.current;
    if (!video || !video.paused) return;
    if (!isNative) {
      video.defaultMuted = true;
      video.muted = true;
    }
    try {
      await video.play();
    } catch {
      // Fall back to muted autoplay if unmuted playback is blocked, and dismiss cleanly if
      // the device blocks even muted autoplay (e.g., strict power-saving mode).
      try {
        video.defaultMuted = true;
        video.muted = true;
        await video.play();
      } catch {
        setVideoFinished(true);
      }
    }
  }, [isNative]);

  useEffect(() => {
    const video = videoRef.current;
    return () => {
      if (canPlayFallbackTimerRef.current !== null) {
        window.clearTimeout(canPlayFallbackTimerRef.current);
        canPlayFallbackTimerRef.current = null;
      }
      video?.pause();
    };
  }, []);

  if (!showIntro) return null;

  const showSpinner = !videoReady || isLoading || !isOnline;

  return (
    <div
      className="fixed inset-0 z-[100] overflow-hidden bg-slate-950"
      dir="rtl"
      role="dialog"
      aria-label="مقدمة التطبيق"
    >
      {!videoFinished && (
        <video
          ref={videoRef}
          data-intro-video="true"
          className={cn(
            "pointer-events-none h-full w-full transform-gpu select-none object-cover transition-opacity duration-200",
            videoStarted ? "opacity-100" : "opacity-0",
          )}
          src={`${import.meta.env.BASE_URL}app-intro.mp4`}
          poster={DARK_POSTER}
          muted={!isNative}
          playsInline
          controls={false}
          disablePictureInPicture
          disableRemotePlayback
          preload="auto"
          aria-label="مقدمة تطبيق مواردي"
          onCanPlay={() => {
            setVideoReady(true);
            // Wait briefly for canplaythrough so slow mobile networks buffer smoothly instead of stuttering mid-video.
            if (canPlayFallbackTimerRef.current === null && videoRef.current?.paused) {
              canPlayFallbackTimerRef.current = window.setTimeout(() => {
                canPlayFallbackTimerRef.current = null;
                void attemptAutoplay();
              }, 900);
            }
          }}
          onCanPlayThrough={() => {
            setVideoReady(true);
            void attemptAutoplay();
          }}
          onPlaying={() => setVideoStarted(true)}
          onEnded={() => setVideoFinished(true)}
          onError={() => setVideoFinished(true)}
        />
      )}
      {!videoFinished && (
        <button
          type="button"
          className="absolute right-4 top-5 z-10 rounded-full bg-black/55 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-black/75"
          onClick={() => setVideoFinished(true)}
        >
          تخطي
        </button>
      )}
      {videoFinished && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950">
          <p className="px-6 text-center text-sm text-white/75">
            {isOnline ? "جارٍ تجهيز التطبيق…" : "بانتظار اتصال الإنترنت…"}
          </p>
        </div>
      )}
      {showSpinner && (
        <div
          className="absolute bottom-8 left-1/2 flex -translate-x-1/2 flex-col items-center gap-3 text-white"
          role="status"
          aria-live="polite"
        >
          <span className="h-8 w-8 animate-spin rounded-full border-4 border-white/30 border-t-white" />
          <span className="sr-only">جارٍ التحميل</span>
        </div>
      )}
    </div>
  );
}
