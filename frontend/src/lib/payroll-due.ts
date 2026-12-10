import type {
  Employee,
  EmployeePayrollCycle,
  EmployeePayrollDueSummary,
  PayrollDueStatus,
  PayrollItem,
} from "@/lib/types";

export const DUE_STATUS_PRIORITY: Record<PayrollDueStatus, number> = {
  overdue: 0,
  due_today: 1,
  due_tomorrow: 2,
  upcoming: 3,
  pending_receipt: 4,
  paid: 5,
};

export function overdueDaysLabel(days: number): string {
  const rounded = Math.max(1, Math.floor(days));
  if (rounded === 1) return "متأخر · يوم واحد";
  if (rounded === 2) return "متأخر · يومان";
  if (rounded <= 10) return `متأخر · ${rounded} أيام`;
  return `متأخر · ${rounded} يوماً`;
}

export interface ResolvedPayrollDueInfo {
  dueStatus: PayrollDueStatus;
  overdueDays: number;
  dueDate: string;
  dueCycleStart: string;
  dueCycleEnd: string;
}

export function resolveItemDueInfo(
  item: PayrollItem,
  dueByEmployee?: Map<string, EmployeePayrollDueSummary>,
): ResolvedPayrollDueInfo {
  if (item.status === "paid" || item.status === "pending_receipt") {
    return {
      dueStatus: item.status,
      overdueDays: 0,
      dueDate: item.due_date ?? "",
      dueCycleStart: item.cycle_start,
      dueCycleEnd: item.cycle_end,
    };
  }

  const itemDueStatus: PayrollDueStatus = item.due_status ?? "upcoming";
  const itemOverdueDays = Math.max(0, item.overdue_days ?? 0);
  const empDue = dueByEmployee?.get(item.employee_id);

  if (empDue && (empDue.overdue_days ?? 0) > itemOverdueDays) {
    return {
      dueStatus: "overdue",
      overdueDays: empDue.overdue_days,
      dueDate: empDue.due_date,
      dueCycleStart: empDue.cycle_start,
      dueCycleEnd: empDue.cycle_end,
    };
  }

  if (itemDueStatus === "overdue" && itemOverdueDays > 0) {
    return {
      dueStatus: "overdue",
      overdueDays: itemOverdueDays,
      dueDate: item.due_date ?? "",
      dueCycleStart: item.due_cycle_start || item.cycle_start,
      dueCycleEnd: item.due_cycle_end || item.cycle_end,
    };
  }

  if (itemDueStatus === "due_today" || empDue?.due_status === "due_today") {
    return {
      dueStatus: "due_today",
      overdueDays: 0,
      dueDate:
        itemDueStatus === "due_today" ? (item.due_date ?? "") : (empDue?.due_date ?? ""),
      dueCycleStart:
        itemDueStatus === "due_today"
          ? item.due_cycle_start || item.cycle_start
          : empDue?.cycle_start || item.cycle_start,
      dueCycleEnd:
        itemDueStatus === "due_today"
          ? item.due_cycle_end || item.cycle_end
          : empDue?.cycle_end || item.cycle_end,
    };
  }

  if (itemDueStatus === "due_tomorrow" || empDue?.due_status === "due_tomorrow") {
    return {
      dueStatus: "due_tomorrow",
      overdueDays: 0,
      dueDate:
        itemDueStatus === "due_tomorrow" ? (item.due_date ?? "") : (empDue?.due_date ?? ""),
      dueCycleStart:
        itemDueStatus === "due_tomorrow"
          ? item.due_cycle_start || item.cycle_start
          : empDue?.cycle_start || item.cycle_start,
      dueCycleEnd:
        itemDueStatus === "due_tomorrow"
          ? item.due_cycle_end || item.cycle_end
          : empDue?.cycle_end || item.cycle_end,
    };
  }

  return {
    dueStatus: itemDueStatus,
    overdueDays: 0,
    dueDate: item.due_date ?? "",
    dueCycleStart: item.due_cycle_start || item.cycle_start,
    dueCycleEnd: item.due_cycle_end || item.cycle_end,
  };
}

export function sortPayrollItemsByDuePriority(
  items: PayrollItem[],
  dueByEmployee?: Map<string, EmployeePayrollDueSummary>,
): PayrollItem[] {
  return [...items].sort((a, b) => {
    const infoA = resolveItemDueInfo(a, dueByEmployee);
    const infoB = resolveItemDueInfo(b, dueByEmployee);
    const rankDiff = DUE_STATUS_PRIORITY[infoA.dueStatus] - DUE_STATUS_PRIORITY[infoB.dueStatus];
    if (rankDiff !== 0) return rankDiff;
    const overdueDiff = infoB.overdueDays - infoA.overdueDays;
    if (overdueDiff !== 0) return overdueDiff;
    return b.net - a.net;
  });
}

export function sortEmployeesByDuePriority(
  employees: Employee[],
  dueByEmployee: Map<string, EmployeePayrollDueSummary>,
): Employee[] {
  return [...employees].sort((a, b) => {
    const dueA = dueByEmployee.get(a.id);
    const dueB = dueByEmployee.get(b.id);
    const rankA = dueA ? DUE_STATUS_PRIORITY[dueA.due_status] : DUE_STATUS_PRIORITY.upcoming;
    const rankB = dueB ? DUE_STATUS_PRIORITY[dueB.due_status] : DUE_STATUS_PRIORITY.upcoming;
    if (rankA !== rankB) return rankA - rankB;
    const overdueDiff = (dueB?.overdue_days ?? 0) - (dueA?.overdue_days ?? 0);
    if (overdueDiff !== 0) return overdueDiff;
    return a.name.localeCompare(b.name, "ar");
  });
}

export function pickPreferredUnpaidCycleStart(
  cycles: EmployeePayrollCycle[],
  explicitCycleStart?: string,
  dueSummary?: EmployeePayrollDueSummary,
): string {
  if (explicitCycleStart && cycles.some((c) => c.cycle_start === explicitCycleStart)) {
    return explicitCycleStart;
  }
  if (
    dueSummary?.cycle_start &&
    cycles.some(
      (c) =>
        c.cycle_start === dueSummary.cycle_start &&
        (c.status === "unpaid" || c.status === "draft"),
    )
  ) {
    return dueSummary.cycle_start;
  }
  const unpaidCompleted = [...cycles]
    .reverse()
    .find((c) => !c.is_current && (c.status === "unpaid" || c.status === "draft"));
  if (unpaidCompleted) return unpaidCompleted.cycle_start;
  return (
    (cycles.find((c) => c.status === "unpaid" || c.status === "draft") ?? cycles[0])
      ?.cycle_start ?? ""
  );
}
