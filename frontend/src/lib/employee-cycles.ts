import type { EmployeeCycleSummary } from "@/lib/types";

export const PREVIOUS_CYCLES_LIMIT = 6;

export type CycleMode = "current" | "previous";

export interface SplitEmployeeCycles {
  currentCycle: EmployeeCycleSummary | null;
  previousCycles: EmployeeCycleSummary[];
  hasPreviousCycles: boolean;
}

export function splitEmployeeCycles(
  cycles: EmployeeCycleSummary[] | undefined,
  previousLimit = PREVIOUS_CYCLES_LIMIT,
): SplitEmployeeCycles {
  const list = cycles ?? [];
  const currentCycle = list.find((cycle) => cycle.is_current) ?? list[0] ?? null;
  const previousCycles = list
    .filter((cycle) => !cycle.is_current && cycle.cycle_start !== currentCycle?.cycle_start)
    .slice(0, Math.max(0, previousLimit));
  return {
    currentCycle,
    previousCycles,
    hasPreviousCycles: previousCycles.length > 0,
  };
}

export function resolveActiveCycleSelection(
  cycles: EmployeeCycleSummary[] | undefined,
  mode: CycleMode,
  selectedPreviousStart: string,
): {
  activeMode: CycleMode;
  currentCycle: EmployeeCycleSummary | null;
  previousCycles: EmployeeCycleSummary[];
  hasPreviousCycles: boolean;
  selectedPreviousCycle: EmployeeCycleSummary | null;
  activeCycle: EmployeeCycleSummary | null;
} {
  const { currentCycle, previousCycles, hasPreviousCycles } = splitEmployeeCycles(cycles);
  const activeMode: CycleMode = mode === "previous" && hasPreviousCycles ? "previous" : "current";
  const selectedPreviousCycle =
    previousCycles.find((cycle) => cycle.cycle_start === selectedPreviousStart) ??
    previousCycles[0] ??
    null;
  const activeCycle = activeMode === "previous" ? selectedPreviousCycle : currentCycle;
  return {
    activeMode,
    currentCycle,
    previousCycles,
    hasPreviousCycles,
    selectedPreviousCycle,
    activeCycle,
  };
}
