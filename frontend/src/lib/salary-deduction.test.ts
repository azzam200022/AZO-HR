import { describe, expect, it } from "vitest";
import { resolvePortalRequestSection, validateSalaryDeductionInput } from "./salary-deduction";

describe("validateSalaryDeductionInput", () => {
  it("accepts positive amounts up to available net and computes remaining balance", () => {
    const res = validateSalaryDeductionInput("250000", 750000, true);
    expect(res.valid).toBe(true);
    expect(res.numericAmount).toBe(250000);
    expect(res.remainingAfter).toBe(500000);
    expect(res.error).toBeNull();
  });

  it("rejects amounts exceeding available net salary", () => {
    const res = validateSalaryDeductionInput("800000", 750000, true);
    expect(res.valid).toBe(false);
    expect(res.error).toContain("يتجاوز صافي الراتب المتاح");
  });

  it("rejects non-positive numbers or blocked cycles", () => {
    expect(validateSalaryDeductionInput("0", 500000, true).valid).toBe(false);
    expect(validateSalaryDeductionInput("-100", 500000, true).valid).toBe(false);
    const blocked = validateSalaryDeductionInput("100000", 0, false, "تم صرف الدورة");
    expect(blocked.valid).toBe(false);
    expect(blocked.error).toBe("تم صرف الدورة");
  });
});

describe("resolvePortalRequestSection", () => {
  it("returns null when no tab is specified so the two-card chooser is shown", () => {
    expect(resolvePortalRequestSection(null)).toBeNull();
    expect(resolvePortalRequestSection("")).toBeNull();
    expect(resolvePortalRequestSection("other")).toBeNull();
  });

  it("resolves leaves and deductions sections explicitly", () => {
    expect(resolvePortalRequestSection("leaves")).toBe("leaves");
    expect(resolvePortalRequestSection("deductions")).toBe("deductions");
  });
});
