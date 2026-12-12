import { Capacitor } from "@capacitor/core";
import { API_ORIGIN } from "./api";
import { whenIntroDone } from "./intro-gate";
export const FACE_DESCRIPTOR_LENGTH = 128;
export const FACE_MATCH_THRESHOLD = 0.55;
const CAMERA_OPEN_TIMEOUT_MS = 15_000;
const MODEL_LOAD_TIMEOUT_MS = 35_000;
const PATCH_SAMPLE_SIZE = 16;

type FaceApiModule = typeof import("face-api.js");

let faceApiPromise: Promise<FaceApiModule> | null = null;
let landmarkModelsPromise: Promise<FaceApiModule> | null = null;
let modelsLoadPromise: Promise<FaceApiModule> | null = null;
let modelsWarmedUp = false;
let analysisCanvas: HTMLCanvasElement | null = null;
let warmupCanvas: HTMLCanvasElement | null = null;

export interface Point2D {
  x: number;
  y: number;
}

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PatchMetrics {
  lumaPatch: number[];
  meanBrightness: number;
  lumaStdDev: number;
  edgeSharpness: number;
}

export interface LiveFaceObservation {
  score: number;
  box: FaceBox;
  videoWidth: number;
  videoHeight: number;
  positions: readonly Point2D[];
  descriptor?: number[] | null;
  patch?: PatchMetrics | null;
}

export function getFaceModelsBaseUrl(
  baseUrl: string = import.meta.env.BASE_URL ?? "/",
  isAndroidNative: boolean = Capacitor.getPlatform() === "android",
  apiOrigin: string = API_ORIGIN,
): string {
  if (isAndroidNative && apiOrigin) {
    return `${apiOrigin}/models`;
  }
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

function pointDistance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function averagePoints(points: readonly Point2D[]): Point2D {
  if (points.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / points.length, y: sy / points.length };
}

function singleEyeEar(eye: readonly Point2D[]): number {
  const horiz = pointDistance(eye[0], eye[3]);
  if (horiz < 1e-3) return 0;
  const vert = pointDistance(eye[1], eye[5]) + pointDistance(eye[2], eye[4]);
  return vert / (2 * horiz);
}

export function computeEyeAspectRatio(positions: readonly Point2D[]): number {
  if (positions.length < 48) return 0;
  const left = singleEyeEar(positions.slice(36, 42));
  const right = singleEyeEar(positions.slice(42, 48));
  return (left + right) / 2;
}

export function computeMouthAspectRatio(positions: readonly Point2D[]): number {
  if (positions.length < 60) return 0;
  const horiz = pointDistance(positions[48], positions[54]);
  if (horiz < 1e-3) return 0;
  const vert = pointDistance(positions[50], positions[58]) + pointDistance(positions[52], positions[56]);
  return vert / (2 * horiz);
}

export function computeHeadPoseRatios(positions: readonly Point2D[]): {
  yawRatio: number;
  pitchRatio: number;
  rollRatio: number;
  eyeSpan: number;
} {
  if (positions.length < 48) {
    return { yawRatio: 1, pitchRatio: 1, rollRatio: 1, eyeSpan: 0 };
  }
  const leftEye = averagePoints(positions.slice(36, 42));
  const rightEye = averagePoints(positions.slice(42, 48));
  const eyeMid = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };
  const eyeSpan = pointDistance(leftEye, rightEye);
  const nose = positions[30];
  const chin = positions[8];
  if (eyeSpan < 1e-3) {
    return { yawRatio: 1, pitchRatio: 1, rollRatio: 1, eyeSpan: 0 };
  }
  const yawRatio = (nose.x - eyeMid.x) / (eyeSpan * 0.5);
  const faceHeight = Math.max(eyeSpan * 0.85, Math.abs(chin.y - eyeMid.y));
  const pitchRatio = (nose.y - eyeMid.y) / faceHeight;
  const rollRatio = Math.abs(leftEye.y - rightEye.y) / eyeSpan;
  return { yawRatio, pitchRatio, rollRatio, eyeSpan };
}

export function extractFacePatchMetrics(
  video: HTMLVideoElement,
  box: FaceBox,
): PatchMetrics | null {
  if (typeof document === "undefined") return null;
  if (!analysisCanvas) {
    analysisCanvas = document.createElement("canvas");
  }
  analysisCanvas.width = PATCH_SAMPLE_SIZE;
  analysisCanvas.height = PATCH_SAMPLE_SIZE;
  const ctx = analysisCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const sx = Math.max(0, Math.floor(box.x));
  const sy = Math.max(0, Math.floor(box.y));
  const sw = Math.max(1, Math.floor(Math.min(box.width, video.videoWidth - sx)));
  const sh = Math.max(1, Math.floor(Math.min(box.height, video.videoHeight - sy)));

  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, PATCH_SAMPLE_SIZE, PATCH_SAMPLE_SIZE);
  const { data } = ctx.getImageData(0, 0, PATCH_SAMPLE_SIZE, PATCH_SAMPLE_SIZE);

  const lumaPatch: number[] = [];
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    lumaPatch.push(luma);
    sum += luma;
  }
  const meanBrightness = sum / lumaPatch.length;
  let variance = 0;
  for (const v of lumaPatch) {
    const diff = v - meanBrightness;
    variance += diff * diff;
  }
  const lumaStdDev = Math.sqrt(variance / lumaPatch.length);

  let edgeTotal = 0;
  let edgeSamples = 0;
  for (let row = 0; row < PATCH_SAMPLE_SIZE - 1; row += 1) {
    for (let col = 0; col < PATCH_SAMPLE_SIZE - 1; col += 1) {
      const idx = row * PATCH_SAMPLE_SIZE + col;
      edgeTotal +=
        Math.abs(lumaPatch[idx] - lumaPatch[idx + 1]) +
        Math.abs(lumaPatch[idx] - lumaPatch[idx + PATCH_SAMPLE_SIZE]);
      edgeSamples += 2;
    }
  }
  const edgeSharpness = edgeSamples > 0 ? edgeTotal / edgeSamples : 0;

  return {
    lumaPatch,
    meanBrightness,
    lumaStdDev,
    edgeSharpness,
  };
}

export function patchMeanAbsoluteDiff(first: readonly number[], second: readonly number[]): number {
  const len = Math.min(first.length, second.length);
  if (len === 0) return 0;
  let total = 0;
  for (let i = 0; i < len; i += 1) {
    total += Math.abs(first[i] - second[i]);
  }
  return total / len;
}

export interface LiveFrameEvaluation {
  usable: boolean;
  livenessPassed: boolean;
  readyToFinalize: boolean;
  needsDescriptor: boolean;
  guidance: string;
  suspectStaticSpoof: boolean;
  descriptor?: number[];
  score?: number;
}

/**
 * Multi-frame clarity + anti-spoofing liveness tracker.
 * Designed to run at ~10-15 FPS using lightweight landmark tracking so natural blinks
 * and micro head turns succeed immediately on the first try while blocking static photos.
 */
export class LivenessSession {
  private frameCount = 0;
  private earValues: number[] = [];
  private marValues: number[] = [];
  private yawValues: number[] = [];
  private pitchValues: number[] = [];
  private prevPatch: number[] | null = null;
  private maxPatchDiff = 0;
  private patchComparisons = 0;
  private frozenPatchFrames = 0;
  private anchorDescriptor: number[] | null = null;
  private bestDescriptor: number[] | null = null;
  private bestScore = 0;
  private staticLandmarkFrames = 0;
  private lastEar = 0;
  private lastYaw = 0;
  private lastMar = 0;

  reset(): void {
    this.frameCount = 0;
    this.earValues = [];
    this.marValues = [];
    this.yawValues = [];
    this.pitchValues = [];
    this.prevPatch = null;
    this.maxPatchDiff = 0;
    this.patchComparisons = 0;
    this.frozenPatchFrames = 0;
    this.anchorDescriptor = null;
    this.bestDescriptor = null;
    this.bestScore = 0;
    this.staticLandmarkFrames = 0;
    this.lastEar = 0;
    this.lastYaw = 0;
    this.lastMar = 0;
  }

  hasAnchorDescriptor(): boolean {
    return this.anchorDescriptor !== null;
  }

  isLikelyStaticSpoof(): boolean {
    if (this.frameCount >= 4 && this.patchComparisons > 0 && this.maxPatchDiff < 0.75) return true;
    return this.staticLandmarkFrames >= 6 && !this.hasFacialMotion();
  }

  private hasDynamicFrames(): boolean {
    if (this.patchComparisons > 0) {
      return this.maxPatchDiff >= 0.9;
    }
    return true;
  }

  private hasFacialMotion(): boolean {
    if (this.frameCount < 2) return false;
    const minEar = Math.min(...this.earValues);
    const maxEar = Math.max(...this.earValues);
    const earSpan = maxEar - minEar;
    const blinkDetected = earSpan >= 0.036 || (minEar <= 0.23 && earSpan >= 0.028);

    const yawSpan = Math.max(...this.yawValues) - Math.min(...this.yawValues);
    const pitchSpan = Math.max(...this.pitchValues) - Math.min(...this.pitchValues);
    const head3dMotion = yawSpan >= 0.06 || pitchSpan >= 0.055;

    const marSpan = Math.max(...this.marValues) - Math.min(...this.marValues);
    const mouthMotion = marSpan >= 0.042;

    return blinkDetected || head3dMotion || mouthMotion;
  }

  observe(obs: LiveFaceObservation): LiveFrameEvaluation {
    if (obs.score < 0.55) {
      return {
        usable: false,
        livenessPassed: false,
        readyToFinalize: false,
        needsDescriptor: false,
        guidance: "الوجه غير واضح بما يكفي — اقترب قليلاً وحسّن الإضاءة.",
        suspectStaticSpoof: false,
      };
    }

    const widthRatio = obs.box.width / Math.max(1, obs.videoWidth);
    const heightRatio = obs.box.height / Math.max(1, obs.videoHeight);
    if (widthRatio < 0.16 || heightRatio < 0.18) {
      return {
        usable: false,
        livenessPassed: false,
        readyToFinalize: false,
        needsDescriptor: false,
        guidance: "اقترب قليلاً من الكاميرا ليظهر وجهك بوضوح داخل الإطار.",
        suspectStaticSpoof: false,
      };
    }

    const edgeMargin = 2;
    if (
      obs.box.x < edgeMargin ||
      obs.box.y < edgeMargin ||
      obs.box.x + obs.box.width > obs.videoWidth - edgeMargin ||
      obs.box.y + obs.box.height > obs.videoHeight - edgeMargin
    ) {
      return {
        usable: false,
        livenessPassed: false,
        readyToFinalize: false,
        needsDescriptor: false,
        guidance: "ضع وجهك بالكامل في منتصف الإطار البيضاوي.",
        suspectStaticSpoof: false,
      };
    }

    if (obs.patch) {
      if (obs.patch.meanBrightness < 35) {
        return {
          usable: false,
          livenessPassed: false,
          readyToFinalize: false,
          needsDescriptor: false,
          guidance: "الإضاءة منخفضة جداً — انتقل لمكان أكثر إضاءة لالتقاط الملامح.",
          suspectStaticSpoof: false,
        };
      }
      if (obs.patch.meanBrightness > 236) {
        return {
          usable: false,
          livenessPassed: false,
          readyToFinalize: false,
          needsDescriptor: false,
          guidance: "الإضاءة قوية أو هناك انعكاس شديد — ابتعد عن الضوء المباشر.",
          suspectStaticSpoof: false,
        };
      }
      if (obs.patch.lumaStdDev < 10.0 || obs.patch.edgeSharpness < 1.9) {
        return {
          usable: false,
          livenessPassed: false,
          readyToFinalize: false,
          needsDescriptor: false,
          guidance: "تفاصيل الوجه ضبابية أو غير واضحة — ثبّت الهاتف ووضح ملامح الوجه.",
          suspectStaticSpoof: true,
        };
      }
    }

    const { yawRatio, pitchRatio, rollRatio, eyeSpan } = computeHeadPoseRatios(obs.positions);
    if (eyeSpan < 16 || rollRatio > 0.3) {
      return {
        usable: false,
        livenessPassed: false,
        readyToFinalize: false,
        needsDescriptor: false,
        guidance: "أبقِ رأسك مستقيماً أمام الكاميرا.",
        suspectStaticSpoof: false,
      };
    }

    if (Math.abs(yawRatio) > 0.44 || pitchRatio < 0.14 || pitchRatio > 0.74) {
      return {
        usable: false,
        livenessPassed: false,
        readyToFinalize: false,
        needsDescriptor: false,
        guidance: "انظر مباشرة نحو الكاميرا لتصبح جميع الملامح واضحة.",
        suspectStaticSpoof: false,
      };
    }

    const validDescriptor =
      obs.descriptor && isValidFaceDescriptor(obs.descriptor) ? obs.descriptor : null;

    if (validDescriptor) {
      if (this.anchorDescriptor) {
        const drift = euclideanDistance(this.anchorDescriptor, validDescriptor);
        if (drift > 0.46) {
          this.reset();
          return {
            usable: false,
            livenessPassed: false,
            readyToFinalize: false,
            needsDescriptor: false,
            guidance: "تغيّر الوجه أمام الكاميرا — ثبّت وجهاً واحداً فقط وأعد التحقق.",
            suspectStaticSpoof: true,
          };
        }
      } else {
        this.anchorDescriptor = validDescriptor;
      }
    }

    if (obs.patch) {
      if (this.prevPatch) {
        const diff = patchMeanAbsoluteDiff(this.prevPatch, obs.patch.lumaPatch);
        // Sudden extreme full-face luminance jump suggests swapping a photo mid-check.
        if (diff > 45 && this.frameCount >= 2) {
          this.reset();
          return {
            usable: false,
            livenessPassed: false,
            readyToFinalize: false,
            needsDescriptor: false,
            guidance: "حدث تغيّر مفاجئ أمام الكاميرا — أعد توسيط وجهك للتحقق.",
            suspectStaticSpoof: true,
          };
        }
        this.patchComparisons += 1;
        this.maxPatchDiff = Math.max(this.maxPatchDiff, diff);
        if (diff < 0.75) {
          this.frozenPatchFrames += 1;
        }
      }
      this.prevPatch = obs.patch.lumaPatch;
    }

    const ear = computeEyeAspectRatio(obs.positions);
    const mar = computeMouthAspectRatio(obs.positions);
    this.earValues.push(ear);
    this.marValues.push(mar);
    this.yawValues.push(yawRatio);
    this.pitchValues.push(pitchRatio);
    this.frameCount += 1;

    if (this.frameCount > 1) {
      const landmarkDelta =
        Math.abs(ear - this.lastEar) +
        Math.abs(yawRatio - this.lastYaw) +
        Math.abs(mar - this.lastMar);
      if (landmarkDelta < 0.013) {
        this.staticLandmarkFrames += 1;
      } else {
        this.staticLandmarkFrames = Math.max(0, this.staticLandmarkFrames - 1);
      }
    }
    this.lastEar = ear;
    this.lastYaw = yawRatio;
    this.lastMar = mar;

    const frontalClear = Math.abs(yawRatio) <= 0.3 && ear >= 0.19;
    if (frontalClear && validDescriptor && obs.score >= this.bestScore) {
      this.bestDescriptor = validDescriptor;
      this.bestScore = obs.score;
    }

    if (
      this.frameCount >= 4 &&
      this.patchComparisons >= 3 &&
      this.frozenPatchFrames >= this.frameCount - 1 &&
      this.maxPatchDiff < 0.75
    ) {
      return {
        usable: true,
        livenessPassed: false,
        readyToFinalize: false,
        needsDescriptor: false,
        guidance: "الصورة تبدو ثابتة جداً — يجب وجود شخص حي أمام الكاميرا وليس صورة.",
        suspectStaticSpoof: true,
      };
    }

    const livenessPassed = this.frameCount >= 3 && this.hasDynamicFrames() && this.hasFacialMotion();
    if (!livenessPassed) {
      return {
        usable: true,
        livenessPassed: false,
        readyToFinalize: false,
        needsDescriptor: false,
        guidance:
          this.frameCount >= 5 && this.staticLandmarkFrames >= 4
            ? "لم تُرصد حركة حيوية — ارمش بعينيك أو حرّك رأسك قليلاً (لا تستخدم صورة ثابتة)."
            : "ارمش بعينيك أو حرّك رأسك قليلاً للتحقق الفوري…",
        suspectStaticSpoof: this.staticLandmarkFrames >= 5,
      };
    }

    const finalDescriptor = frontalClear ? validDescriptor : null;
    if (!finalDescriptor) {
      return {
        usable: true,
        livenessPassed: true,
        readyToFinalize: false,
        needsDescriptor: frontalClear,
        guidance: frontalClear
          ? "تم التحقق من الحيوية — جارٍ إتمام المطابقة تلقائياً…"
          : "تم التحقق من الحيوية — انظر مباشرةً وافتح عينيك لحظة…",
        suspectStaticSpoof: false,
      };
    }

    return {
      usable: true,
      livenessPassed: true,
      readyToFinalize: true,
      needsDescriptor: false,
      guidance: "تم التحقق من الحيوية ووضوح الملامح — جارٍ التنفيذ تلقائياً…",
      suspectStaticSpoof: false,
      descriptor: finalDescriptor,
      score: Math.max(obs.score, this.bestScore),
    };
  }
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

async function loadFastDetectorAndLandmarks(faceapi: FaceApiModule, modelUrl: string): Promise<void> {
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
    faceapi.nets.faceLandmark68Net.loadFromUri(modelUrl),
  ]);
}

async function loadRecognitionNet(faceapi: FaceApiModule, modelUrl: string): Promise<void> {
  await faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl);
}

async function warmUpFaceNets(faceapi: FaceApiModule): Promise<void> {
  if (modelsWarmedUp || typeof document === "undefined") return;
  modelsWarmedUp = true;
  await new Promise((resolve) => window.setTimeout(resolve, 120));
  try {
    if (!warmupCanvas) {
      warmupCanvas = document.createElement("canvas");
      warmupCanvas.width = 128;
      warmupCanvas.height = 128;
    }
    await faceapi
      .detectSingleFace(
        warmupCanvas,
        new faceapi.TinyFaceDetectorOptions({ inputSize: 160, scoreThreshold: 0.9 }),
      )
      .withFaceLandmarks()
      .withFaceDescriptor();
  } catch {
    // Non-fatal: real camera path still works even if warmup tensor allocation fails.
  }
}

export async function loadLandmarkModels(baseUrl?: string): Promise<FaceApiModule> {
  if (!landmarkModelsPromise) {
    landmarkModelsPromise = withTimeout(
      (async () => {
        const faceapi = await getFaceApi();
        const modelUrl = getFaceModelsBaseUrl(baseUrl);
        try {
          await loadFastDetectorAndLandmarks(faceapi, modelUrl);
        } catch (firstError) {
          try {
            if (faceapi.tf.getBackend() !== "cpu") {
              faceapi.tf.setBackend("cpu");
              await loadFastDetectorAndLandmarks(faceapi, modelUrl);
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
      landmarkModelsPromise = null;
      throw error;
    });
  }
  return landmarkModelsPromise;
}

export async function loadFaceModels(baseUrl?: string): Promise<FaceApiModule> {
  if (!modelsLoadPromise) {
    modelsLoadPromise = withTimeout(
      (async () => {
        const faceapi = await loadLandmarkModels(baseUrl);
        const modelUrl = getFaceModelsBaseUrl(baseUrl);
        try {
          await loadRecognitionNet(faceapi, modelUrl);
        } catch (firstError) {
          // Some older mobile WebViews fail initializing WebGL tensors; fall back to CPU backend cleanly.
          try {
            if (faceapi.tf.getBackend() !== "cpu") {
              faceapi.tf.setBackend("cpu");
              await loadFastDetectorAndLandmarks(faceapi, modelUrl);
              await loadRecognitionNet(faceapi, modelUrl);
            } else {
              throw firstError;
            }
          } catch {
            throw new Error("تعذّر تحميل نماذج بصمة الوجه — تحقق من اتصال الإنترنت ثم أعد المحاولة.");
          }
        }
        await warmUpFaceNets(faceapi);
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

export function preloadFaceRecognition(): void {
  if (typeof window === "undefined") return;
  whenIntroDone(() => {
    const startLoad = () => {
      loadFaceModels().catch(() => undefined);
    };
    const idleApi = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof idleApi.requestIdleCallback === "function") {
      idleApi.requestIdleCallback(startLoad, { timeout: 2_500 });
    } else {
      window.setTimeout(startLoad, 300);
    }
  });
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
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
      });
    } catch (error) {
      const name =
        typeof error === "object" && error !== null && "name" in error
          ? String((error as { name?: unknown }).name ?? "")
          : "";
      if (name === "OverconstrainedError") {
        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: "user" } },
          });
        } catch {
          return await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        }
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

export type LiveFaceStepResult =
  | {
      status: "ready";
      descriptor: number[];
      score: number;
      guidance: string;
    }
  | {
      status: "progress";
      usable: boolean;
      livenessPassed: boolean;
      suspectStaticSpoof: boolean;
      reason: "not_ready" | "no_face" | "multiple_faces" | "quality" | "liveness";
      guidance: string;
    };

export async function evaluateLiveFaceStep(
  video: HTMLVideoElement,
  session: LivenessSession,
): Promise<LiveFaceStepResult> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return {
      status: "progress",
      usable: false,
      livenessPassed: false,
      suspectStaticSpoof: false,
      reason: "not_ready",
      guidance: "الكاميرا ما زالت قيد التحضير — انتظر لحظة…",
    };
  }

  const faceapi = await loadLandmarkModels();
  const detections = await faceapi
    .detectAllFaces(
      video,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 }),
    )
    .withFaceLandmarks();

  if (detections.length === 0) {
    return {
      status: "progress",
      usable: false,
      livenessPassed: false,
      suspectStaticSpoof: false,
      reason: "no_face",
      guidance: "ضع وجهك داخل الإطار البيضاوي مع إضاءة واضحة…",
    };
  }

  if (detections.length > 1) {
    session.reset();
    return {
      status: "progress",
      usable: false,
      livenessPassed: false,
      suspectStaticSpoof: false,
      reason: "multiple_faces",
      guidance: "تم رصد أكثر من وجه أمام الكاميرا — يرجى وجود شخص واحد فقط.",
    };
  }

  const det = detections[0];
  const box: FaceBox = {
    x: det.detection.box.x,
    y: det.detection.box.y,
    width: det.detection.box.width,
    height: det.detection.box.height,
  };
  const patch = extractFacePatchMetrics(video, box);

  // Only compute heavy ResNet descriptor on the initial anchor frame (if recognition net is ready)
  // or when liveness has completed — keeping the live tracking loop ~10x faster on mobile.
  let frameDescriptor: number[] | null = null;
  const recognitionReady = Boolean(faceapi.nets.faceRecognitionNet.isLoaded);
  if (!session.hasAnchorDescriptor() && recognitionReady) {
    const descRes = await faceapi
      .detectSingleFace(
        video,
        new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 }),
      )
      .withFaceLandmarks()
      .withFaceDescriptor();
    if (descRes) {
      frameDescriptor = Array.from(descRes.descriptor);
    }
  }

  let evaluation = session.observe({
    score: det.detection.score,
    box,
    videoWidth: video.videoWidth,
    videoHeight: video.videoHeight,
    positions: det.landmarks.positions,
    descriptor: frameDescriptor,
    patch,
  });

  if (evaluation.needsDescriptor) {
    const fullApi = await loadFaceModels();
    const finalDet = await fullApi
      .detectSingleFace(
        video,
        new fullApi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 }),
      )
      .withFaceLandmarks()
      .withFaceDescriptor();
    if (finalDet) {
      const finalBox: FaceBox = {
        x: finalDet.detection.box.x,
        y: finalDet.detection.box.y,
        width: finalDet.detection.box.width,
        height: finalDet.detection.box.height,
      };
      const finalPatch = extractFacePatchMetrics(video, finalBox);
      evaluation = session.observe({
        score: finalDet.detection.score,
        box: finalBox,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        positions: finalDet.landmarks.positions,
        descriptor: Array.from(finalDet.descriptor),
        patch: finalPatch,
      });
    }
  }

  if (evaluation.readyToFinalize && evaluation.descriptor) {
    return {
      status: "ready",
      descriptor: evaluation.descriptor,
      score: evaluation.score ?? det.detection.score,
      guidance: evaluation.guidance,
    };
  }

  return {
    status: "progress",
    usable: evaluation.usable,
    livenessPassed: evaluation.livenessPassed,
    suspectStaticSpoof: evaluation.suspectStaticSpoof,
    reason: evaluation.usable ? "liveness" : "quality",
    guidance: evaluation.guidance,
  };
}
