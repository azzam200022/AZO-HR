export const FACE_DESCRIPTOR_LENGTH = 128;
export const FACE_MATCH_THRESHOLD = 0.55;
const CAMERA_OPEN_TIMEOUT_MS = 15_000;
const MODEL_LOAD_TIMEOUT_MS = 35_000;

type FaceApiModule = typeof import("face-api.js");

let faceApiPromise: Promise<FaceApiModule> | null = null;
let modelsLoadPromise: Promise<FaceApiModule> | null = null;

export function getFaceModelsBaseUrl(baseUrl: string = import.meta.env.BASE_URL ?? "/"): string {
  const normalized = baseUrl.trim() || "/";
  const prefix = normalized.endsWith("/") ? normalized : `${normalized}/`;
  return `${prefix}models`;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function isValidFaceDescriptor(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length !== FACE_DESCRIPTOR_LENGTH) {
    return false;
  }
  let squaredNorm = 0;
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item) || Math.abs(item) > 10) {
      return false;
    }
    squaredNorm += item * item;
  }
  const norm = Math.sqrt(squaredNorm);
  return norm >= 0.1 && norm <= 5.0;
}

export function euclideanDistance(first: readonly number[], second: readonly number[]): number {
  if (first.length !== FACE_DESCRIPTOR_LENGTH || second.length !== FACE_DESCRIPTOR_LENGTH) {
    throw new Error("يجب أن تحتوي بصمة الوجه على 128 قيمة رقمية.");
  }
  let sum = 0;
  for (let i = 0; i < FACE_DESCRIPTOR_LENGTH; i += 1) {
    const diff = first[i] - second[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function isFaceMatch(
  savedDescriptor: readonly number[],
  candidateDescriptor: readonly number[],
  threshold: number = FACE_MATCH_THRESHOLD,
): { matched: boolean; distance: number } {
  const distance = euclideanDistance(savedDescriptor, candidateDescriptor);
  return { matched: distance <= threshold, distance };
}

async function getFaceApi(): Promise<FaceApiModule> {
  if (!faceApiPromise) {
    faceApiPromise = import("face-api.js").catch((error) => {
      faceApiPromise = null;
      throw error;
    });
  }
  return faceApiPromise;
}

async function loadAllFaceNets(faceapi: FaceApiModule, modelUrl: string): Promise<void> {
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
    faceapi.nets.faceLandmark68Net.loadFromUri(modelUrl),
    faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
  ]);
}

export async function loadFaceModels(baseUrl?: string): Promise<FaceApiModule> {
  if (!modelsLoadPromise) {
    modelsLoadPromise = withTimeout(
      (async () => {
        const faceapi = await getFaceApi();
        const modelUrl = getFaceModelsBaseUrl(baseUrl);
        try {
          await loadAllFaceNets(faceapi, modelUrl);
        } catch (firstError) {
          // Some older mobile WebViews fail initializing WebGL tensors; fall back to CPU backend cleanly.
          try {
            if (faceapi.tf.getBackend() !== "cpu") {
              faceapi.tf.setBackend("cpu");
              await loadAllFaceNets(faceapi, modelUrl);
            } else {
              throw firstError;
            }
          } catch {
            throw new Error("تعذّر تحميل نماذج بصمة الوجه — تحقق من اتصال الإنترنت ثم أعد المحاولة.");
          }
        }
        return faceapi;
      })(),
      MODEL_LOAD_TIMEOUT_MS,
      "استغرق تجهيز نماذج بصمة الوجه وقتاً طويلاً — تحقق من الاتصال ثم أعد المحاولة.",
    ).catch((error) => {
      modelsLoadPromise = null;
      throw error;
    });
  }
  return modelsLoadPromise;
}

export function cameraErrorToArabic(error: unknown): string {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  const message = error instanceof Error ? error.message : String(error ?? "");

  if (name === "NotAllowedError" || name === "PermissionDeniedError" || message.includes("Permission")) {
    return "تم رفض صلاحية الكاميرا — فعّل إذن الكاميرا للتطبيق أو المتصفح ثم أعد المحاولة.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "لم يتم العثور على كاميرا أمامية متاحة في هذا الجهاز.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "الكاميرا قيد الاستخدام حالياً في تطبيق آخر — أغلقه ثم أعد المحاولة.";
  }
  if (name === "OverconstrainedError") {
    return "تعذر فتح الكاميرا الأمامية بالإعدادات المطلوبة.";
  }
  if (message.trim()) return message;
  return "تعذر تشغيل الكاميرا — تحقق من الصلاحيات ثم أعد المحاولة.";
}

export async function openFrontCameraStream(): Promise<MediaStream> {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    throw new Error("استخدام الكاميرا يتطلب فتح مواردي عبر اتصال آمن HTTPS.");
  }
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("المتصفح أو الجهاز لا يدعم فتح الكاميرا للتحقق من بصمة الوجه.");
  }

  const requestStream = async (): Promise<MediaStream> => {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "user" },
        },
      });
    } catch (error) {
      const name =
        typeof error === "object" && error !== null && "name" in error
          ? String((error as { name?: unknown }).name ?? "")
          : "";
      if (name === "OverconstrainedError") {
        return await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      }
      throw error;
    }
  };

  try {
    return await withTimeout(
      requestStream(),
      CAMERA_OPEN_TIMEOUT_MS,
      "انتهت مهلة تشغيل الكاميرا — تأكد من منح صلاحية الكاميرا وإغلاق أي تطبيق يستخدمها ثم أعد المحاولة.",
    );
  } catch (error) {
    throw new Error(cameraErrorToArabic(error));
  }
}

export function startFrontCameraStream(): Promise<MediaStream> {
  const promise = openFrontCameraStream();
  promise.catch(() => undefined);
  return promise;
}

export function stopCameraStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export type FaceCaptureResult =
  | { ok: true; descriptor: number[]; score: number }
  | { ok: false; reason: "not_ready" | "no_face" | "multiple_faces" | "invalid"; message: string };

export async function captureFaceDescriptor(video: HTMLVideoElement): Promise<FaceCaptureResult> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return {
      ok: false,
      reason: "not_ready",
      message: "الكاميرا ما زالت قيد التحضير — انتظر لحظة وحاول مرة أخرى.",
    };
  }
  const faceapi = await loadFaceModels();
  const detections = await faceapi
    .detectAllFaces(
      video,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 }),
    )
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (detections.length === 0) {
    return {
      ok: false,
      reason: "no_face",
      message: "لم يتم اكتشاف وجه واضح أمام الكاميرا — ثبّت وجهك داخل الإطار مع إضاءة جيدة.",
    };
  }
  if (detections.length > 1) {
    return {
      ok: false,
      reason: "multiple_faces",
      message: "تم رصد أكثر من وجه أمام الكاميرا — يرجى وجود شخص واحد فقط.",
    };
  }
  const descriptor = Array.from(detections[0].descriptor);
  if (!isValidFaceDescriptor(descriptor)) {
    return {
      ok: false,
      reason: "invalid",
      message: "تعذّر استخراج بصمة وجه صالحة — أعد المحاولة بإضاءة أوضح.",
    };
  }
  return {
    ok: true,
    descriptor,
    score: detections[0].detection.score,
  };
}
