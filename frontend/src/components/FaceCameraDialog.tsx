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
  startFrontCameraStream,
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
      initialStreamPromise?: Promise<MediaStream> | null;
      onEnrolled?: (employee: Employee) => void;
    }
  | {
      mode: "capture";
      open: boolean;
      onOpenChange: (open: boolean) => void;
      employeeName?: string;
      initialStreamPromise?: Promise<MediaStream> | null;
      onCaptured: (descriptor: number[]) => void;
    }
  | {
      mode: "verify";
      open: boolean;
      onOpenChange: (open: boolean) => void;
      employeeName?: string;
      initialStreamPromise?: Promise<MediaStream> | null;
      onVerified: (descriptor: number[]) => void;
    };

type DialogPhase = "opening_camera" | "loading_models" | "ready" | "scanning" | "saving" | "verified" | "error";

const VERIFY_MAX_ATTEMPTS = 8;
const VERIFY_POLL_INTERVAL_MS = 450;

export default function FaceCameraDialog(props: FaceCameraDialogProps) {
  const { mode, open, onOpenChange, initialStreamPromise } = props;
  const employee = mode === "enroll" ? props.employee : null;
  const employeeId = employee?.id ?? "";
  const employeeName = mode === "enroll" ? employee?.name : props.employeeName;
  const hasEnrolledFace = mode === "enroll" ? Boolean(employee?.has_face_descriptor) : false;

  const queryClient = useQueryClient();
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const retryStreamRef = useRef<Promise<MediaStream> | null>(null);
  const initialStreamRef = useRef(initialStreamPromise ?? null);
  initialStreamRef.current = initialStreamPromise ?? null;

  const onVerifiedRef = useRef(mode === "verify" ? props.onVerified : undefined);
  const onCapturedRef = useRef(mode === "capture" ? props.onCaptured : undefined);
  const onEnrolledRef = useRef(mode === "enroll" ? props.onEnrolled : undefined);
  const onOpenChangeRef = useRef(onOpenChange);
  onVerifiedRef.current = mode === "verify" ? props.onVerified : undefined;
  onCapturedRef.current = mode === "capture" ? props.onCaptured : undefined;
  onEnrolledRef.current = mode === "enroll" ? props.onEnrolled : undefined;
  onOpenChangeRef.current = onOpenChange;

  const [phase, setPhase] = useState<DialogPhase>("opening_camera");
  const [statusMessage, setStatusMessage] = useState("جارٍ تشغيل الكاميرا الأمامية…");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [liveFaceDetected, setLiveFaceDetected] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [attemptSeed, setAttemptSeed] = useState(0);

  const attachStreamToVideo = useCallback(() => {
    const video = videoElRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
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
      retryStreamRef.current = null;
      setPhase("opening_camera");
      setErrorMessage(null);
      setLiveFaceDetected(false);
      setStatusMessage("جارٍ تشغيل الكاميرا الأمامية…");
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

    const waitForVideoFrames = (timeoutMs = 7000) =>
      new Promise<HTMLVideoElement>((resolve, reject) => {
        const started = Date.now();
        const check = () => {
          if (cancelled) {
            reject(new Error("cancelled"));
            return;
          }
          const video = videoElRef.current;
          if (video && video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 1) {
            void video.play().catch(() => undefined);
            resolve(video);
            return;
          }
          if (Date.now() - started > timeoutMs) {
            reject(new Error("تعذّر عرض بث الكاميرا — تأكد من صلاحية الكاميرا ثم أعد المحاولة."));
            return;
          }
          window.setTimeout(check, 80);
        };
        check();
      });

    const start = async () => {
      setPhase("opening_camera");
      setErrorMessage(null);
      setLiveFaceDetected(false);
      setStatusMessage("جارٍ تشغيل الكاميرا الأمامية…");

      // Kick off model loading and (in verify mode) descriptor fetch in parallel,
      // while NEVER blocking the camera preview on model download.
      const modelsPromise = loadFaceModels();
      const faceViewPromise =
        mode === "verify"
          ? apiGetNoCache<FaceDescriptorView>("/me/face-descriptor")
          : Promise.resolve(null);

      const claimedStreamPromise =
        attemptSeed > 0 && retryStreamRef.current
          ? retryStreamRef.current
          : initialStreamRef.current ?? startFrontCameraStream();
      retryStreamRef.current = null;
      initialStreamRef.current = null;

      try {
        const stream = await claimedStreamPromise;
        if (cancelled) {
          stopCameraStream(stream);
          return;
        }

        streamRef.current = stream;
        attachStreamToVideo();
        const video = await waitForVideoFrames();
        if (cancelled) return;

        // Camera video is live immediately! Now wait for face models (if still downloading).
        setPhase("loading_models");
        setStatusMessage("تم فتح الكاميرا — جارٍ تجهيز قراءة ملامح الوجه…");

        const [faceView] = await Promise.all([faceViewPromise, modelsPromise]);
        if (cancelled) return;

        if (
          mode === "verify" &&
          (!faceView?.has_face_descriptor || !isValidFaceDescriptor(faceView.descriptor))
        ) {
          cleanupCamera();
          failStop("لم يتم تسجيل بصمة الوجه لحسابك بعد — يرجى مراجعة الإدارة لتسجيل بصمة الوجه.");
          return;
        }

        if (mode === "enroll" || mode === "capture") {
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
          livePreviewTimer = window.setTimeout(() => void checkLiveFace(), 400);
          return;
        }

        const savedDescriptor = faceView!.descriptor!;
        setPhase("scanning");
        setStatusMessage("انظر مباشرة إلى الكاميرا الأمامية — جارٍ مطابقة بصمة الوجه…");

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

  const handleRetry = () => {
    retryStreamRef.current = startFrontCameraStream();
    setAttemptSeed((n) => n + 1);
  };

  const handleCaptureAndSave = async () => {
    if (mode !== "enroll" && mode !== "capture") return;
    if (mode === "enroll" && !employeeId) return;
    const video = videoElRef.current;
    if (!video) {
      setErrorMessage("الكاميرا غير جاهزة بعد — حاول مرة أخرى.");
      return;
    }

    setErrorMessage(null);
    setPhase("saving");
    setStatusMessage("جارٍ استخراج بصمة الوجه…");

    try {
      const capture = await captureFaceDescriptor(video);
      if (!capture.ok) {
        setPhase("ready");
        setErrorMessage(capture.message);
        return;
      }

      if (mode === "capture") {
        toast.success("تم التقاط بصمة الوجه بنجاح — اضغط حفظ الموظف لإتمام التسجيل");
        cleanupCamera();
        onCapturedRef.current?.(capture.descriptor);
        onOpenChangeRef.current(false);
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

  const isCaptureFlow = mode === "enroll" || mode === "capture";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto overscroll-y-contain"
        data-testid="face-camera-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ScanFace className="h-5 w-5 text-teal-700" />
            {isCaptureFlow
              ? `تسجيل بصمة الوجه${employeeName ? `: ${employeeName}` : ""}`
              : "التحقق من بصمة الوجه لتسجيل الحضور"}
          </DialogTitle>
          <DialogDescription>
            {isCaptureFlow
              ? "وجّه الكاميرا نحو وجه الموظف في إضاءة واضحة ثم التقط بصمته الرقمية لحفظها."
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

            {(phase === "opening_camera" || phase === "saving" || phase === "verified") && (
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
              {phase === "loading_models" || phase === "scanning" ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-teal-700" />
              ) : liveFaceDetected ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <Camera className="h-4 w-4 shrink-0 text-teal-700" />
              )}
              <span>
                {isCaptureFlow && phase === "ready" && liveFaceDetected
                  ? "تم رصد وجه واضح داخل الإطار — اضغط «التقاط وحفظ بصمة الوجه»."
                  : statusMessage}
              </span>
            </div>
          )}
        </div>

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          {phase === "error" ? (
            <>
              <Button
                type="button"
                onClick={handleRetry}
                data-testid="retry-face-camera-btn"
              >
                <RefreshCw className="h-4 w-4" />
                إعادة المحاولة
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                data-testid="close-face-camera-btn"
              >
                إغلاق
              </Button>
            </>
          ) : isCaptureFlow ? (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => void handleCaptureAndSave()}
                  disabled={phase !== "ready" || deleting}
                  data-testid="capture-save-face-btn"
                >
                  {phase === "saving" || phase === "loading_models" || phase === "opening_camera" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ScanFace className="h-4 w-4" />
                  )}
                  التقاط وحفظ بصمة الوجه
                </Button>
                {mode === "enroll" && hasEnrolledFace && (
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
              <span />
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
