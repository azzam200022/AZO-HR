import { describe, expect, it } from "vitest";
import {
  browserLocationErrorMessage,
  isFreshBrowserLocationFix,
} from "./browser-location";

describe("browser geolocation freshness", () => {
  it("accepts recent fixes and rejects stale or implausibly future fixes", () => {
    const now = 1_800_000_000_000;

    expect(isFreshBrowserLocationFix(now - 30_000, now)).toBe(true);
    expect(isFreshBrowserLocationFix(now - 30_001, now)).toBe(false);
    expect(isFreshBrowserLocationFix(now + 5_000, now)).toBe(true);
    expect(isFreshBrowserLocationFix(now + 5_001, now)).toBe(false);
    expect(isFreshBrowserLocationFix(Number.NaN, now)).toBe(false);
  });
});

describe("browser geolocation errors", () => {
  it("guides employees to browser settings when permission is denied", () => {
    expect(browserLocationErrorMessage(1)).toContain("إعدادات الموقع");
  });

  it("explains when the device cannot provide a location fix", () => {
    expect(browserLocationErrorMessage(2)).toContain("خدمات الموقع");
  });

  it("suggests retrying after a location timeout", () => {
    expect(browserLocationErrorMessage(3)).toContain("انتهت مهلة");
  });
});
