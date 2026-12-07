import { describe, expect, it } from "vitest";
import {
  PREVIOUS_CYCLES_LIMIT,
  resolveActiveCycleSelection,
  splitEmployeeCycles,
} from "@/lib/employee-cycles";
import type { EmployeeCycleSummary } from "@/lib/types";

const makeCycles = (count: number): EmployeeCycleSummary[] =>
  Array.from({ length: count }, (_, idx) => {
    const month = 12 - idx;
    const mm = String(month).padStart(2, "0");
    return {
      cycle_start: `2026-${mm}-01`,
      cycle_end: `2026-${mm}-28`,
      label: `2026-${mm}`,
      is_current: idx === 0,
    };
  });

describe("employee-cycles", () => {
  it("keeps current cycle and caps previous cycles at the last 6", () => {
    const { currentCycle, previousCycles, hasPreviousCycles } = splitEmployeeCycles(makeCycles(9));
    expect(PREVIOUS_CYCLES_LIMIT).toBe(6);
    expect(currentCycle?.cycle_start).toBe("2026-12-01");
    expect(hasPreviousCycles).toBe(true);
    expect(previousCycles).toHaveLength(6);
    expect(previousCycles.map((c) => c.cycle_start)).toEqual([
      "2026-11-01",
      "2026-10-01",
      "2026-09-01",
      "2026-08-01",
      "2026-07-01",
      "2026-06-01",
    ]);
  });

  it("handles employees with only the current cycle", () => {
    const selection = resolveActiveCycleSelection(makeCycles(1), "previous", "2026-10-01");
    expect(selection.activeMode).toBe("current");
    expect(selection.hasPreviousCycles).toBe(false);
    expect(selection.previousCycles).toHaveLength(0);
    expect(selection.activeCycle?.cycle_start).toBe("2026-12-01");
  });

  it("falls back to newest previous cycle when stored start belongs to another employee", () => {
    const selection = resolveActiveCycleSelection(makeCycles(7), "previous", "2025-01-15");
    expect(selection.activeMode).toBe("previous");
    expect(selection.selectedPreviousCycle?.cycle_start).toBe("2026-11-01");
    expect(selection.activeCycle?.cycle_start).toBe("2026-11-01");
  });

  it("selects any chosen cycle from the last 6 previous cycles", () => {
    const selection = resolveActiveCycleSelection(makeCycles(7), "previous", "2026-06-01");
    expect(selection.activeMode).toBe("previous");
    expect(selection.selectedPreviousCycle?.cycle_start).toBe("2026-06-01");
    expect(selection.activeCycle?.cycle_end).toBe("2026-06-28");
  });
});
