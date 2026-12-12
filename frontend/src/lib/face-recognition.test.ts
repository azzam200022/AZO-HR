import { describe, expect, it } from "vitest";
import {
  FACE_MATCH_THRESHOLD,
  LivenessSession,
  type PatchMetrics,
  type Point2D,
  cameraErrorToArabic,
  computeEyeAspectRatio,
  computeHeadPoseRatios,
  computeMouthAspectRatio,
  euclideanDistance,
  getFaceModelsBaseUrl,
  isFaceMatch,
  isValidFaceDescriptor,
} from "./face-recognition";

function sampleDescriptor(base = 0.1): number[] {
  return Array.from({ length: 128 }, (_, idx) => Number((base + (idx % 7) * 0.01).toFixed(6)));
}

function makeLandmarks({
  earFactor = 0.3,
  yawOffset = 0,
  mouthOpen = 0.15,
}: {
  earFactor?: number;
  yawOffset?: number;
  mouthOpen?: number;
} = {}): Point2D[] {
  const pts: Point2D[] = Array.from({ length: 68 }, () => ({ x: 160, y: 120 }));
  // Chin (8)
  pts[8] = { x: 160, y: 205 };
  // Nose tip (30)
  pts[30] = { x: 160 + yawOffset, y: 135 };

  // Left eye (36..41) centered at (135, 100), horiz width = 20
  const eyeH = 20 * earFactor;
  pts[36] = { x: 125, y: 100 };
  pts[37] = { x: 132, y: 100 - eyeH / 2 };
  pts[38] = { x: 138, y: 100 - eyeH / 2 };
  pts[39] = { x: 145, y: 100 };
  pts[40] = { x: 138, y: 100 + eyeH / 2 };
  pts[41] = { x: 132, y: 100 + eyeH / 2 };

  // Right eye (42..47) centered at (185, 100), horiz width = 20
  pts[42] = { x: 175, y: 100 };
  pts[43] = { x: 182, y: 100 - eyeH / 2 };
  pts[44] = { x: 188, y: 100 - eyeH / 2 };
  pts[45] = { x: 195, y: 100 };
  pts[46] = { x: 188, y: 100 + eyeH / 2 };
  pts[47] = { x: 182, y: 100 + eyeH / 2 };

  // Mouth (48..59) centered at (160, 165), horiz width = 30
  const mouthV = 30 * mouthOpen;
  pts[48] = { x: 145, y: 165 };
  pts[50] = { x: 155, y: 165 - mouthV / 2 };
  pts[52] = { x: 165, y: 165 - mouthV / 2 };
  pts[54] = { x: 175, y: 165 };
  pts[56] = { x: 165, y: 165 + mouthV / 2 };
  pts[58] = { x: 155, y: 165 + mouthV / 2 };

  return pts;
}

function makePatch(seed: number, brightness = 128): PatchMetrics {
  const lumaPatch = Array.from({ length: 256 }, (_, idx) => brightness + ((idx + seed * 7) % 23) - 11);
  return {
    lumaPatch,
    meanBrightness: brightness,
    lumaStdDev: 18,
    edgeSharpness: 6.5,
  };
}

describe("face-recognition helpers", () => {
  it("builds model path cleanly for root and subpath builds", () => {
    expect(getFaceModelsBaseUrl("/")).toBe("/models");
    expect(getFaceModelsBaseUrl("/AZO-HR/")).toBe("/AZO-HR/models");
    expect(getFaceModelsBaseUrl("/AZO-HR")).toBe("/AZO-HR/models");
    expect(getFaceModelsBaseUrl("/", true, "https://api.example.com")).toBe("https://api.example.com/models");
  });

  it("validates 128-dimension descriptors and rejects invalid vectors", () => {
    expect(isValidFaceDescriptor(sampleDescriptor())).toBe(true);
    expect(isValidFaceDescriptor([])).toBe(false);
    expect(isValidFaceDescriptor(Array.from({ length: 128 }, () => 0))).toBe(false);
    expect(isValidFaceDescriptor(Array.from({ length: 128 }, () => Number.NaN))).toBe(false);
  });

  it("matches close descriptors and rejects different faces", () => {
    const enrolled = sampleDescriptor(0.1);
    const samePerson = enrolled.map((v) => v + 0.01);
    const stranger = sampleDescriptor(-0.25);

    expect(euclideanDistance(enrolled, enrolled)).toBe(0);
    expect(isFaceMatch(enrolled, samePerson)).toMatchObject({ matched: true });
    expect(isFaceMatch(enrolled, stranger).distance).toBeGreaterThan(FACE_MATCH_THRESHOLD);
    expect(isFaceMatch(enrolled, stranger).matched).toBe(false);
  });

  it("maps browser camera errors to clear Arabic messages", () => {
    const denied = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    expect(cameraErrorToArabic(denied)).toContain("صلاحية الكاميرا");
    const missing = Object.assign(new Error("Requested device not found"), { name: "NotFoundError" });
    expect(cameraErrorToArabic(missing)).toContain("كاميرا");
  });

  it("computes EAR, MAR, and 3D head pose ratios accurately", () => {
    const openPts = makeLandmarks({ earFactor: 0.32, yawOffset: 0, mouthOpen: 0.12 });
    const blinkPts = makeLandmarks({ earFactor: 0.14, yawOffset: 5, mouthOpen: 0.34 });

    expect(computeEyeAspectRatio(openPts)).toBeCloseTo(0.32, 2);
    expect(computeEyeAspectRatio(blinkPts)).toBeCloseTo(0.14, 2);
    expect(computeMouthAspectRatio(blinkPts)).toBeGreaterThan(computeMouthAspectRatio(openPts));
    expect(computeHeadPoseRatios(openPts).yawRatio).toBeCloseTo(0, 2);
    expect(Math.abs(computeHeadPoseRatios(blinkPts).yawRatio)).toBeGreaterThan(0.15);
  });

  it("rejects static frozen photos and passes automatically on natural live eye blink", () => {
    const session = new LivenessSession();
    const desc = sampleDescriptor(0.1);
    const box = { x: 80, y: 40, width: 160, height: 180 };

    // Static frozen photo (identical pixels + identical landmarks across 5 frames)
    const staticPatch = makePatch(1);
    const staticPts = makeLandmarks({ earFactor: 0.3 });
    for (let i = 0; i < 5; i += 1) {
      const res = session.observe({
        score: 0.92,
        box,
        videoWidth: 320,
        videoHeight: 240,
        positions: staticPts,
        descriptor: desc,
        patch: staticPatch,
      });
      expect(res.readyToFinalize).toBe(false);
    }
    expect(session.isLikelyStaticSpoof()).toBe(true);

    // Real live human: open -> natural blink -> open again with live frames
    session.reset();
    const f1 = session.observe({
      score: 0.91,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ earFactor: 0.31 }),
      descriptor: desc,
      patch: makePatch(1),
    });
    expect(f1.readyToFinalize).toBe(false);

    const f2 = session.observe({
      score: 0.9,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ earFactor: 0.15 }),
      descriptor: desc,
      patch: makePatch(2),
    });
    expect(f2.readyToFinalize).toBe(false);

    const f3 = session.observe({
      score: 0.93,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ earFactor: 0.31 }),
      descriptor: desc,
      patch: makePatch(3),
    });
    expect(f3.livenessPassed).toBe(true);
    expect(f3.readyToFinalize).toBe(true);
    expect(f3.descriptor).toEqual(desc);
  });

  it("passes on 3D head parallax and resets cleanly if face swaps mid-scan", () => {
    const session = new LivenessSession();
    const descA = sampleDescriptor(0.1);
    const descB = sampleDescriptor(-0.3);
    const box = { x: 80, y: 40, width: 160, height: 180 };

    session.observe({
      score: 0.9,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ yawOffset: 0 }),
      descriptor: descA,
      patch: makePatch(1),
    });

    // Swapping to another person's face mid-scan triggers reset + anti-spoof warning
    const swap = session.observe({
      score: 0.9,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ yawOffset: 4 }),
      descriptor: descB,
      patch: makePatch(2),
    });
    expect(swap.suspectStaticSpoof).toBe(true);
    expect(swap.readyToFinalize).toBe(false);

    // Same real person turns head slightly then faces camera straight
    session.reset();
    session.observe({
      score: 0.91,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ yawOffset: 0 }),
      descriptor: descA,
      patch: makePatch(1),
    });
    session.observe({
      score: 0.89,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ yawOffset: 4.5 }),
      descriptor: descA,
      patch: makePatch(2),
    });
    const finalRes = session.observe({
      score: 0.92,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ yawOffset: 0.5 }),
      descriptor: descA,
      patch: makePatch(3),
    });
    expect(finalRes.livenessPassed).toBe(true);
    expect(finalRes.readyToFinalize).toBe(true);
  });

  it("supports fast descriptor-less intermediate frames then requests descriptor once liveness passes", () => {
    const session = new LivenessSession();
    const desc = sampleDescriptor(0.18);
    const box = { x: 80, y: 40, width: 160, height: 180 };

    // Anchor on frame 1 (already loaded)
    const f1 = session.observe({
      score: 0.91,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ earFactor: 0.31 }),
      descriptor: desc,
      patch: makePatch(1),
    });
    expect(f1.readyToFinalize).toBe(false);
    expect(session.hasAnchorDescriptor()).toBe(true);

    // Fast landmark-only blink frame (no heavy ResNet descriptor)
    const f2 = session.observe({
      score: 0.9,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ earFactor: 0.14 }),
      descriptor: null,
      patch: makePatch(2),
    });
    expect(f2.readyToFinalize).toBe(false);

    // Frame 3: eyes open + frontal -> liveness passed, requests final descriptor once
    const f3 = session.observe({
      score: 0.93,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ earFactor: 0.31 }),
      descriptor: null,
      patch: makePatch(3),
    });
    expect(f3.livenessPassed).toBe(true);
    expect(f3.needsDescriptor).toBe(true);
    expect(f3.readyToFinalize).toBe(false);

    // Final descriptor computed once -> matches anchor -> finalizes immediately
    const f4 = session.observe({
      score: 0.93,
      box,
      videoWidth: 320,
      videoHeight: 240,
      positions: makeLandmarks({ earFactor: 0.31 }),
      descriptor: [desc[0] + 0.005, ...desc.slice(1)],
      patch: makePatch(4),
    });
    expect(f4.readyToFinalize).toBe(true);
    expect(f4.descriptor).toBeTruthy();
  });
});
