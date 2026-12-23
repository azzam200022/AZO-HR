import {
  durationLabel,
  fmtDate,
  formatIQD,
  formatNumber,
  lateLabel,
  shiftLabel,
} from "@/lib/format";
import {
  ATTENDANCE_STATUS_LABELS,
  LEAVE_STATUS_LABELS,
  LEAVE_TYPE_LABELS,
  type Adjustment,
  type AttendanceStatus,
  type EmployeePayrollCycleStatus,
  type EmployeeReport,
} from "@/lib/types";
import { workDaysLabel } from "@/lib/work-days";

const AR_WEEKDAYS = [
  "الاثنين",
  "الثلاثاء",
  "الأربعاء",
  "الخميس",
  "الجمعة",
  "السبت",
  "الأحد",
];

const CYCLE_STATUS_LABELS: Record<EmployeePayrollCycleStatus, string> = {
  unpaid: "غير مدفوعة",
  draft: "مسوّدة",
  pending_receipt: "بانتظار تأكيد الموظف",
  paid: "تم الدفع والاستلام",
};

export interface PayrollPdfCycleSummary {
  cycle_start: string;
  cycle_end: string;
  status: EmployeePayrollCycleStatus;
  base_salary: number;
  allowances: number;
  deductions: number;
  bonus_total: number;
  overtime_minutes?: number;
  overtime_bonus?: number;
  adjustment_deductions: number;
  late_minutes: number;
  away_minutes: number;
  late_deduction: number;
  absence_days: number;
  absence_deduction: number;
  net: number;
  payment_approved_at?: string | null;
  paid_at?: string | null;
  received_at?: string | null;
}

export interface PayrollPdfInput {
  report: EmployeeReport;
  cycle: PayrollPdfCycleSummary;
  adjustments: Adjustment[];
  generatedAt?: string;
}

export interface PayrollPdfFinancialRow {
  label: string;
  note: string;
  amountText: string;
  tone: "neutral" | "positive" | "negative";
}

export interface PayrollPdfAdjustmentRow {
  dateText: string;
  kind: "bonus" | "deduction";
  kindLabel: string;
  reason: string;
  amountText: string;
  settledLabel: string;
}

export interface PayrollPdfAttendanceRow {
  weekday: string;
  dateText: string;
  status: AttendanceStatus;
  statusLabel: string;
  checkIn: string;
  checkOut: string;
  duration: string;
  lateText: string;
  awayNote: string;
  hasPenalty: boolean;
}

export interface PayrollPdfLeaveRow {
  leaveTypeLabel: string;
  statusLabel: string;
  periodText: string;
  reason: string;
}

export interface PayrollPdfDocument {
  filename: string;
  title: string;
  generatedAtText: string;
  cyclePeriodText: string;
  cycleStatus: EmployeePayrollCycleStatus;
  cycleStatusLabel: string;
  employeeInfo: {
    name: string;
    jobTitle: string;
    locationName: string;
    hireDateText: string;
    shiftText: string;
    workDaysText: string;
    approvedAtText: string;
    receivedAtText: string;
  };
  financialRows: PayrollPdfFinancialRow[];
  grossEarningsText: string;
  totalDeductionsText: string;
  netSalaryText: string;
  adjustments: PayrollPdfAdjustmentRow[];
  attendanceSummary: Array<{ label: string; value: string }>;
  attendanceAwayWarning: string | null;
  dailyRecords: PayrollPdfAttendanceRow[];
  leavesInCycle: PayrollPdfLeaveRow[];
}

function weekdayName(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "—";
  return AR_WEEKDAYS[(d.getDay() + 6) % 7] ?? "—";
}

function formatHours(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${formatNumber(Math.floor(safe / 60))}س ${formatNumber(safe % 60)}د`;
}

function formatShortTimestamp(iso?: string | null): string {
  if (!iso) return "—";
  const datePart = iso.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    return fmtDate(datePart);
  }
  return iso;
}

export function sanitizePdfFilename(employeeName: string, cycleStart: string, employeeId = "emp"): string {
  const normalized = employeeName
    .trim()
    .replace(/[/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "");
  const safeName = normalized || employeeId.slice(0, 8) || "employee";
  const safeDate = cycleStart.replace(/[^0-9-]/g, "") || "cycle";
  return `AZO-Payroll-${safeName}-${safeDate}.pdf`;
}

export function buildPayrollPdfDocument({
  report,
  cycle,
  adjustments,
  generatedAt,
}: PayrollPdfInput): PayrollPdfDocument {
  const { employee, attendance, location_name, leaves } = report;
  const generatedIso = generatedAt ?? new Date().toISOString().slice(0, 10);

  const cycleAdjustments = adjustments.filter((adj) =>
    adj.cycle_start
      ? adj.cycle_start === cycle.cycle_start
      : adj.date >= cycle.cycle_start && adj.date <= cycle.cycle_end,
  );
  const cycleRecords = attendance.records.filter(
    (rec) => rec.date >= cycle.cycle_start && rec.date <= cycle.cycle_end,
  );

  const overtimeMinutes = cycle.overtime_minutes ?? 0;
  const overtimeBonus = cycle.overtime_bonus ?? 0;
  const grossEarnings = cycle.base_salary + cycle.allowances + cycle.bonus_total + overtimeBonus;
  const totalDeductions =
    cycle.deductions +
    cycle.adjustment_deductions +
    cycle.late_deduction +
    cycle.absence_deduction;

  const totalPenaltyMinutes = cycle.late_minutes + cycle.away_minutes;
  const lateParts: string[] = [];
  if (totalPenaltyMinutes > 0) {
    lateParts.push(`إجمالي ${lateLabel(totalPenaltyMinutes)}`);
  } else {
    lateParts.push("في الوقت");
  }
  if (cycle.away_minutes > 0) {
    lateParts.push(`منها ${lateLabel(cycle.away_minutes)} خارج الموقع`);
  }

  const financialRows: PayrollPdfFinancialRow[] = [
    {
      label: "الراتب الأساسي",
      note: "المرتب الشهري المعتمد",
      amountText: formatIQD(cycle.base_salary),
      tone: "neutral",
    },
    {
      label: "البدلات",
      note: "بدلات إضافية ثابتة",
      amountText: cycle.allowances > 0 ? `+${formatIQD(cycle.allowances)}` : formatIQD(0),
      tone: cycle.allowances > 0 ? "positive" : "neutral",
    },
    {
      label: "إجمالي الحوافز",
      note: `${formatNumber(cycleAdjustments.filter((a) => a.kind === "bonus").length)} بند حافز في الدورة`,
      amountText: cycle.bonus_total > 0 ? `+${formatIQD(cycle.bonus_total)}` : formatIQD(0),
      tone: cycle.bonus_total > 0 ? "positive" : "neutral",
    },
    {
      label: "الوقت الإضافي",
      note: overtimeMinutes > 0 ? `إجمالي ${lateLabel(overtimeMinutes)} فوق الدوام` : "لا يوجد وقت إضافي",
      amountText: overtimeBonus > 0 ? `+${formatIQD(overtimeBonus)}` : formatIQD(0),
      tone: overtimeBonus > 0 ? "positive" : "neutral",
    },
    {
      label: "الاستقطاعات الثابتة",
      note: "استقطاعات مسير الراتب",
      amountText: cycle.deductions > 0 ? `−${formatIQD(cycle.deductions)}` : formatIQD(0),
      tone: cycle.deductions > 0 ? "negative" : "neutral",
    },
    {
      label: "الخصومات الإدارية",
      note: `${formatNumber(cycleAdjustments.filter((a) => a.kind === "deduction").length)} بند خصم في الدورة`,
      amountText:
        cycle.adjustment_deductions > 0 ? `−${formatIQD(cycle.adjustment_deductions)}` : formatIQD(0),
      tone: cycle.adjustment_deductions > 0 ? "negative" : "neutral",
    },
    {
      label: "خصم التأخير وخارج الموقع",
      note: lateParts.join(" • "),
      amountText: cycle.late_deduction > 0 ? `−${formatIQD(cycle.late_deduction)}` : formatIQD(0),
      tone: cycle.late_deduction > 0 ? "negative" : "neutral",
    },
    {
      label: "خصم الغياب",
      note:
        cycle.absence_days > 0
          ? `${formatNumber(cycle.absence_days)} يوم غياب بدون إجازة معتمدة`
          : "لا يوجد غياب",
      amountText: cycle.absence_deduction > 0 ? `−${formatIQD(cycle.absence_deduction)}` : formatIQD(0),
      tone: cycle.absence_deduction > 0 ? "negative" : "neutral",
    },
  ];

  const sortedAdjustments: PayrollPdfAdjustmentRow[] = [...cycleAdjustments]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((adj) => ({
      dateText: fmtDate(adj.date),
      kind: adj.kind,
      kindLabel: adj.kind === "bonus" ? "حافز" : "خصم",
      reason: adj.reason.trim() || "—",
      amountText: `${adj.kind === "bonus" ? "+" : "−"}${formatIQD(adj.amount)}`,
      settledLabel: adj.settled ? "مسوّى" : "مفتوح",
    }));

  const attendanceSummary: Array<{ label: string; value: string }> = [
    { label: "أيام الحضور", value: formatNumber(attendance.days_present) },
    { label: "أيام الغياب", value: formatNumber(attendance.days_absent) },
    { label: "الأيام المكتملة", value: formatNumber(attendance.days_complete) },
    { label: "أيام التأخير", value: formatNumber(attendance.late_days) },
    { label: "ساعات العمل", value: formatHours(attendance.total_minutes) },
    { label: "متوسط الحضور", value: attendance.avg_check_in || "—" },
    { label: "إجمالي التأخير", value: lateLabel(attendance.total_late_minutes) },
    {
      label: "خارج الموقع",
      value: attendance.total_away_minutes > 0 ? lateLabel(attendance.total_away_minutes) : "صفر",
    },
  ];

  const dailyRecords: PayrollPdfAttendanceRow[] = [...cycleRecords]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((rec) => {
      const isPresent = rec.status === "present";
      const penaltyMinutes = rec.late_minutes + rec.away_minutes;
      return {
        weekday: weekdayName(rec.date),
        dateText: fmtDate(rec.date),
        status: rec.status,
        statusLabel: ATTENDANCE_STATUS_LABELS[rec.status],
        checkIn: isPresent ? rec.check_in || "—" : "—",
        checkOut: isPresent ? rec.check_out || "—" : "—",
        duration: isPresent ? durationLabel(rec.check_in, rec.check_out, rec.away_minutes) : "—",
        lateText: isPresent ? lateLabel(penaltyMinutes) : "—",
        awayNote: isPresent && rec.away_minutes > 0 ? `منها ${lateLabel(rec.away_minutes)} خارج الموقع` : "",
        hasPenalty: isPresent && penaltyMinutes > 0,
      };
    });

  const leavesInCycle: PayrollPdfLeaveRow[] = [...leaves]
    .filter((leave) => leave.start_date <= cycle.cycle_end && leave.end_date >= cycle.cycle_start)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
    .map((leave) => ({
      leaveTypeLabel: LEAVE_TYPE_LABELS[leave.leave_type],
      statusLabel: LEAVE_STATUS_LABELS[leave.status],
      periodText: `${fmtDate(leave.start_date)} ← ${fmtDate(leave.end_date)}`,
      reason: leave.reason?.trim() || "—",
    }));

  const receivedRaw = cycle.received_at ?? cycle.paid_at;

  return {
    filename: sanitizePdfFilename(employee.name, cycle.cycle_start, employee.id),
    title: `كشف راتب وتقرير حضور — ${employee.name}`,
    generatedAtText: formatShortTimestamp(generatedIso),
    cyclePeriodText: `${fmtDate(cycle.cycle_start)} ← ${fmtDate(cycle.cycle_end)}`,
    cycleStatus: cycle.status,
    cycleStatusLabel: CYCLE_STATUS_LABELS[cycle.status],
    employeeInfo: {
      name: employee.name,
      jobTitle: employee.job_title || "—",
      locationName: location_name || "غير محدد",
      hireDateText: employee.hire_date ? fmtDate(employee.hire_date) : "—",
      shiftText: `${shiftLabel(attendance.shift_start, attendance.shift_end)} (سماح ${formatNumber(attendance.grace_minutes)} د)`,
      workDaysText: workDaysLabel(employee.work_days),
      approvedAtText: cycle.payment_approved_at ? formatShortTimestamp(cycle.payment_approved_at) : "لم يُعتمد بعد",
      receivedAtText: receivedRaw
        ? formatShortTimestamp(receivedRaw)
        : cycle.status === "pending_receipt"
          ? "بانتظار تأكيد الموظف"
          : "—",
    },
    financialRows,
    grossEarningsText: formatIQD(grossEarnings),
    totalDeductionsText: formatIQD(totalDeductions),
    netSalaryText: formatIQD(cycle.net),
    adjustments: sortedAdjustments,
    attendanceSummary,
    attendanceAwayWarning:
      attendance.total_away_minutes > 0
        ? `يشمل إجمالي التأخير ${lateLabel(attendance.total_away_minutes)} احتُسبت نتيجة مغادرة موقع العمل أثناء الدوام.`
        : null,
    dailyRecords,
    leavesInCycle,
  };
}
