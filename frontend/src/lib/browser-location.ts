export const MAX_BROWSER_LOCATION_AGE_MS = 30_000;
export const MAX_BROWSER_FUTURE_SKEW_MS = 5_000;

export function isFreshBrowserLocationFix(timestampMs: number, nowMs = Date.now()): boolean {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return false;
  const ageMs = nowMs - timestampMs;
  return ageMs >= -MAX_BROWSER_FUTURE_SKEW_MS && ageMs <= MAX_BROWSER_LOCATION_AGE_MS;
}

export function browserLocationErrorMessage(code: number): string {
  switch (code) {
    case 1:
      return "رفض المتصفح إذن الموقع. افتح إعدادات الموقع لهذا الموقع واسمح بالوصول، ثم أعد المحاولة.";
    case 2:
      return "تعذر تحديد الموقع. فعّل خدمات الموقع في الجهاز وتأكد من توفر إشارة.";
    case 3:
      return "انتهت مهلة تحديد الموقع. تأكد من تشغيل خدمات الموقع ثم أعد المحاولة.";
    default:
      return "تعذر تحديد موقعك. تحقق من إذن الموقع وإعدادات الجهاز ثم أعد المحاولة.";
  }
}
