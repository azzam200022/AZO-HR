import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircle, Camera, CheckCircle2, Loader2, RefreshCw, ScanFace, Trash2 } from "lucide-react";
import { apiDelete, apiGetNoCache, apiPost } from "@/lib/api";
import {
  captureFaceDescriptor,
  isFaceMatch,
  isValidFaceDescriptor,
  loadFaceModels,
  openFrontCameraStream,
  stopCameraStream,
} from "@/lib/face-recognition";
import { errorText } from "@/lib/format";
import type { Employee, FaceDescriptorView } from "@/lib/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type FaceCameraDialogProps =
  | {
      mode: "enroll";
      open: boolean;
      onOpenChange: (open: boolean) => void;
      employee: Employee | null;
      onEnrolled?: (employee: Employee) => void;
    }
  | {
      mode: "verify";
      open: boolean;
      onOpenChange: (open: boolean) => void;
      employeeName?: string;
      onVerified: (descriptor: number[]) => void;
    };

type DialogPhase = "preparing" | "ready" | "scanning" | "saving" | "verified" | "error";

const VERIFY_MAX_ATTEMPTS = 8;
const VERIFY_POLL_INTERVAL_MS = 450;

export default function FaceCameraDialog(props: FaceCameraDialogProps) {
  const { mode, open, onOpenChange } = props;
  const employee = mode === "enroll" ? props.employee : null;
  const employeeId = employee?.id ?? "";
  const employeeName = mode === "enroll" ? employee?.name : props.employeeName;
  const hasEnrolledFace = mode === "enroll" ? Boolean(employee?.has_face_descriptor) : false;

  const queryClient = useQueryClient();
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const onVerifiedRef = useRef(mode === "verify" ? props.onVerified : undefined);
  const onEnrolledRef = useRef(mode === "enroll" ? props.onEnrolled : undefined);
  const onOpenChangeRef = useRef(onOpenChange);
  onVerifiedRef.current = mode === "verify" ? props.onVerified : undefined;
  onEnrolledRef.current = mode === "enroll" ? props.onEnrolled : undefined;
  onOpenChangeRef.current = onOpenChange;

  const [phase, setPhase] = useState<DialogPhase>("preparing");
  const [statusMessage, setStatusMessage] = useState("جارٍ تشغيل الكاميرا وتجهيز بصمة الوجه…");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [liveFaceDetected, setLiveFaceDetected] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [attemptSeed, setAttemptSeed] = useState(0);

  const attachStreamToVideo = useCallback(() => {
    const video = videoElRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    void video.play().catch(() => undefined);
  }, []);

  const setVideoNode = useCallback(
    (node: HTMLVideoElement | null) => {
      videoElRef.current = node;
      if (node && streamRef.current) {
        attachStreamToVideo();
      }
    },
    [attachStreamToVideo],
  );

  const cleanupCamera = useCallback(() => {
    stopCameraStream(streamRef.current);
    streamRef.current = null;
    if (videoElRef.current) {
      videoElRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      cleanupCamera();
      setPhase("preparing");
      setErrorMessage(null);
      setLiveFaceDetected(false);
      setStatusMessage("جارٍ تشغيل الكاميرا وتجهيز بصمة الوجه…");
      return;
    }

    let cancelled = false;
    let verifyTimer: number | undefined;
    let livePreviewTimer: number | undefined;

    const failStop = (message: string) => {
      if (cancelled) return;
      setPhase("error");
      setErrorMessage(message);
    };

    const waitForVideoFrames = (timeoutMs = 5000) =>
      new Promise<HTMLVideoElement>((resolve, reject) => {
        const started = Date.now();
        const check = () => {
          if (cancelled) {
            reject(new Error("cancelled"));
            return;
          }
          const video = videoElRef.current;
          if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            resolve(video);
            return;
          }
          if (Date.now() - started > timeoutMs) {
            reject(new Error("تعذّر بدء بث الكاميرا — تأكد من صلاحية الكاميرا ثم أعد المحاولة."));
            return;
          }
          window.setTimeout(check, 80);
        };
        check();
      });

    const start = async () => {
      setPhase("preparing");
      setErrorMessage(null);
      setLiveFaceDetected(false);
      setStatusMessage(
        mode === "verify"
          ? "جارٍ فتح الكاميرا الأمامية والتحقق من بصمة الوجه…"
          : "جارٍ تشغيل الكاميرا وتجهيز قراءة ملامح الوجه…",
      );

      try {
        const faceViewPromise =
          mode === "verify"
            ? apiGetNoCache<FaceDescriptorView>("/me/face-descriptor")
            : Promise.resolve(null);

        const [faceView, _models, stream] = await Promise.all([
          faceViewPromise,
          loadFaceModels(),
          openFrontCameraStream(),
        ]);

        if (cancelled) {
          stopCameraStream(stream);
          return;
        }

        if (
          mode === "verify" &&
          (!faceView?.has_face_descriptor || !isValidFaceDescriptor(faceView.descriptor))
        ) {
          stopCameraStream(stream);
          failStop("لم يتم تسجيل بصمة الوجه لحسابك بعد — يرجى مراجعة الإدارة لتسجيل بصمة الوجه.");
          return;
        }

        streamRef.current = stream;
        attachStreamToVideo();
        const video = await waitForVideoFrames();
        if (cancelled) return;

        if (mode === "enroll") {
          setPhase("ready");
          setStatusMessage("ضع وجه الموظف بوضوح داخل الإطار ثم اضغط «التقاط وحفظ بصمة الوجه».");
          const checkLiveFace = async () => {
            if (cancelled) return;
            const currentVideo = videoElRef.current;
            if (currentVideo && currentVideo.readyState >= 2) {
              try {
                const probe = await captureFaceDescriptor(currentVideo);
                if (!cancelled) {
                  setLiveFaceDetected(probe.ok);
                }
              } catch {
                // Keep manual capture available even if passive probe misses a frame.
              }
            }
            if (!cancelled) {
              livePreviewTimer = window.setTimeout(() => void checkLiveFace(), 800);
            }
          };
          livePreviewTimer = window.setTimeout(() => void checkLiveFace(), 500);
          return;
        }

        const savedDescriptor = faceView!.descriptor!;
        setPhase("scanning");
        setStatusMessage("انظر مباشرة إلى الكاميرا الأمامية — جارٍ مطابقة بصمة الوجه…");

        // Give autofocus/exposure a short moment before reading frames.
        await new Promise((resolve) => {
          verifyTimer = window.setTimeout(resolve, 450);
        });
        if (cancelled) return;

        let lastFailureMessage =
          "لم يتم اكتشاف وجه واضح أمام الكاميرا — تم إيقاف تسجيل الحضور. تأكد من الإضاءة ووضوح الوجه.";

        for (let attempt = 0; attempt < VERIFY_MAX_ATTEMPTS; attempt += 1) {
          if (cancelled) return;
          const capture = await captureFaceDescriptor(video);
          if (cancelled) return;

          if (!capture.ok) {
            lastFailureMessage = capture.message;
            if (capture.reason === "multiple_faces") {
              cleanupCamera();
              failStop(`${capture.message} تم إيقاف تسجيل الحضور.`);
              return;
            }
            if (attempt < VERIFY_MAX_ATTEMPTS - 1) {
              await new Promise((resolve) => {
                verifyTimer = window.setTimeout(resolve, VERIFY_POLL_INTERVAL_MS);
              });
            }
            continue;
          }

          const { matched } = isFaceMatch(savedDescriptor, capture.descriptor);
          if (matched) {
            setPhase("verified");
            setStatusMessage("تمت مطابقة بصمة الوجه بنجاح — جارٍ إتمام تسجيل الحضور…");
            cleanupCamera();
            window.setTimeout(() => {
              if (cancelled) return;
              onOpenChangeRef.current(false);
              onVerifiedRef.current?.(capture.descriptor);
            }, 350);
            return;
          }

          cleanupCamera();
          failStop("بصمة الوجه غير مطابقة لبصمة الموظف المسجلة — تم إيقاف تسجيل الحضور.");
          return;
        }

        cleanupCamera();
        failStop(`${lastFailureMessage} تم إيقاف تسجيل الحضور.`);
      } catch (error) {
        if (cancelled) return;
        cleanupCamera();
        failStop(error instanceof Error ? error.message : errorText(error));
      }
    };

    void start();

    return () => {
      cancelled = true;
      if (verifyTimer !== undefined) window.clearTimeout(verifyTimer);
      if (livePreviewTimer !== undefined) window.clearTimeout(livePreviewTimer);
      cleanupCamera();
    };
  }, [open, mode, attemptSeed, attachStreamToVideo, cleanupCamera]);

  const handleCaptureAndSave = async () => {
    if (mode !== "enroll" || !employeeId) return;
    const video = videoElRef.current;
    if (!video) {
      setErrorMessage("الكاميرا غير جاهزة بعد — حاول مرة أخرى.");
      return;
    }

    setErrorMessage(null);
    setPhase("saving");
    setStatusMessage("جارٍ استخراج وحفظ بصمة الوجه…");

    try {
      const capture = await captureFaceDescriptor(video);
      if (!capture.ok) {
        setPhase("ready");
        setErrorMessage(capture.message);
        return;
      }

      const updated = await apiPost<Employee>(`/employees/${employeeId}/face-descriptor`, {
        descriptor: capture.descriptor,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["employees"] }),
        queryClient.invalidateQueries({ queryKey: ["employee-report", employeeId] }),
      ]);
      toast.success(`تم تسجيل بصمة الوجه للموظف ${updated.name} بنجاح`);
      cleanupCamera();
      onEnrolledRef.current?.(updated);
      onOpenChangeRef.current(false);
    } catch (error) {
      setPhase("ready");
      setErrorMessage(errorText(error));
    }
  };

  const handleDeleteFace = async () => {
    if (mode !== "enroll" || !employeeId || deleting) return;
    setDeleting(true);
    setErrorMessage(null);
    try {
      const updated = await apiDelete<Employee>(`/employees/${employeeId}/face-descriptor`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["employees"] }),
        queryClient.invalidateQueries({ queryKey: ["employee-report", employeeId] }),
      ]);
      toast.success("تم حذف بصمة الوجه المسجلة");
      cleanupCamera();
      onEnrolledRef.current?.(updated);
      onOpenChangeRef.current(false);
    } catch (error) {
      setErrorMessage(errorText(error));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto overscroll-y-contain"
        data-testid="face-camera-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ScanFace className="h-5 w-5 text-teal-700" />
            {mode === "enroll"
              ? `تسجيل بصمة الوجه${employeeName ? `: ${employeeName}` : ""}`
              : "التحقق من بصمة الوجه لتسجيل الحضور"}
          </DialogTitle>
          <DialogDescription>
            {mode === "enroll"
              ? "وجّه الكاميرا نحو وجه الموظف في إضاءة واضحة ثم التقط بصمته الرقمية لحفظها في ملفه."
              : "تُفتح الكاميرا الأمامية لمطابقة وجهك مع البصمة المحفوظة قبل إتمام تسجيل الحضور."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-slate-950">
            <video
              ref={setVideoNode}
              className="aspect-[4/3] w-full -scale-x-100 object-cover"
              autoPlay
              muted
              playsInline
              aria-label="معاينة الكاميرا لبصمة الوجه"
              data-testid="face-camera-video"
            />
            {/* Face framing guide */}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className={
                  phase === "verified"
                    ? "h-48 w-36 rounded-full border-2 border-emerald-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)] transition-colors"
                    : phase === "error"
                      ? "h-48 w-36 rounded-full border-2 border-rose-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] transition-colors"
                      : liveFaceDetected || phase === "scanning"
                        ? "h-48 w-36 rounded-full border-2 border-teal-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)] transition-colors"
                        : "h-48 w-36 rounded-full border-2 border-dashed border-white/75 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)] transition-colors"
                }
              />
            </div>

            {(phase === "preparing" || phase === "saving" || phase === "verified") && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/70 px-4 text-center text-sm font-medium text-white">
                {phase === "verified" ? (
                  <CheckCircle2 className="h-9 w-9 text-emerald-400" />
                ) : (
                  <Loader2 className="h-8 w-8 animate-spin text-teal-300" />
                )}
                <span>{statusMessage}</span>
              </div>
            )}
          </div>

          {errorMessage ? (
            <div
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
              role="alert"
              data-testid="face-camera-error"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span className="leading-relaxed">{errorMessage}</span>
            </div>
          ) : (
            <div
              className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700"
              data-testid="face-camera-status"
            >
              {phase === "scanning" ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-teal-700" />
              ) : liveFaceDetected ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <Camera className="h-4 w-4 shrink-0 text-teal-700" />
              )}
              <span>
                {mode === "enroll" && phase === "ready" && liveFaceDetected
                  ? "تم رصد وجه واضح داخل الإطار — اضغط «التقاط وحفظ بصمة الوجه»."
                  : statusMessage}
              </span>
            </div>
          )}
        </div>

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          {mode === "enroll" ? (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => void handleCaptureAndSave()}
                  disabled={phase === "preparing" || phase === "saving" || phase === "error" || deleting}
                  data-testid="capture-save-face-btn"
                >
                  {phase === "saving" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ScanFace className="h-4 w-4" />
                  )}
                  التقاط وحفظ بصمة الوجه
                </Button>
                {hasEnrolledFace && (
                  <Button
                    type="button"
                    variant="outline"
                    className="border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                    onClick={() => void handleDeleteFace()}
                    disabled={phase === "saving" || deleting}
                    data-testid="delete-face-btn"
                  >
                    {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    حذف البصمة
                  </Button>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={phase === "saving" || deleting}
              >
                إغلاق
              </Button>
            </>
          ) : (
            <>
              {phase === "error" ? (
                <Button
                  type="button"
                  onClick={() => setAttemptSeed((n) => n + 1)}
                  data-testid="retry-face-verify-btn"
                >
                  <RefreshCw className="h-4 w-4" />
                  إعادة المحاولة
                </Button>
              ) : (
                <span />
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={phase === "verified"}
                data-testid="close-face-verify-btn"
              >
                إلغاء
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
