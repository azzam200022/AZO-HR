import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import type { EmployeeCycleSummary, EmployeeReport, TrackingConsent } from "@/lib/types";
import { Checkbox } from "@/components/ui/checkbox";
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
