import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { CheckCircle2, Clock3, Fingerprint, LogOut, MapPin, ScanFace } from "lucide-react";
import { apiGet, apiPost } from "@/lib/api";
import { preloadFaceRecognition, startFrontCameraStream } from "@/lib/face-recognition";
import { findOpenOvernightRecord } from "@/lib/overnight-attendance";
import {
  getBackgroundLocationStatus,
  requestBackgroundLocationPermissions,
  startBackgroundLocationTracking,
  stopBackgroundLocationTracking,
  supportsBackgroundLocation,
} from "@/lib/background-location";
import {
  errorText,
  fmtDate,
  formatIQD,
  formatNumber,
  lateLabel,
  shiftLabel,
  todayStr,
} from "@/lib/format";
import {
  browserLocationErrorMessage,
  isFreshBrowserLocationFix,
} from "@/lib/browser-location";
import { onsiteDurationSeconds } from "@/lib/attendance-duration";
import { resolveActiveCycleSelection, type CycleMode } from "@/lib/employee-cycles";
import {
  ATTENDANCE_STATUS_LABELS,
  EMPLOYEE_PAYROLL_STATUS_LABELS,
  type Adjustment,
  type AttendanceRecord,
  type EmployeeCycleSummary,
  type EmployeeReport,
  type PayrollItem,
  type PresenceStatus,
  type TrackingConsent,
  type TodayResponse,
  type WorkLocation,
} from "@/lib/types";
import { Button } from "@/components/ui/button";
import { CardSection, EmptyState, FadeIn, LoadingBlock, StatusBadge } from "@/components/shared";
import { CycleSwitcher, PreviousCycleSelect } from "@/components/CycleSwitcher";
import FaceCameraDialog from "@/components/FaceCameraDialog";

/** Center tab: the punch screen. */
export default function MyAttendance() {
  const queryClient = useQueryClient();

  const locationQuery = useQuery({
    queryKey: ["me", "location"],
    queryFn: () => apiGet<WorkLocation | null>("/me/location"),
  });
  const trackingConsentQuery = useQuery({
    queryKey: ["me", "tracking-consent"],
    queryFn: () => apiGet<TrackingConsent>("/me/tracking-consent"),
  });
  const todayQuery = useQuery({
    queryKey: ["today"],
    queryFn: () => apiGet<TodayResponse>("/today"),
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const attendanceQuery = useQuery({
    queryKey: ["me", "attendance"],
    queryFn: () => apiGet<AttendanceRecord[]>("/me/attendance"),
    refetchInterval: 60_000,
  });
  const profileQuery = useQuery({
    queryKey: ["me", "report", "cycle", "current"],
    queryFn: () => apiGet<EmployeeReport>("/me/report?cycle=current"),
  });
  const cyclesQuery = useQuery({
    queryKey: ["me", "cycles"],
    queryFn: () => apiGet<EmployeeCycleSummary[]>("/me/cycles?limit=7"),
  });
  const [payslipCycleMode, setPayslipCycleMode] = useState<CycleMode>("current");
  const [selectedPreviousStart, setSelectedPreviousStart] = useState("");
  const payslipSelection = resolveActiveCycleSelection(
    cyclesQuery.data,
    payslipCycleMode,
    selectedPreviousStart,
  );
  const selectedPayslipCycleStart = payslipSelection.activeCycle?.cycle_start ?? "";
  const payrollQuery = useQuery({
    queryKey: [
      "me",
      "payroll",
      "cycle",
      payslipSelection.activeMode,
      selectedPayslipCycleStart,
    ],
    queryFn: () =>
      apiGet<PayrollItem[]>(
        payslipSelection.activeMode === "previous" && selectedPayslipCycleStart
          ? `/me/payroll?cycle_start=${encodeURIComponent(selectedPayslipCycleStart)}`
          : "/me/payroll?cycle=current",
      ),
    refetchInterval: 30_000,
  });
  const allPayrollQuery = useQuery({
    queryKey: ["me", "payroll", "all"],
    queryFn: () => apiGet<PayrollItem[]>("/me/payroll?all=true"),
    refetchInterval: 30_000,
  });

  const me = profileQuery.data?.employee;
  const shift = profileQuery.data?.attendance;
  const myLocation = locationQuery.data ?? null;
  const trackingConsent = trackingConsentQuery.data?.enabled === true;
  const today = todayQuery.data?.today ?? todayStr();
  const records = attendanceQuery.data ?? [];
  const todayDate = new Date(`${today}T00:00:00Z`);
  todayDate.setUTCDate(todayDate.getUTCDate() - 1);
  const previousDate = todayDate.toISOString().slice(0, 10);
  const clockMinutes = (value: string) => {
    const [hours, minutes] = value.split(":").map(Number);
    return hours * 60 + minutes;
  };
  const overnightShift = Boolean(
    shift && clockMinutes(shift.shift_end) <= clockMinutes(shift.shift_start),
  );
  const openOvernightRecord = overnightShift
    ? findOpenOvernightRecord(records, previousDate)
    : undefined;
  const todayRecord = records.find((record) => record.date === today) ?? openOvernightRecord;
  const payslip = (payrollQuery.data ?? [])[0];
  const payslipAdjustmentsQuery = useQuery({
    queryKey: ["me", "adjustments", payslip?.cycle_start ?? ""],
    enabled: Boolean(payslip?.cycle_start),
    queryFn: () =>
      apiGet<Adjustment[]>(
        `/me/adjustments?cycle_start=${encodeURIComponent(payslip!.cycle_start)}`,
      ),
    refetchInterval: 30_000,
  });
  const payslipAdjustments = payslipAdjustmentsQuery.data ?? [];
  const payslipTotalDeductions = payslip
    ? payslip.deductions + payslip.adjustment_deductions
    : 0;
  const pendingReceiptPayslips = (allPayrollQuery.data ?? []).filter(
    (item) => item.status === "pending_receipt",
  );
  const paidPayslips = (allPayrollQuery.data ?? []).filter((item) => item.status === "paid");

  const confirmReceiptMutation = useMutation({
    mutationFn: (itemId: string) =>
      apiPost<PayrollItem>(`/me/payroll/${itemId}/confirm-receipt`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["me", "payroll"] });
      void queryClient.invalidateQueries({ queryKey: ["me", "report"] });
      void queryClient.invalidateQueries({ queryKey: ["me", "attendance"] });
      toast.success("تم تأكيد استلام الراتب وإتمام الدفع بنجاح");
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const selectedReportCycle =
    payslipSelection.activeMode === "previous"
      ? payslipSelection.selectedPreviousCycle
      : (payslipSelection.currentCycle ?? profileQuery.data?.attendance);
  const selectedCycleReportLoading = cyclesQuery.isFetching;
  const selectedCycleReportError = cyclesQuery.isError;
  const noPreviousCycle =
    payslipCycleMode === "previous" &&
    cyclesQuery.isSuccess &&
    !payslipSelection.hasPreviousCycles;
  const payslipMatchesSelectedCycle = Boolean(
    payslip &&
      selectedReportCycle &&
      payslip.cycle_start === selectedReportCycle.cycle_start &&
      payslip.cycle_end === selectedReportCycle.cycle_end,
  );

  const [now, setNow] = useState(() => Date.now());
  const [faceVerifyOpen, setFaceVerifyOpen] = useState(false);
  const [faceVerifyStreamPromise, setFaceVerifyStreamPromise] = useState<Promise<MediaStream> | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Punch times are wall-clock strings in the server timezone — anchor the clock to server
  // time so it always agrees with the stored records.
  const serverNow = todayQuery.data;
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  useEffect(() => {
    if (todayQuery.data) setFetchedAt(Date.now());
  }, [todayQuery.data]);
  const toMinutes = (hhmm: string) => {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  };
  const serverNowMinutes = serverNow ? toMinutes(serverNow.now_hhmm) + (now - fetchedAt) / 60_000 : null;
  const serverNowEpoch = serverNow?.now_utc
    ? Date.parse(serverNow.now_utc) + (now - fetchedAt)
    : null;
  const clockLabel = (() => {
    if (serverNowMinutes === null) return "…";
    const totalSec = Math.floor(serverNowMinutes * 60);
    const hh = String(Math.floor(totalSec / 3600) % 24).padStart(2, "0");
    const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
    const ss = String(totalSec % 60).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  })();
  const live =
    todayRecord?.status === "present" && Boolean(todayRecord.check_in) && !todayRecord.check_out;
  const canCheckIn =
    !todayRecord || (todayRecord.is_synthetic && todayRecord.status !== "absent");

  useEffect(() => {
    if (!canCheckIn || !me?.has_face_descriptor) return;
    const timer = window.setTimeout(() => {
      preloadFaceRecognition();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [canCheckIn, me?.has_face_descriptor]);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["me"] });

  const liveNow = live;
  const presenceQuery = useQuery<PresenceStatus | null>({
    queryKey: ["me", "presence"],
    queryFn: async () => null,
    enabled: false,
  });
  const backgroundStatusQuery = useQuery({
    queryKey: ["me", "background-location-status"],
    queryFn: getBackgroundLocationStatus,
    enabled: supportsBackgroundLocation() && liveNow && Boolean(myLocation) && trackingConsent,
    refetchInterval: 10_000,
  });
  const resumeBackgroundMutation = useMutation({
    mutationFn: async () => {
      if (!me?.id) throw new Error("تعذر تحديد حساب الموظف.");
      return startBackgroundLocationTracking(me.id, true);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["me", "background-location-status"] });
      toast.success("تم استئناف تتبع الموقع بالخلفية.");
    },
    onError: (error) => toast.error(errorText(error)),
  });
  const presence = presenceQuery.data ?? null;
  const elapsedLabel = () => {
    if (!todayRecord?.check_in) return "0س 0د 00ث";

    const checkInEpoch = todayRecord.check_in_at
      ? Date.parse(todayRecord.check_in_at)
      : Number.NaN;
    const checkOutEpoch = todayRecord.check_out_at
      ? Date.parse(todayRecord.check_out_at)
      : Number.NaN;
    let startEpoch = checkInEpoch;
    let endEpoch = live
      ? (serverNowEpoch ?? now)
      : Number.isFinite(checkOutEpoch)
        ? checkOutEpoch
        : Number.NaN;
    let grossSeconds = 0;

    if (Number.isFinite(startEpoch) && Number.isFinite(endEpoch)) {
      grossSeconds = Math.max(0, Math.floor((endEpoch - startEpoch) / 1000));
    } else if (live && serverNowMinutes !== null) {
      let elapsedMinutes = serverNowMinutes - toMinutes(todayRecord.check_in);
      if (elapsedMinutes < 0) elapsedMinutes += 24 * 60;
      grossSeconds = Math.max(0, Math.floor(elapsedMinutes * 60));
      endEpoch = serverNowEpoch ?? now;
      startEpoch = endEpoch - grossSeconds * 1000;
    } else if (todayRecord.check_out) {
      let elapsedMinutes =
        toMinutes(todayRecord.check_out) - toMinutes(todayRecord.check_in);
      if (elapsedMinutes < 0) elapsedMinutes += 24 * 60;
      grossSeconds = Math.max(0, elapsedMinutes * 60);
      if (!Number.isFinite(endEpoch)) {
        endEpoch = Number.isFinite(startEpoch)
          ? startEpoch + grossSeconds * 1000
          : now;
      }
      startEpoch = Number.isFinite(startEpoch)
        ? startEpoch
        : endEpoch - grossSeconds * 1000;
    }

    if (!Number.isFinite(startEpoch) || !Number.isFinite(endEpoch)) {
      return "0س 0د 00ث";
    }
    const intervals = presence?.tracking
      ? presence.away_intervals
      : todayRecord.away_intervals;
    const outsideSinceAt = presence?.tracking
      ? presence.inside
        ? ""
        : presence.away_started_at
      : todayRecord.away_started_at ?? todayRecord.outside_since_at;
    const seconds = onsiteDurationSeconds(
      startEpoch,
      endEpoch,
      intervals ?? [],
      outsideSinceAt ?? "",
    );
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = String(seconds % 60).padStart(2, "0");
    return `${hours}س ${minutes}د ${remainingSeconds}ث`;
  };

  const checkInMutation = useMutation({
    // The server enforces both face-descriptor match and the geofence before punching in.
    mutationFn: async (faceDescriptor: number[]) => {
      if (!trackingConsent) {
        throw new Error("فعّل «تتبع الموقع أثناء الدوام» من ملفك الشخصي قبل تسجيل الحضور.");
      }
      await requestBackgroundLocationPermissions();
      let coords: {
        lat: number;
        lng: number;
        accuracy_m: number;
        location_timestamp_ms: number;
      } | null = null;
      if (myLocation) {
        if (!window.isSecureContext) {
          throw new Error("تحديد الموقع يتطلب فتح مواردي عبر اتصال آمن HTTPS.");
        }
        if (!navigator.geolocation) {
          throw new Error("المتصفح لا يدعم تحديد الموقع — لا يمكن تسجيل الحضور في موقع مقيّد");
        }
        coords = await new Promise<{
          lat: number;
          lng: number;
          accuracy_m: number;
          location_timestamp_ms: number;
        }>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (!isFreshBrowserLocationFix(pos.timestamp)) {
                reject(new Error("إشارة الموقع قديمة — أعد محاولة تسجيل الحضور."));
                return;
              }
              resolve({
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracy_m: pos.coords.accuracy,
                location_timestamp_ms: pos.timestamp,
              });
            },
            (error) => {
              const message = supportsBackgroundLocation()
                ? "تعذر تحديد موقعك في تطبيق الهاتف. تحقق من إذن الموقع وخدمات الموقع ثم أعد المحاولة."
                : browserLocationErrorMessage(error.code);
              reject(new Error(message));
            },
            { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
          );
        });
      }
      return apiPost<AttendanceRecord>("/me/check-in", {
        ...(coords ?? {}),
        face_descriptor: faceDescriptor,
        liveness_verified: true,
      });
    },
    onSuccess: () => {
      invalidate();
      if (supportsBackgroundLocation() && me?.id && myLocation && trackingConsent) {
        void startBackgroundLocationTracking(me.id, false)
          .then(() => queryClient.invalidateQueries({ queryKey: ["me", "background-location-status"] }))
          .catch((error) => {
            toast.error(error instanceof Error ? error.message : "تعذر بدء تتبع الموقع بالخلفية.");
          });
      }
      toast.success("تم تسجيل حضورك — يوماً سعيداً!");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const checkOutMutation = useMutation({
    // Enforce site presence on manual check-out to prevent overtime fraud outside the work site.
    mutationFn: async () => {
      let coords: {
        lat: number;
        lng: number;
        accuracy_m: number;
        location_timestamp_ms: number;
      } | null = null;
      if (myLocation) {
        if (!window.isSecureContext) {
          throw new Error("تحديد الموقع يتطلب فتح مواردي عبر اتصال آمن HTTPS.");
        }
        if (!navigator.geolocation) {
          throw new Error("المتصفح لا يدعم تحديد الموقع — لا يمكن تسجيل الانصراف خارج موقع العمل");
        }
        coords = await new Promise<{
          lat: number;
          lng: number;
          accuracy_m: number;
          location_timestamp_ms: number;
        }>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (!isFreshBrowserLocationFix(pos.timestamp)) {
                reject(new Error("إشارة الموقع قديمة — أعد محاولة تسجيل الانصراف."));
                return;
              }
              resolve({
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracy_m: pos.coords.accuracy,
                location_timestamp_ms: pos.timestamp,
              });
            },
            (error) => {
              const message = supportsBackgroundLocation()
                ? "تعذر تحديد موقعك في تطبيق الهاتف. تحقق من إذن الموقع وخدمات الموقع ثم أعد المحاولة."
                : browserLocationErrorMessage(error.code);
              reject(new Error(message));
            },
            { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
          );
        });
      }
      return apiPost<AttendanceRecord>("/me/check-out", coords ?? {});
    },
    onSuccess: () => {
      void stopBackgroundLocationTracking(false);
      invalidate();
      toast.success("تم تسجيل الانصراف — أحسنت العمل");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const busy = checkInMutation.isPending || checkOutMutation.isPending;

  return (
    <FadeIn>
      <section
        className="relative overflow-hidden rounded-3xl bg-gradient-to-l from-teal-900 to-slate-900 p-6 text-center text-white shadow-lg md:p-8"
        data-testid="self-service-hero"
      >
        <div className="absolute -end-10 -top-10 h-44 w-44 rounded-full bg-teal-500/20" />
        <div className="absolute -bottom-14 start-1/4 h-40 w-40 rounded-full bg-teal-400/10" />
        <div className="relative z-10">
          <p className="text-3xl font-extrabold tabular-nums tracking-tight" data-testid="server-clock">
            {clockLabel}
          </p>
          <p className="mt-2 text-sm text-slate-300">{me?.job_title ?? ""}</p>
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-teal-200" data-testid="my-work-location">
            <MapPin className="h-3.5 w-3.5" />
            {myLocation
              ? `${myLocation.name} — الحضور والانصراف مسموحان ضمن ${myLocation.radius_m} متراً`
              : "بدون تقييد جغرافي للحضور"}
          </p>
          {shift && (
            <p
              className="mt-1 inline-flex items-center gap-1.5 text-xs text-slate-300"
              data-testid="my-shift-label"
            >
              <Clock3 className="h-3.5 w-3.5" />
              وقت دوامي:{" "}
              <span className="font-bold tabular-nums" dir="ltr">
                {shiftLabel(shift.shift_start, shift.shift_end)}
              </span>
              <span className="text-slate-400">(سماح {shift.grace_minutes} د)</span>
            </p>
          )}

          {/* Big fingerprint punch control */}
          <div className="mt-7 flex flex-col items-center gap-4">
            {canCheckIn ? (
              <button
                type="button"
                onClick={() => {
                  if (!trackingConsent) {
                    toast.error("فعّل «تتبع الموقع أثناء الدوام» من ملفك الشخصي قبل تسجيل الحضور.");
                    return;
                  }
                  setFaceVerifyStreamPromise(startFrontCameraStream());
                  setFaceVerifyOpen(true);
                }}
                disabled={
                  busy ||
                  attendanceQuery.isLoading ||
                  trackingConsentQuery.isLoading ||
                  profileQuery.isLoading ||
                  !trackingConsent
                }
                className="group flex h-32 w-32 flex-col items-center justify-center gap-1 rounded-full bg-teal-500/90 text-white shadow-xl transition-all duration-200 hover:bg-teal-400 active:scale-95 disabled:opacity-60"
                data-testid="my-checkin-btn"
              >
                <Fingerprint className="h-14 w-14 transition-transform duration-200 group-hover:scale-110" strokeWidth={1.5} />
                <span className="text-xs font-bold">بصمة الحضور</span>
              </button>
            ) : live ? (
              <>
                <div className="text-center">
                  <p className="text-xs text-teal-100">
                    {presence?.tracking &&
                    (!presence.location_confident || presence.state_pending)
                      ? "جارٍ التحقق من ثبات إشارة الموقع"
                      : presence?.tracking && !presence.inside
                        ? presence.away_started_at
                          ? "المؤقت متوقف خارج موقع العمل"
                          : "المؤقت يعمل خلال مهلة السماح"
                        : "وقت العمل الفعلي"}
                  </p>
                  <p className="mt-1 text-2xl font-bold tabular-nums" data-testid="live-duration">
                    {elapsedLabel()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => checkOutMutation.mutate()}
                  disabled={busy}
                  className="group flex h-32 w-32 flex-col items-center justify-center gap-1 rounded-full border-2 border-white/30 bg-white/10 text-white shadow-xl transition-all duration-200 hover:bg-white/20 active:scale-95 disabled:opacity-60"
                  data-testid="my-checkout-btn"
                >
                  <LogOut className="h-12 w-12 transition-transform duration-200 group-hover:scale-110" strokeWidth={1.5} />
                  <span className="text-xs font-bold">بصمة الانصراف</span>
                </button>
              </>
            ) : todayRecord?.status !== "present" ? (
              <span
                className="inline-flex items-center gap-2 rounded-full bg-amber-500/20 px-5 py-3 text-sm font-semibold text-amber-200"
                data-testid="day-status-badge"
              >
                {todayRecord ? ATTENDANCE_STATUS_LABELS[todayRecord.status] : "—"}
              </span>
            ) : (
              <>
                {todayRecord?.check_out && (
                  <div className="text-center">
                    <p className="text-xs text-teal-100">إجمالي وقت العمل الفعلي</p>
                    <p className="mt-1 text-2xl font-bold tabular-nums" data-testid="live-duration">
                      {elapsedLabel()}
                    </p>
                  </div>
                )}
                <span
                  className="inline-flex items-center gap-2 rounded-full bg-emerald-500/20 px-5 py-3 text-sm font-semibold text-emerald-300"
                  data-testid="day-complete-badge"
                >
                  <CheckCircle2 className="h-5 w-5" />
                  تم إكمال يوم العمل
                </span>
              </>
            )}

            {canCheckIn && !trackingConsent && (
              <Link
                to="/me/profile"
                className="rounded-full bg-white/10 px-4 py-2 text-xs font-semibold text-teal-100 underline-offset-4 hover:underline"
                data-testid="tracking-consent-required"
              >
                فعّل تتبع الموقع أثناء الدوام من ملفك الشخصي قبل تسجيل الحضور
              </Link>
            )}
            {canCheckIn && trackingConsent && me && !me.has_face_descriptor && (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 px-4 py-2 text-xs font-semibold text-amber-100"
                data-testid="face-enrollment-required"
              >
                <ScanFace className="h-3.5 w-3.5" />
                لم تُسجّل بصمة الوجه لحسابك بعد — راجع الإدارة لتسجيلها قبل الحضور
              </span>
            )}

            {supportsBackgroundLocation() && liveNow && myLocation && trackingConsent && backgroundStatusQuery.data && (
              backgroundStatusQuery.data.active ? (
                <div
                  className="rounded-full bg-teal-500/20 px-4 py-1.5 text-xs font-semibold text-teal-100"
                  data-testid="background-tracking-active-badge"
                >
                  تتبع الموقع بالخلفية يعمل
                </div>
              ) : backgroundStatusQuery.data.manuallyStopped ? (
                <button
                  type="button"
                  onClick={() => resumeBackgroundMutation.mutate()}
                  disabled={resumeBackgroundMutation.isPending}
                  className="rounded-full bg-amber-500/25 px-4 py-1.5 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/35 disabled:opacity-60"
                  data-testid="resume-background-tracking-btn"
                >
                  تتبع الخلفية متوقف من الإشعار — اضغط للاستئناف
                </button>
              ) : null
            )}

            {/* Live geofence state while punched in */}
            {liveNow && myLocation && presence?.tracking && (
              <div
                className={
                  !presence.location_confident || presence.state_pending
                    ? "rounded-full bg-amber-500/20 px-4 py-1.5 text-xs font-semibold text-amber-100"
                    : presence.inside
                    ? "rounded-full bg-emerald-500/20 px-4 py-1.5 text-xs font-semibold text-emerald-200"
                    : "rounded-full bg-red-500/25 px-4 py-1.5 text-xs font-semibold text-red-200"
                }
                data-testid="presence-status"
              >
                {!presence.location_confident
                  ? "إشارة الموقع غير دقيقة — تم تجاهل النقطة"
                  : presence.state_pending
                    ? "جارٍ تأكيد تغيّر الموقع"
                    : presence.inside
                      ? "داخل موقع العمل"
                      : presence.away_started_at
                        ? `خارج موقع العمل — يُحتسب تأخيراً (${lateLabel(presence.away_minutes)})`
                        : "خارج موقع العمل — مهلة سماح 5 دقائق"}
              </div>
            )}

            {todayRecord && (todayRecord.late_minutes > 0 || todayRecord.away_minutes > 0) && (
              <div
                className="rounded-full bg-red-500/20 px-4 py-1.5 text-xs font-semibold text-red-200"
                data-testid="today-late-badge"
              >
                تأخير اليوم: {lateLabel(todayRecord.late_minutes + todayRecord.away_minutes)}
                {todayRecord.away_minutes > 0 && ` (منها ${lateLabel(todayRecord.away_minutes)} خارج الموقع)`}
              </div>
            )}

            {todayRecord && (
              <div
                className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-xs text-teal-100"
                data-testid="today-punch-summary"
              >
                <span>
                  الحضور: <span className="font-bold tabular-nums">{todayRecord.check_in || "—"}</span>
                </span>
                <span>
                  الانصراف: <span className="font-bold tabular-nums">{todayRecord.check_out || "—"}</span>
                </span>
                {todayRecord.distance_m !== null && (
                  <span data-testid="punch-distance">
                    على بُعد <span className="font-bold tabular-nums">{Math.round(todayRecord.distance_m)}</span> م
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      <CardSection
        title="مسير راتبي"
        testid="my-payslip-card"
        className="mt-6"
        action={
          <CycleSwitcher
            cycles={cyclesQuery.data}
            mode={payslipCycleMode}
            selectedPreviousStart={selectedPreviousStart}
            onModeChange={setPayslipCycleMode}
            onPreviousCycleChange={setSelectedPreviousStart}
            isLoading={cyclesQuery.isLoading}
            hasError={cyclesQuery.isError}
            label="اختيار دورة المسير"
            testidPrefix="payslip"
            showPreviousSelect={false}
          />
        }
      >
        {payslipSelection.activeMode === "previous" && (
          <div className="mb-3">
            <PreviousCycleSelect
              previousCycles={payslipSelection.previousCycles}
              selectedPreviousCycle={payslipSelection.selectedPreviousCycle}
              onPreviousCycleChange={setSelectedPreviousStart}
              testidPrefix="payslip"
            />
          </div>
        )}
        {pendingReceiptPayslips.length > 0 && (
          <div className="mb-4 space-y-2" data-testid="pending-receipt-payslips">
            {pendingReceiptPayslips.map((pending) => (
              <div
                key={pending.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3.5 py-3"
                data-testid={`pending-receipt-card-${pending.id}`}
              >
                <div className="space-y-0.5">
                  <p className="text-xs font-bold text-indigo-950">
                    دفعة راتب بانتظار تأكيد الاستلام
                  </p>
                  <p className="text-[11px] text-indigo-800">
                    الدورة:{" "}
                    <span dir="ltr" className="font-semibold tabular-nums">
                      {fmtDate(pending.cycle_start)} ← {fmtDate(pending.cycle_end)}
                    </span>{" "}
                    • الصافي:{" "}
                    <span className="font-bold tabular-nums">{formatIQD(pending.net)}</span>
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => confirmReceiptMutation.mutate(pending.id)}
                  disabled={confirmReceiptMutation.isPending}
                  data-testid={`confirm-receipt-btn-${pending.id}`}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  تم الاستلام
                </Button>
              </div>
            ))}
          </div>
        )}
        {selectedCycleReportLoading || payrollQuery.isLoading ? (
          <LoadingBlock className="h-24" />
        ) : selectedCycleReportError ? (
          <EmptyState
            title="تعذّر التحقق من الدورة المحددة"
            description="تحقق من الاتصال ثم أعد المحاولة."
          />
        ) : noPreviousCycle ? (
          <EmptyState
            title="هذا الموظف لا يملك دورات سابقة"
            description="لا توجد دورات سابقة لعرض مسير الراتب."
          />
        ) : payrollQuery.isError ? (
          <EmptyState
            title="تعذّر تحميل مسير الراتب"
            description="تحقق من الاتصال ثم أعد المحاولة."
          />
        ) : !payslip || !payslipMatchesSelectedCycle ? (
          <EmptyState
            title={`لا يوجد مسير للدورة ${payslipSelection.activeMode === "current" ? "الحالية" : "السابقة المختارة"}`}
            description={
              payslip
                ? "المسير المستلم لا يطابق نطاق الدورة المختارة."
                : "سيظهر المسير هنا بعد اعتماده من الإدارة."
            }
          />
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7" data-testid="payslip-breakdown">
            <p className="col-span-full rounded-xl bg-slate-50 px-3 py-2 text-center text-[11px] text-slate-500" data-testid="payslip-cycle-range">
              دورة المسير: <span dir="ltr" className="tabular-nums">{fmtDate(payslip.cycle_start)} ← {fmtDate(payslip.cycle_end)}</span>
            </p>
            <div className="rounded-xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">الأساسي</p>
              <p className="mt-1 text-xs font-bold tabular-nums text-slate-900">{formatIQD(payslip.base_salary)}</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">البدلات</p>
              <p className="mt-1 text-xs font-bold tabular-nums text-slate-900">{formatIQD(payslip.allowances)}</p>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 text-center" data-testid="payslip-deductions">
              <p className="text-[11px] text-slate-500">الاستقطاعات</p>
              <p className="mt-1 text-xs font-bold tabular-nums text-red-700">
                {formatIQD(payslipTotalDeductions)}
              </p>
              {payslip.adjustment_deductions > 0 && (
                <p className="mt-0.5 text-[10px] tabular-nums text-red-600/80">
                  منها {formatIQD(payslip.adjustment_deductions)} طلبات/خصومات
                </p>
              )}
            </div>
            <div className="rounded-xl bg-rose-50 p-3 text-center" data-testid="payslip-late-deduction">              <p className="text-[11px] text-rose-700">خصم التأخير</p>
              <p className="mt-1 text-xs font-bold tabular-nums text-rose-800">
                {formatIQD(payslip.late_deduction)}
              </p>
              <p className="mt-0.5 text-[10px] text-rose-600">
                {lateLabel(payslip.late_minutes + payslip.away_minutes)}
              </p>
            </div>
            <div className="rounded-xl bg-rose-50 p-3 text-center" data-testid="payslip-absence-deduction">
              <p className="text-[11px] text-rose-700">خصم الغياب</p>
              <p className="mt-1 text-xs font-bold tabular-nums text-rose-800">
                {formatIQD(payslip.absence_deduction)}
              </p>
              <p className="mt-0.5 text-[10px] text-rose-600">
                {formatNumber(payslip.absence_days)} يوم
              </p>
            </div>
            <div className="rounded-xl bg-teal-50 p-3 text-center">
              <p className="text-[11px] text-teal-700">الصافي</p>
              <p className="mt-1 text-sm font-bold tabular-nums text-teal-800">{formatIQD(payslip.net)}</p>
            </div>
            <div className="flex items-center justify-center">
              <StatusBadge
                tone={
                  payslip.status === "paid"
                    ? "green"
                    : payslip.status === "pending_receipt"
                      ? "indigo"
                      : "amber"
                }
                label={EMPLOYEE_PAYROLL_STATUS_LABELS[payslip.status]}
                testid="payslip-status-badge"
              />
            </div>
            {payslipAdjustments.length > 0 && (
              <div
                className="col-span-full rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                data-testid="payslip-adjustments-list"
              >
                <p className="mb-2 text-[11px] font-semibold text-slate-600">
                  تفاصيل الاستقطاعات والحوافز في الدورة
                </p>
                <div className="space-y-1.5">
                  {payslipAdjustments.map((adj) => (
                    <div
                      key={adj.id}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="min-w-0 truncate text-slate-700">{adj.reason}</span>
                      <span
                        className={
                          adj.kind === "deduction"
                            ? "shrink-0 font-bold tabular-nums text-red-700"
                            : "shrink-0 font-bold tabular-nums text-emerald-700"
                        }
                      >
                        {adj.kind === "deduction" ? "−" : "+"}
                        {formatIQD(adj.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {payslip.status === "pending_receipt" && (
              <div
                className="col-span-full flex flex-wrap items-center justify-between gap-2 rounded-xl bg-indigo-50 px-3 py-2.5 text-xs text-indigo-900"
                data-testid="payslip-awaiting-receipt-banner"
              >
                <span className="font-semibold">
                  تم اعتماد الدفع من الإدارة — اضغط «تم الاستلام» لإتمام الدفع.
                </span>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => confirmReceiptMutation.mutate(payslip.id)}
                  disabled={confirmReceiptMutation.isPending}
                  data-testid="payslip-confirm-receipt-btn"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  تم الاستلام
                </Button>
              </div>
            )}
            {payslip.status === "paid" && (
              <p
                className="col-span-full rounded-xl bg-emerald-50 px-3 py-2 text-center text-xs font-semibold text-emerald-800"
                data-testid="payslip-received-banner"
              >
                تم استلام راتب الدفعة لهذه الدورة
                {payslip.received_at ?? payslip.paid_at
                  ? ` (${fmtDate((payslip.received_at ?? payslip.paid_at) as string)})`
                  : ""}
              </p>
            )}
          </div>
        )}
        {paidPayslips.length > 0 && (
          <div className="mt-4 border-t border-slate-100 pt-3" data-testid="paid-payslips-history">
            <p className="mb-2 text-xs font-semibold text-slate-700">الدفعات المستلمة</p>
            <div className="space-y-2">
              {paidPayslips.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50/60 px-3 py-2 text-xs"
                  data-testid={`paid-payslip-item-${item.id}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span dir="ltr" className="font-semibold tabular-nums text-slate-800">
                      {fmtDate(item.cycle_start)} ← {fmtDate(item.cycle_end)}
                    </span>
                    <span className="font-bold tabular-nums text-teal-800">
                      {formatIQD(item.net)}
                    </span>
                  </div>
                  <StatusBadge
                    tone="green"
                    label={EMPLOYEE_PAYROLL_STATUS_LABELS.paid}
                    testid={`paid-payslip-badge-${item.id}`}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </CardSection>
          <FaceCameraDialog
        mode="verify"
        open={faceVerifyOpen}
        onOpenChange={(open) => {
          setFaceVerifyOpen(open);
          if (!open) setFaceVerifyStreamPromise(null);
        }}
        employeeName={me?.name}
        initialStreamPromise={faceVerifyStreamPromise}
        onVerified={(descriptor) => checkInMutation.mutate(descriptor)}
      />
    </FadeIn>
  );
}