import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { apiGet, apiPost } from "@/lib/api";
import {
  requestBackgroundLocationPermissions,
  stopBackgroundLocationTracking,
  supportsBackgroundLocation,
} from "@/lib/background-location";
import { errorText } from "@/lib/format";
import {
  getIconClickSoundEnabled,
  saveIconClickSoundEnabled,
} from "@/lib/icon-click-sound";
import { resolveActiveCycleSelection, type CycleMode } from "@/lib/employee-cycles";
import type {
  EmployeeCycleSummary,
  EmployeeReport,
  SelfPasswordResult,
  TrackingConsent,
} from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FadeIn, PageHeader } from "@/components/shared";
import EmployeeReportPanel from "@/components/EmployeeReportPanel";
import DeleteAccountCard from "@/components/DeleteAccountCard";
import { LocationDisclosureDialog } from "@/components/LocationDisclosureDialog";
import { CycleSwitcher } from "@/components/CycleSwitcher";

/** The employee's own profile and cycle-by-cycle reports. */
export default function MyProfile() {
  const queryClient = useQueryClient();
  const [selectedAdjustmentsMode, setSelectedAdjustmentsMode] = useState<CycleMode>("current");
  const [selectedAdjustmentsPrevStart, setSelectedAdjustmentsPrevStart] = useState("");
  const [selectedAttendanceMode, setSelectedAttendanceMode] = useState<CycleMode>("current");
  const [selectedAttendancePrevStart, setSelectedAttendancePrevStart] = useState("");
  const [appSoundMuted, setAppSoundMuted] = useState(() => !getIconClickSoundEnabled());
  const [disclosureOpen, setDisclosureOpen] = useState(false);

  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);

  const cyclesQuery = useQuery({
    queryKey: ["me", "cycles"],
    queryFn: () => apiGet<EmployeeCycleSummary[]>("/me/cycles?limit=7"),
  });
  const adjSelection = resolveActiveCycleSelection(
    cyclesQuery.data,
    selectedAdjustmentsMode,
    selectedAdjustmentsPrevStart,
  );
  const attSelection = resolveActiveCycleSelection(
    cyclesQuery.data,
    selectedAttendanceMode,
    selectedAttendancePrevStart,
  );
  const currentReportQuery = useQuery({
    queryKey: ["me", "report", "cycle", "current"],
    queryFn: () => apiGet<EmployeeReport>("/me/report?cycle=current"),
  });
  const previousReportQuery = useQuery({
    queryKey: ["me", "report", "cycle_start", attSelection.selectedPreviousCycle?.cycle_start ?? ""],
    enabled: attSelection.activeMode === "previous" && Boolean(attSelection.selectedPreviousCycle?.cycle_start),
    queryFn: () =>
      apiGet<EmployeeReport>(
        `/me/report?cycle_start=${encodeURIComponent(attSelection.selectedPreviousCycle!.cycle_start)}`,
      ),
  });
  const adjustmentsPath =
    adjSelection.activeMode === "previous" && adjSelection.selectedPreviousCycle
      ? `/me/adjustments?cycle_start=${encodeURIComponent(adjSelection.selectedPreviousCycle.cycle_start)}`
      : "/me/adjustments?cycle=current";
  const trackingConsentQuery = useQuery({
    queryKey: ["me", "tracking-consent"],
    queryFn: () => apiGet<TrackingConsent>("/me/tracking-consent"),
  });
  const trackingConsentMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      if (enabled && supportsBackgroundLocation()) {
        await requestBackgroundLocationPermissions();
      }
      const saved = await apiPost<TrackingConsent>("/me/tracking-consent", { enabled });
      if (!enabled) await stopBackgroundLocationTracking(false);
      return saved;
    },
    onSuccess: (consent) => {
      queryClient.setQueryData(["me", "tracking-consent"], consent);
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const employee = currentReportQuery.data?.employee;
  const employeeEmail = (employee?.email ?? "").trim();
  const hasPassword = Boolean(employee?.has_password);

  const resetPasswordForm = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setShowCurrentPassword(false);
    setShowNewPassword(false);
  };

  const passwordMutation = useMutation({
    mutationFn: () =>
      apiPost<SelfPasswordResult>("/me/password", {
        current_password: currentPassword,
        new_password: newPassword,
      }),
    onSuccess: (result) => {
      queryClient.setQueryData<EmployeeReport | undefined>(
        ["me", "report", "cycle", "current"],
        (existing) =>
          existing
            ? {
                ...existing,
                employee: { ...existing.employee, has_password: result.has_password },
              }
            : existing,
      );
      void queryClient.invalidateQueries({ queryKey: ["me", "profile"] });
      void queryClient.invalidateQueries({ queryKey: ["me", "report"] });
      setPasswordOpen(false);
      resetPasswordForm();
      toast.success("تم تحديث الرمز الخاص بالبريد الإلكتروني بنجاح");
    },
    onError: (error) => toast.error(errorText(error)),
  });

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasPassword && !currentPassword.trim()) {
      toast.error("أدخل الرمز الحالي أو رمز الدخول");
      return;
    }
    if (newPassword.trim().length < 6) {
      toast.error("الرمز الجديد يجب ألا يقل عن 6 أحرف");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("تأكيد الرمز الجديد غير متطابق");
      return;
    }
    passwordMutation.mutate();
  };

  return (
    <FadeIn>
      <PageHeader
        title="ملفي الشخصي"
        testid="my-profile-title"
      />
      <div className="mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <EmployeeReportPanel
          report={currentReportQuery.data}
          attendanceReport={
            attSelection.activeMode === "previous"
              ? previousReportQuery.data?.attendance
              : undefined
          }
          isLoading={
            currentReportQuery.isLoading ||
            (attSelection.activeMode === "previous" && previousReportQuery.isLoading)
          }
          adjustmentsPath={adjustmentsPath}
          showIdentity={true}
          showAttendanceLog={false}
          showMonthPicker={false}
          showLeaveBalance={false}
          reportLabel={
            attSelection.activeMode === "current"
              ? "تقرير حضور الدورة الحالية"
              : "تقرير حضور دورات الموظف السابقة"
          }
          adjustmentsCycleSelector={
            <div className="mb-2">
              <CycleSwitcher
                cycles={cyclesQuery.data}
                mode={selectedAdjustmentsMode}
                selectedPreviousStart={selectedAdjustmentsPrevStart}
                onModeChange={setSelectedAdjustmentsMode}
                onPreviousCycleChange={setSelectedAdjustmentsPrevStart}
                isLoading={cyclesQuery.isLoading}
                hasError={cyclesQuery.isError}
                label="دورة الحوافز والخصومات"
                testidPrefix="my-profile-adjustments"
              />
            </div>
          }
          attendanceCycleSelector={
            <div className="mb-2">
              <CycleSwitcher
                cycles={cyclesQuery.data}
                mode={selectedAttendanceMode}
                selectedPreviousStart={selectedAttendancePrevStart}
                onModeChange={setSelectedAttendanceMode}
                onPreviousCycleChange={setSelectedAttendancePrevStart}
                isLoading={cyclesQuery.isLoading}
                hasError={cyclesQuery.isError}
                label="دورة الحضور"
                testidPrefix="my-profile-attendance"
              />
            </div>
          }
        />
      </div>

      <div
        className="mt-4 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-xs"
        data-testid="email-password-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-600">
              <KeyRound className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-800">الرمز الخاص بالبريد الإلكتروني</p>
              {currentReportQuery.isLoading ? (
                <p className="mt-0.5 text-xs text-slate-400">جاري التحميل...</p>
              ) : employeeEmail ? (
                <>
                  <p className="mt-0.5 truncate text-xs text-slate-600" dir="ltr">
                    {employeeEmail}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {hasPassword
                      ? "مفعّل للدخول بالبريد الإلكتروني — يمكنك تغييره في أي وقت."
                      : "غير معيّن بعد — يمكنك تعيين رمز للدخول عبر البريد الإلكتروني."}
                  </p>
                </>
              ) : (
                <p className="mt-0.5 text-xs text-amber-700">
                  لا يوجد بريد إلكتروني مسجّل لحسابك — تواصل مع المدير لإضافته أولاً.
                </p>
              )}
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={currentReportQuery.isLoading || !employeeEmail}
            onClick={() => {
              resetPasswordForm();
              setPasswordOpen(true);
            }}
            data-testid="email-password-open-btn"
          >
            <KeyRound className="h-4 w-4" />
            {hasPassword ? "تغيير الرمز" : "تعيين رمز"}
          </Button>
        </div>
      </div>

      <div
        className="mt-4 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xs"
        data-testid="tracking-consent-card"
      >
        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor="tracking-consent-checkbox"
            className="cursor-pointer text-sm font-semibold text-slate-800"
          >
            تتبع الموقع أثناء الدوام
          </label>
          <Checkbox
            id="tracking-consent-checkbox"
            checked={trackingConsentQuery.data?.enabled ?? false}
            onCheckedChange={(checked) =>
              checked === true ? setDisclosureOpen(true) : trackingConsentMutation.mutate(false)
            }
            disabled={trackingConsentQuery.isLoading || trackingConsentMutation.isPending}
            data-testid="tracking-consent-checkbox"
            aria-label="تتبع الموقع أثناء الدوام"
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <label
            htmlFor="app-sound-mute-checkbox"
            className="cursor-pointer text-sm font-semibold text-slate-800"
          >
            كتم صوت التطبيق
          </label>
          <Checkbox
            id="app-sound-mute-checkbox"
            checked={appSoundMuted}
            onCheckedChange={(checked) => {
              const muted = checked === true;
              saveIconClickSoundEnabled(!muted);
              setAppSoundMuted(muted);
            }}
            data-testid="app-sound-mute-checkbox"
            aria-label="كتم صوت التطبيق"
          />
        </div>
      </div>
      <DeleteAccountCard />

      <Dialog
        open={passwordOpen}
        onOpenChange={(open) => {
          setPasswordOpen(open);
          if (!open) resetPasswordForm();
        }}
      >
        <DialogContent className="max-w-md" dir="rtl" data-testid="email-password-dialog">
          <DialogHeader>
            <DialogTitle>
              {hasPassword ? "تغيير الرمز الخاص بالبريد" : "تعيين الرمز الخاص بالبريد"}
            </DialogTitle>
            <DialogDescription>
              يُستخدم هذا الرمز لتسجيل الدخول بالبريد الإلكتروني (
              <span dir="ltr">{employeeEmail}</span>). يجب ألا يقل عن 6 أحرف.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handlePasswordSubmit}>
            {hasPassword && (
              <div className="space-y-1.5">
                <Label htmlFor="email-current-password">الرمز الحالي أو رمز الدخول</Label>
                <div className="relative">
                  <Input
                    id="email-current-password"
                    type={showCurrentPassword ? "text" : "password"}
                    autoComplete="current-password"
                    dir="ltr"
                    className="pe-10"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    data-testid="email-current-password-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword((v) => !v)}
                    className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label={showCurrentPassword ? "إخفاء" : "إظهار"}
                  >
                    {showCurrentPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="email-new-password">الرمز الجديد</Label>
              <div className="relative">
                <Input
                  id="email-new-password"
                  type={showNewPassword ? "text" : "password"}
                  autoComplete="new-password"
                  dir="ltr"
                  minLength={6}
                  className="pe-10"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  data-testid="email-new-password-input"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((v) => !v)}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={showNewPassword ? "إخفاء" : "إظهار"}
                >
                  {showNewPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="email-confirm-password">تأكيد الرمز الجديد</Label>
              <Input
                id="email-confirm-password"
                type={showNewPassword ? "text" : "password"}
                autoComplete="new-password"
                dir="ltr"
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                data-testid="email-confirm-password-input"
              />
            </div>

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setPasswordOpen(false);
                  resetPasswordForm();
                }}
                data-testid="email-password-cancel-btn"
              >
                إلغاء
              </Button>
              <Button
                type="submit"
                disabled={passwordMutation.isPending}
                data-testid="email-password-save-btn"
              >
                حفظ الرمز
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <LocationDisclosureDialog
        open={disclosureOpen}
        onAccept={() => {
          setDisclosureOpen(false);
          trackingConsentMutation.mutate(true);
        }}
        onDecline={() => setDisclosureOpen(false)}
      />
    </FadeIn>
  );
}
