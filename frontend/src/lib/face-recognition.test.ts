import { describe, expect, it } from "vitest";
import {
  FACE_MATCH_THRESHOLD,
  cameraErrorToArabic,
  euclideanDistance,
  getFaceModelsBaseUrl,
  isFaceMatch,
  isValidFaceDescriptor,
} from "./face-recognition";

function sampleDescriptor(base = 0.1): number[] {
  return Array.from({ length: 128 }, (_, idx) => Number((base + (idx % 7) * 0.01).toFixed(6)));
}

describe("face-recognition helpers", () => {
  it("builds model path cleanly for root and subpath builds", () => {
    expect(getFaceModelsBaseUrl("/")).toBe("/models");
    expect(getFaceModelsBaseUrl("/AZO-HR/")).toBe("/AZO-HR/models");
    expect(getFaceModelsBaseUrl("/AZO-HR")).toBe("/AZO-HR/models");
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
});
