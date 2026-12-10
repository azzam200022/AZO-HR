import { describe, expect, it } from "vitest";
import {
  overdueDaysLabel,
  pickPreferredUnpaidCycleStart,
  resolveItemDueInfo,
  sortEmployeesByDuePriority,
  sortPayrollItemsByDuePriority,
} from "@/lib/payroll-due";
import type {
  Employee,
  EmployeePayrollCycle,
  EmployeePayrollDueSummary,
  PayrollItem,
} from "@/lib/types";

function makeItem(overrides: Partial<PayrollItem>): PayrollItem {
  return {
    id: "p-1",
    employee_id: "emp-1",
    month: "2026-12",
    base_salary: 900_000,
    allowances: 0,
    deductions: 0,
    late_minutes: 0,
    away_minutes: 0,
    late_deduction: 0,
    absence_days: 0,
    absence_deduction: 0,
    bonus_total: 0,
    adjustment_deductions: 0,
    cycle_start: "2026-12-01",
    cycle_end: "2026-12-31",
    archived_days: 0,
    net: 900_000,
    status: "draft",
    created_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("payroll-due priority & labeling", () => {
  it("formats Arabic overdue day labels starting with متأخر", () => {
    expect(overdueDaysLabel(1)).toBe("متأخر · يوم واحد");
    expect(overdueDaysLabel(2)).toBe("متأخر · يومان");
    expect(overdueDaysLabel(5)).toBe("متأخر · 5 أيام");
    expect(overdueDaysLabel(14)).toBe("متأخر · 14 يوماً");
  });

  it("places most overdue employees first, followed by due_today, due_tomorrow, upcoming, pending_receipt, paid", () => {
    const items: PayrollItem[] = [
      makeItem({ id: "paid", employee_id: "e-paid", status: "paid", net: 3_000_000, due_status: "paid" }),
      makeItem({ id: "upcoming", employee_id: "e-up", net: 2_500_000, due_status: "upcoming" }),
      makeItem({ id: "tomorrow", employee_id: "e-tom", net: 1_200_000, due_status: "due_tomorrow" }),
      makeItem({ id: "over-3", employee_id: "e-3", net: 800_000, due_status: "overdue", overdue_days: 3 }),
      makeItem({ id: "today", employee_id: "e-tod", net: 1_500_000, due_status: "due_today" }),
      makeItem({ id: "over-12", employee_id: "e-12", net: 500_000, due_status: "overdue", overdue_days: 12 }),
      makeItem({
        id: "pending",
        employee_id: "e-pen",
        status: "pending_receipt",
        net: 2_000_000,
        due_status: "pending_receipt",
      }),
    ];

    const sorted = sortPayrollItemsByDuePriority(items);
    expect(sorted.map((item) => item.id)).toEqual([
      "over-12",
      "over-3",
      "today",
      "tomorrow",
      "upcoming",
      "pending",
      "paid",
    ]);
  });

  it("uses dueByEmployee overdue metadata for draft rows in the current month without affecting paid rows", () => {
    const dueByEmployee = new Map<string, EmployeePayrollDueSummary>([
      [
        "emp-1",
        {
          employee_id: "emp-1",
          employee_name: "أحمد",
          job_title: "محاسب",
          has_photo: false,
          due_status: "overdue",
          overdue_days: 9,
          due_date: "2026-12-01",
          cycle_start: "2026-11-01",
          cycle_end: "2026-11-30",
          cycle_status: "unpaid",
        },
      ],
    ]);

    const draftInfo = resolveItemDueInfo(makeItem({ employee_id: "emp-1" }), dueByEmployee);
    expect(draftInfo.dueStatus).toBe("overdue");
    expect(draftInfo.overdueDays).toBe(9);
    expect(draftInfo.dueCycleStart).toBe("2026-11-01");

    const paidInfo = resolveItemDueInfo(
      makeItem({ employee_id: "emp-1", status: "paid", cycle_start: "2026-10-01" }),
      dueByEmployee,
    );
    expect(paidInfo.dueStatus).toBe("paid");
    expect(paidInfo.overdueDays).toBe(0);
  });

  it("sorts employees in pay dialog by overdue priority and prefers the overdue cycle", () => {
    const employees = [
      { id: "e-up", name: "قادم" } as Employee,
      { id: "e-late-2", name: "متأخر 2" } as Employee,
      { id: "e-late-8", name: "متأخر 8" } as Employee,
    ];
    const dueMap = new Map<string, EmployeePayrollDueSummary>([
      [
        "e-late-2",
        {
          employee_id: "e-late-2",
          employee_name: "متأخر 2",
          job_title: "",
          has_photo: false,
          due_status: "overdue",
          overdue_days: 2,
          due_date: "2026-12-08",
          cycle_start: "2026-11-08",
          cycle_end: "2026-12-07",
          cycle_status: "unpaid",
        },
      ],
      [
        "e-late-8",
        {
          employee_id: "e-late-8",
          employee_name: "متأخر 8",
          job_title: "",
          has_photo: false,
          due_status: "overdue",
          overdue_days: 8,
          due_date: "2026-12-02",
          cycle_start: "2026-11-02",
          cycle_end: "2026-12-01",
          cycle_status: "unpaid",
        },
      ],
    ]);

    const sortedEmps = sortEmployeesByDuePriority(employees, dueMap);
    expect(sortedEmps.map((e) => e.id)).toEqual(["e-late-8", "e-late-2", "e-up"]);

    const cycles: EmployeePayrollCycle[] = [
      {
        employee_id: "e-late-8",
        cycle_start: "2026-12-02",
        cycle_end: "2027-01-01",
        label: "2026-12",
        is_current: true,
        status: "unpaid",
        payroll_id: null,
        base_salary: 900_000,
        allowances: 0,
        deductions: 0,
        late_minutes: 0,
        away_minutes: 0,
        late_deduction: 0,
        absence_days: 0,
        absence_deduction: 0,
        bonus_total: 0,
        adjustment_deductions: 0,
        archived_days: 0,
        net: 900_000,
      },
      {
        employee_id: "e-late-8",
        cycle_start: "2026-11-02",
        cycle_end: "2026-12-01",
        label: "2026-11",
        is_current: false,
        status: "unpaid",
        payroll_id: null,
        base_salary: 900_000,
        allowances: 0,
        deductions: 0,
        late_minutes: 0,
        away_minutes: 0,
        late_deduction: 0,
        absence_days: 0,
        absence_deduction: 0,
        bonus_total: 0,
        adjustment_deductions: 0,
        archived_days: 0,
        net: 900_000,
      },
    ];
    expect(pickPreferredUnpaidCycleStart(cycles, undefined, dueMap.get("e-late-8"))).toBe(
      "2026-11-02",
    );
  });
});
