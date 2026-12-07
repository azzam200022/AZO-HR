import { describe, expect, it } from "vitest";
import {
  consumedLeaveDays,
  leaveConsumptionState,
  leaveDayCount,
  leaveRequestDates,
} from "./leave-date-range";

describe("leaveRequestDates", () => {
  it("sends one selected date as both endpoints for a daily leave", () => {
    expect(
      leaveRequestDates("single", "2026-11-20", "2026-11-18", "2026-11-22"),
    ).toEqual({ start_date: "2026-11-20", end_date: "2026-11-20" });
  });

  it("preserves the selected range for a multi-day leave", () => {
    expect(
      leaveRequestDates("range", "2026-11-20", "2026-11-18", "2026-11-22"),
    ).toEqual({ start_date: "2026-11-18", end_date: "2026-11-22" });
  });
});

describe("leave consumption helpers", () => {
  it("calculates inclusive day counts", () => {
    expect(leaveDayCount("2026-12-01", "2026-12-01")).toBe(1);
    expect(leaveDayCount("2026-12-01", "2026-12-03")).toBe(3);
  });

  it("classifies consumed, active, and upcoming approved leaves against today", () => {
    expect(leaveConsumptionState("2026-12-01", "2026-12-05", "2026-12-05")).toBe("consumed");
    expect(leaveConsumptionState("2026-12-05", "2026-12-08", "2026-12-06")).toBe("active");
    expect(leaveConsumptionState("2026-12-10", "2026-12-12", "2026-12-06")).toBe("upcoming");
  });

  it("counts consumed days accurately up to today", () => {
    expect(consumedLeaveDays("2026-12-01", "2026-12-03", "2026-12-05")).toBe(3);
    expect(consumedLeaveDays("2026-12-04", "2026-12-08", "2026-12-06")).toBe(3);
    expect(consumedLeaveDays("2026-12-10", "2026-12-12", "2026-12-06")).toBe(0);
  });
});
