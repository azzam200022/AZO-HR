export interface DeductionValidation {
  valid: boolean;
  numericAmount: number;
  remainingAfter: number;
  error: string | null;
}

export function validateSalaryDeductionInput(
  rawAmount: string,
  availableNet: number,
  canRequest: boolean,
  blockedReason = "",
): DeductionValidation {
  if (!canRequest) {
    return {
      valid: false,
      numericAmount: 0,
      remainingAfter: Math.max(0, availableNet),
      error: blockedReason || "لا يمكن تقديم طلب استقطاع في هذه الدورة حالياً.",
    };
  }
  const trimmed = rawAmount.trim();
  if (!trimmed) {
    return {
      valid: false,
      numericAmount: 0,
      remainingAfter: Math.max(0, availableNet),
      error: "أدخل مبلغ الاستقطاع المطلوب.",
    };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      valid: false,
      numericAmount: 0,
      remainingAfter: Math.max(0, availableNet),
      error: "يجب أن يكون المبلغ أكبر من صفر.",
    };
  }
  const rounded = Math.round(amount * 100) / 100;
  if (rounded > availableNet + 1e-6) {
    return {
      valid: false,
      numericAmount: rounded,
      remainingAfter: 0,
      error: "المبلغ المطلوب يتجاوز صافي الراتب المتاح في دورتك الحالية.",
    };
  }
  return {
    valid: true,
    numericAmount: rounded,
    remainingAfter: Math.max(0, Math.round((availableNet - rounded) * 100) / 100),
    error: null,
  };
}

export type PortalRequestSection = "leaves" | "deductions";

export function resolvePortalRequestSection(tabParam: string | null): PortalRequestSection | null {
  if (tabParam === "leaves") return "leaves";
  if (tabParam === "deductions") return "deductions";
  return null;
}
