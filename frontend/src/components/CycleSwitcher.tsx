import { fmtDate, formatNumber } from "@/lib/format";
import { resolveActiveCycleSelection, type CycleMode } from "@/lib/employee-cycles";
import type { EmployeeCycleSummary } from "@/lib/types";
import { Button } from "@/components/ui/button";

export function PreviousCycleSelect({
  previousCycles,
  selectedPreviousCycle,
  onPreviousCycleChange,
  testidPrefix,
}: {
  previousCycles: EmployeeCycleSummary[];
  selectedPreviousCycle: EmployeeCycleSummary | null;
  onPreviousCycleChange: (cycleStart: string) => void;
  testidPrefix: string;
}) {
  if (previousCycles.length === 0 || !selectedPreviousCycle) return null;
  return (
    <select
      aria-label="اختيار إحدى دورات الموظف السابقة"
      value={selectedPreviousCycle.cycle_start}
      onChange={(e) => onPreviousCycleChange(e.target.value)}
      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 shadow-2xs"
      data-testid={`${testidPrefix}-previous-select`}
    >
      {previousCycles.map((cycle, index) => (
        <option key={cycle.cycle_start} value={cycle.cycle_start}>
          {index === 0
            ? "الدورة السابقة (الأحدث)"
            : `دورة سابقة (${formatNumber(index + 1)})`}{" "}
          — {fmtDate(cycle.cycle_start)} ← {fmtDate(cycle.cycle_end)}
        </option>
      ))}
    </select>
  );
}

export function CycleSwitcher({
  cycles,
  mode,
  selectedPreviousStart,
  onModeChange,
  onPreviousCycleChange,
  isLoading = false,
  hasError = false,
  label = "اختيار دورة الموظف",
  testidPrefix,
  allowPreviousClickWhenEmpty = false,
  onNoPreviousClick,
  showPreviousSelect = true,
}: {
  cycles: EmployeeCycleSummary[] | undefined;
  mode: CycleMode;
  selectedPreviousStart: string;
  onModeChange: (mode: CycleMode) => void;
  onPreviousCycleChange: (cycleStart: string) => void;
  isLoading?: boolean;
  hasError?: boolean;
  label?: string;
  testidPrefix: string;
  allowPreviousClickWhenEmpty?: boolean;
  onNoPreviousClick?: () => void;
  showPreviousSelect?: boolean;
}) {
  const { activeMode, previousCycles, hasPreviousCycles, selectedPreviousCycle } =
    resolveActiveCycleSelection(cycles, mode, selectedPreviousStart);

  return (
    <div className="space-y-2" data-testid={`${testidPrefix}-cycle-switcher`}>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        <Button
          type="button"
          size="sm"
          variant={activeMode === "current" ? "default" : "outline"}
          aria-pressed={activeMode === "current"}
          onClick={() => onModeChange("current")}
          data-testid={`${testidPrefix}-current-cycle`}
        >
          الدورة الحالية
        </Button>
        <Button
          type="button"
          size="sm"
          variant={activeMode === "previous" ? "default" : "outline"}
          aria-pressed={activeMode === "previous"}
          disabled={
            isLoading ||
            (!allowPreviousClickWhenEmpty && (hasError || !hasPreviousCycles))
          }
          onClick={() => {
            if (hasError || !hasPreviousCycles) {
              onNoPreviousClick?.();
              return;
            }
            if (!selectedPreviousStart && previousCycles[0]) {
              onPreviousCycleChange(previousCycles[0].cycle_start);
            }
            onModeChange("previous");
          }}
          data-testid={`${testidPrefix}-previous-cycle`}
        >
          دورات الموظف السابقة
          {hasPreviousCycles ? ` (${formatNumber(previousCycles.length)})` : ""}
        </Button>
      </div>

      {showPreviousSelect && activeMode === "previous" && (
        <PreviousCycleSelect
          previousCycles={previousCycles}
          selectedPreviousCycle={selectedPreviousCycle}
          onPreviousCycleChange={onPreviousCycleChange}
          testidPrefix={testidPrefix}
        />
      )}
    </div>
  );
}
