import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Camera, CheckCircle2, Loader2, RefreshCw, ScanFace, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiDelete, apiGetNoCache, apiPost } from "@/lib/api";
import { errorText } from "@/lib/format";
import {
  LivenessSession,
  cameraErrorToArabic,
  evaluateLiveFaceStep,
  isFaceMatch,
  isValidFaceDescriptor,
  loadFaceModels,
  loadLandmarkModels,
  startFrontCameraStream,
  stopCameraStream,
} from "@/lib/face-recognition";
import type { Employee, FaceDescriptorView } from "@/lib/types";

type FaceDialogMode = "enroll" | "capture" | "verify";

interface FaceCameraDialogProps {
  mode: FaceDialogMode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee?: Employee | null;
  employeeName?: string;
  initialStreamPromise?: Promise<MediaStream> | null;
  onEnrolled?: (employee: Employee) => void;
  onCaptured?: (descriptor: number[]) => void;
  onVerified?: (descriptor: number[]) => void;
}

type CameraPhase =
  | "opening_camera"
  | "loading_models"
  | "scanning"
  | "saving"
  | "verified"
  | "error";

const AUTO_SCAN_POLL_MS = 80;
const AUTO_SCAN_TIMEOUT_MS = 14_000;

export default function FaceCameraDialog({
  mode,
  open,
  onOpenChange,
  employee,
  employeeName: propEmployeeName,
  initialStreamPromise,
  onEnrolled,
  onCaptured,
  onVerified,
}: FaceCameraDialogProps) {
  const queryClient = useQueryClient();
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const initialStreamRef = useRef<Promise<MediaStream> | null>(null);
  const retryStreamRef = useRef<Promise<MediaStream> | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  const onEnrolledRef = useRef(onEnrolled);
  const onCapturedRef = useRef(onCaptured);
  const onVerifiedRef = useRef(onVerified);
  const employeeId = employee?.id;
  const employeeName = employee?.name ?? propEmployeeName;
  const hasEnrolledFace = Boolean(employee?.has_face_descriptor);

  const [phase, setPhase] = useState<CameraPhase>("opening_camera");
  const [statusMessage, setStatusMessage] = useState("جارٍ تشغيل الكاميرا…");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [liveFaceDetected, setLiveFaceDetected] = useState(false);
  const [livenessConfirmed, setLivenessConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [attemptSeed, setAttemptSeed] = useState(0);

  useEffect(() => {
    initialStreamRef.current = initialStreamPromise ?? null;
  }, [initialStreamPromise]);

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
    onEnrolledRef.current = onEnrolled;
    onCapturedRef.current = onCaptured;
    onVerifiedRef.current = onVerified;
  }, [onOpenChange, onEnrolled, onCaptured, onVerified]);

  const attachStreamToVideo = useCallback(async (video: HTMLVideoElement, stream: MediaStream) => {
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    try {
      await video.play();
    } catch {
      // Autoplay with muted+playsInline may settle on loadedmetadata.
    }
  }, []);

  const setVideoNode = useCallback(
    (node: HTMLVideoElement | null) => {
      videoElRef.current = node;
      if (node && streamRef.current) {
        void attachStreamToVideo(node, streamRef.current);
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
      setPhase("opening_camera");
      setStatusMessage("جارٍ تشغيل الكاميرا…");
      setErrorMessage(null);
      setLiveFaceDetected(false);
      setLivenessConfirmed(false);
      return;
    }

    if (mode === "enroll" && !employeeId) {
      setPhase("error");
      setErrorMessage("يرجى اختيار الموظف أولاً قبل تسجيل بصمة الوجه.");
      return;
    }

    let cancelled = false;
    let scanTimer: number | undefined;
    const livenessSession = new LivenessSession();

    const failStop = (message: string) => {
      if (cancelled) return;
      setPhase("error");
      setErrorMessage(message);
      setStatusMessage(message);
      setLiveFaceDetected(false);
      setLivenessConfirmed(false);
    };

    const waitForVideoFrames = async (): Promise<HTMLVideoElement> => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if (cancelled) throw new Error("cancelled");
        const el = videoElRef.current;
        if (el && el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0) {
          return el;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 25));
      }
      const fallback = videoElRef.current;
      if (fallback) return fallback;
      throw new Error("تعذر تهيئة معاينة الفيديو — أعد فتح نافذة الكاميرا.");
    };

    const start = async () => {
      try {
        setPhase("opening_camera");
        setErrorMessage(null);
        setLiveFaceDetected(false);
        setLivenessConfirmed(false);
        setStatusMessage("جارٍ فتح الكاميرا الأمامية…");

        const pendingStream =
          retryStreamRef.current ?? initialStreamRef.current ?? startFrontCameraStream();
        retryStreamRef.current = null;
        initialStreamRef.current = null;

        // Load lightweight landmark net (~540KB) immediately while full recognition net + warmup finish in background.
        const landmarkModelsPromise = loadLandmarkModels();
        landmarkModelsPromise.catch(() => undefined);
        const fullModelsPromise = loadFaceModels();
        fullModelsPromise.catch(() => undefined);

        let earlyMissingFaceError: string | null = null;
        const faceViewPromise =
          mode === "verify"
            ? apiGetNoCache<FaceDescriptorView>("/me/face-descriptor")
            : Promise.resolve(null);
        if (mode === "verify") {
          void faceViewPromise
            .then((view) => {
              if (!view?.has_face_descriptor || !isValidFaceDescriptor(view.descriptor)) {
                earlyMissingFaceError =
                  "لم يتم تسجيل بصمة الوجه لحسابك بعد — يرجى مراجعة الإدارة لتسجيل بصمة الوجه.";
              }
            })
            .catch(() => undefined);
        }

        const stream = await pendingStream;
        if (cancelled) {
          stopCameraStream(stream);
          return;
        }

        streamRef.current = stream;
        if (videoElRef.current) {
          await attachStreamToVideo(videoElRef.current, stream);
        }

        const video = await waitForVideoFrames();
        if (cancelled) return;

        setPhase("loading_models");
        setStatusMessage("تم فتح الكاميرا — جارٍ تجهيز فحص الملامح والحيوية…");

        await landmarkModelsPromise;
        if (cancelled) return;

        if (earlyMissingFaceError) {
          cleanupCamera();
          failStop(earlyMissingFaceError);
          return;
        }

        setPhase("scanning");
        setStatusMessage(
          mode === "verify"
            ? "انظر للكاميرا وارمش بعينيك أو حرّك رأسك قليلاً للتحقق الفوري…"
            : "وجّه وجهك داخل الإطار وارمش بعينيك أو حرّك رأسك قليلاً للحفظ التلقائي…",
        );

        let lastGuidance =
          "لم يتم رصد وجه واضح وحيوي أمام الكاميرا — تأكد من الإضاءة الجيدة وعدم استخدام صورة ثابتة.";
        let multipleFacesStops = 0;
        const scanDeadline = Date.now() + AUTO_SCAN_TIMEOUT_MS;

        while (Date.now() < scanDeadline) {
          if (cancelled) return;
          if (earlyMissingFaceError) {
            cleanupCamera();
            failStop(earlyMissingFaceError);
            return;
          }

          const step = await evaluateLiveFaceStep(video, livenessSession);
          if (cancelled) return;

          if (step.status === "progress") {
            setLiveFaceDetected(step.usable);
            setLivenessConfirmed(step.livenessPassed);
            setStatusMessage(step.guidance);
            lastGuidance = step.guidance;

            if (step.reason === "multiple_faces") {
              multipleFacesStops += 1;
              if (multipleFacesStops >= 5) {
                cleanupCamera();
                failStop(`${step.guidance} تم إيقاف العملية.`);
                return;
              }
            } else {
              multipleFacesStops = 0;
            }

            if (Date.now() < scanDeadline) {
              await new Promise((resolve) => {
                scanTimer = window.setTimeout(resolve, AUTO_SCAN_POLL_MS);
              });
            }
            continue;
          }

          // Live, sharp, frontal descriptor captured automatically!
          setLiveFaceDetected(true);
          setLivenessConfirmed(true);

          if (mode === "verify") {
            const faceView = await faceViewPromise;
            if (cancelled) return;
            if (!faceView?.has_face_descriptor || !isValidFaceDescriptor(faceView.descriptor)) {
              cleanupCamera();
              failStop("لم يتم تسجيل بصمة الوجه لحسابك بعد — يرجى مراجعة الإدارة لتسجيل بصمة الوجه.");
              return;
            }
            const { matched } = isFaceMatch(faceView.descriptor, step.descriptor);
            if (!matched) {
              cleanupCamera();
              failStop("بصمة الوجه غير مطابقة لبصمة الموظف المسجلة — تم إيقاف تسجيل الحضور.");
              return;
            }
            setPhase("verified");
            setStatusMessage("تم التحقق من الحيوية ومطابقة بصمة الوجه — جارٍ إتمام تسجيل الحضور…");
            cleanupCamera();
            window.setTimeout(() => {
              if (cancelled) return;
              onOpenChangeRef.current(false);
              onVerifiedRef.current?.(step.descriptor);
            }, 350);
            return;
          }

          if (mode === "capture") {
            setPhase("verified");
            setStatusMessage("تم التقاط بصمة الوجه الحية بنجاح — جاهزة للحفظ.");
            toast.success("تم التقاط بصمة الوجه تلقائياً — اضغط حفظ الموظف لإتمام التسجيل");
            cleanupCamera();
            window.setTimeout(() => {
              if (cancelled) return;
              onCapturedRef.current?.(step.descriptor);
              onOpenChangeRef.current(false);
            }, 300);
            return;
          }

          // mode === "enroll": auto-save immediately to backend
          setPhase("saving");
          setStatusMessage("تم التحقق من وضوح الملامح والحيوية — جارٍ حفظ البصمة تلقائياً…");
          const updated = await apiPost<Employee>(`/employees/${employeeId}/face-descriptor`, {
            descriptor: step.descriptor,
            liveness_verified: true,
          });
          if (cancelled) return;
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["employees"] }),
            queryClient.invalidateQueries({ queryKey: ["employee-report", employeeId] }),
          ]);
          setPhase("verified");
          setStatusMessage(`تم تسجيل بصمة الوجه للموظف ${updated.name} بنجاح.`);
          toast.success(`تم تسجيل بصمة الوجه للموظف ${updated.name} بنجاح`);
          cleanupCamera();
          window.setTimeout(() => {
            if (cancelled) return;
            onEnrolledRef.current?.(updated);
            onOpenChangeRef.current(false);
          }, 350);
          return;
        }

        cleanupCamera();
        if (livenessSession.isLikelyStaticSpoof()) {
          failStop(
            "تم رفض العملية: لم يتم التحقق من حيوية الوجه (يُشتبه باستخدام صورة ثابتة بدلاً من شخص حقيقي أمام الكاميرا).",
          );
          return;
        }
        failStop(`${lastGuidance} أعد المحاولة في إضاءة أوضح.`);
      } catch (error) {
        if (cancelled) return;
        cleanupCamera();
        failStop(error instanceof Error ? cameraErrorToArabic(error) : errorText(error));
      }
    };

    void start();

    return () => {
      cancelled = true;
      if (scanTimer !== undefined) window.clearTimeout(scanTimer);
      cleanupCamera();
    };
  }, [open, mode, employeeId, attemptSeed, attachStreamToVideo, cleanupCamera, queryClient]);

  const handleRetry = () => {
    retryStreamRef.current = startFrontCameraStream();
    setAttemptSeed((n) => n + 1);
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
              ? `تسجيل بصمة الوجه التلقائي${employeeName ? `: ${employeeName}` : ""}`
              : "التحقق الحيوي من بصمة الوجه لتسجيل الحضور"}
          </DialogTitle>
          <DialogDescription>
            {isCaptureFlow
              ? "لكل موظف بصمة وجه واحدة فقط. انظر مباشرة إلى الكاميرا في إضاءة واضحة، وسيتم التقاط الملامح والتحقق من الحيوية تلقائياً دون أي ضغط."
              : "تُفتح الكاميرا الأمامية للتحقق من وجودك شخصياً ومطابقة بصمة وجهك تلقائياً قبل إتمام تسجيل الحضور."}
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
                  phase === "verified" || livenessConfirmed
                    ? "h-48 w-36 rounded-full border-2 border-emerald-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)] transition-colors"
                    : phase === "error"
                      ? "h-48 w-36 rounded-full border-2 border-rose-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] transition-colors"
                      : liveFaceDetected
                        ? "h-48 w-36 rounded-full border-2 border-teal-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)] transition-colors"
                        : "h-48 w-36 rounded-full border-2 border-dashed border-white/75 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)] transition-colors"
                }
              />
            </div>

            {phase === "scanning" && (
              <div className="pointer-events-none absolute inset-x-3 top-3 flex items-center justify-between gap-2 text-[11px] font-semibold">
                <span
                  className={
                    liveFaceDetected
                      ? "inline-flex items-center gap-1 rounded-full bg-teal-600/85 px-2.5 py-1 text-white"
                      : "inline-flex items-center gap-1 rounded-full bg-slate-900/75 px-2.5 py-1 text-slate-200"
                  }
                >
                  <Camera className="h-3.5 w-3.5" />
                  {liveFaceDetected ? "ملامح الوجه واضحة" : "توسيط الوجه"}
                </span>
                <span
                  className={
                    livenessConfirmed
                      ? "inline-flex items-center gap-1 rounded-full bg-emerald-600/90 px-2.5 py-1 text-white"
                      : "inline-flex items-center gap-1 rounded-full bg-amber-500/85 px-2.5 py-1 text-white"
                  }
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {livenessConfirmed ? "تم تأكيد الحيوية" : "التحقق من الحيوية…"}
                </span>
              </div>
            )}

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
              {phase === "loading_models" || phase === "scanning" || phase === "saving" ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-teal-700" />
              ) : liveFaceDetected ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <Camera className="h-4 w-4 shrink-0 text-teal-700" />
              )}
              <span>{statusMessage}</span>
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
                disabled={phase === "saving" || phase === "verified" || deleting}
                data-testid="close-face-camera-btn"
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
