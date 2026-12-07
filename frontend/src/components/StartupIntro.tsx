import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

const DARK_POSTER =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23020617'/%3E%3C/svg%3E";

export default function StartupIntro() {
  const { isLoading } = useAuth();
  const isNative = Capacitor.isNativePlatform();
  const videoRef = useRef<HTMLVideoElement>(null);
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

  const attemptAutoplay = useCallback(async () => {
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
    if (!video) return;

    void attemptAutoplay();
    return () => {
      video.pause();
    };
  }, [attemptAutoplay]);

  const showIntro = !videoFinished || isLoading || !isOnline;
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
            "pointer-events-none h-full w-full select-none object-cover transition-opacity duration-200",
            videoStarted ? "opacity-100" : "opacity-0",
          )}
          src={`${import.meta.env.BASE_URL}app-intro.mp4`}
          poster={DARK_POSTER}
          autoPlay
          muted={!isNative}
          playsInline
          controls={false}
          disablePictureInPicture
          disableRemotePlayback
          preload="auto"
          aria-label="مقدمة تطبيق مواردي"
          onLoadedData={() => {
            setVideoReady(true);
            void attemptAutoplay();
          }}
          onCanPlay={() => {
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
          className="absolute right-4 top-5 z-10 rounded-full bg-black/40 px-4 py-2 text-sm font-medium text-white backdrop-blur-sm"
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
