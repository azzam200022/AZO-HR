import { jsPDF } from "jspdf";
import { describe, expect, it } from "vitest";

import { uint8ArrayToBase64 } from "@/lib/payroll-pdf";
import { buildPayrollPdfDocument, sanitizePdfFilename } from "@/lib/payroll-pdf-model";
import type { Adjustment, AttendanceRecord, EmployeeReport } from "@/lib/types";

function makeRecord(overrides: Partial<AttendanceRecord>): AttendanceRecord {
  return {
    id: "rec-1",
    employee_id: "emp-12345678",
    date: "2026-04-01",
    status: "present",
    is_synthetic: false,
    is_archived: false,
    check_in: "",
    check_in_at: null,
    check_out: "",
    check_out_at: null,
    location_id: "loc-1",
    distance_m: 10,
    late_minutes: 0,
    away_minutes: 0,
    outside_since: "",
    outside_since_at: "",
    away_started_at: null,
    away_intervals: [],
    last_seen: "",
    created_at: "2026-04-01T09:00:00Z",
    ...overrides,
  };
}

const sampleReport: EmployeeReport = {
  employee: {
    id: "emp-12345678",
    name: "أحمد علي حسن",
    job_title: "مهندس صيانة",
    email: "ahmad@example.com",
    phone: "07700000000",
    location_id: "loc-1",
    shift_start: "09:00",
    shift_end: "17:00",
    grace_minutes: 10,
    work_days: [0, 1, 2, 3, 4, 5, 6],
    base_salary: 900000,
    allowances: 100000,
    monthly_leave_quota: 2,
    hire_date: "2025-01-01",
    payroll_cycle_start: "",
    status: "active",
    access_code: "123456",
    can_login: true,
    created_at: "2025-01-01T00:00:00Z",
    has_photo: false,
    has_password: true,
  },
  location_name: "الفرع الرئيسي",
  attendance: {
    month: "2026-04",
    cycle_start: "2026-04-01",
    cycle_end: "2026-04-30",
    days_present: 20,
    days_absent: 2,
    days_complete: 19,
    total_minutes: 9420,
    avg_check_in: "09:06",
    late_days: 3,
    total_late_minutes: 65,
    total_away_minutes: 20,
    on_time_days: 17,
    shift_start: "09:00",
    shift_end: "17:00",
    grace_minutes: 10,
    records: [
      makeRecord({
        id: "r2",
        date: "2026-04-03",
        status: "absent",
        is_synthetic: true,
        location_id: "",
        distance_m: null,
      }),
      makeRecord({
        id: "r1",
        date: "2026-04-01",
        status: "present",
        check_in: "09:25",
        check_out: "17:00",
        late_minutes: 25,
        away_minutes: 15,
      }),
    ],
  },
  leaves: [
    {
      id: "l1",
      employee_id: "emp-12345678",
      leave_type: "annual",
      start_date: "2026-04-12",
      end_date: "2026-04-13",
      reason: "إجازة عائلية",
      status: "approved",
      manager_note: "",
      created_at: "2026-04-10T08:00:00Z",
    },
    {
      id: "l-old",
      employee_id: "emp-12345678",
      leave_type: "sick",
      start_date: "2026-02-01",
      end_date: "2026-02-02",
      reason: "إجازة قديمة",
      status: "approved",
      manager_note: "",
      created_at: "2026-02-01T08:00:00Z",
    },
  ],
  balance: {
    cycle_start: "2026-04-01",
    cycle_end: "2026-04-30",
    quota: 2,
    used: 1,
    remaining: 1,
  },
};

const sampleAdjustments: Adjustment[] = [
  {
    id: "a2",
    employee_id: "emp-12345678",
    employee_name: "أحمد علي حسن",
    kind: "deduction",
    amount: 25000,
    reason: "مخالفة تأخير متكرر",
    date: "2026-04-18",
    cycle_start: "2026-04-01",
    cycle_end: "2026-04-30",
    settled: false,
    created_at: "2026-04-18T10:00:00Z",
  },
  {
    id: "a1",
    employee_id: "emp-12345678",
    employee_name: "أحمد علي حسن",
    kind: "bonus",
    amount: 75000,
    reason: "مكافأة إنجاز المشروع",
    date: "2026-04-05",
    cycle_start: "2026-04-01",
    cycle_end: "2026-04-30",
    settled: false,
    created_at: "2026-04-05T10:00:00Z",
  },
];

describe("payroll-pdf", () => {
  it("sanitizes PDF filenames while preserving Arabic and Latin text", () => {
    expect(sanitizePdfFilename("أحمد / علي: حسن", "2026-04-01")).toBe(
      "AZO-Payroll-أحمد-علي-حسن-2026-04-01.pdf",
    );
    expect(sanitizePdfFilename("   ", "2026-04-01", "emp-98765432")).toBe(
      "AZO-Payroll-emp-9876-2026-04-01.pdf",
    );
  });

  it("builds complete financial, adjustment, leave, and chronological daily attendance sections", () => {
    const doc = buildPayrollPdfDocument({
      report: sampleReport,
      cycle: {
        cycle_start: "2026-04-01",
        cycle_end: "2026-04-30",
        status: "pending_receipt",
        base_salary: 900000,
        allowances: 100000,
        deductions: 15000,
        bonus_total: 75000,
        adjustment_deductions: 25000,
        late_minutes: 45,
        away_minutes: 20,
        late_deduction: 4063,
        absence_days: 2,
        absence_deduction: 60000,
        net: 970937,
        payment_approved_at: "2026-04-30T14:00:00Z",
      },
      adjustments: sampleAdjustments,
      generatedAt: "2026-04-30",
    });

    expect(doc.filename).toBe("AZO-Payroll-أحمد-علي-حسن-2026-04-01.pdf");
    expect(doc.cycleStatusLabel).toBe("بانتظار تأكيد الموظف");
    expect(doc.employeeInfo.locationName).toBe("الفرع الرئيسي");
    expect(doc.employeeInfo.approvedAtText).toBe("30/4/2026");

    const labels = doc.financialRows.map((row) => row.label);
    expect(labels).toEqual([
      "الراتب الأساسي",
      "البدلات",
      "إجمالي الحوافز",
      "الوقت الإضافي",
      "الاستقطاعات الثابتة",
      "الخصومات الإدارية",
      "خصم التأخير وخارج الموقع",
      "خصم الغياب",
    ]);
    expect(doc.financialRows[6]?.note).toContain("خارج الموقع");
    expect(doc.financialRows[7]?.note).toContain("2 يوم غياب");
    expect(doc.netSalaryText).toContain("970,937");

    expect(doc.adjustments).toHaveLength(2);
    expect(doc.adjustments[0]?.kindLabel).toBe("حافز");
    expect(doc.adjustments[0]?.reason).toBe("مكافأة إنجاز المشروع");
    expect(doc.adjustments[1]?.kindLabel).toBe("خصم");
    expect(doc.adjustments[1]?.reason).toBe("مخالفة تأخير متكرر");

    expect(doc.leavesInCycle).toHaveLength(1);
    expect(doc.leavesInCycle[0]?.reason).toBe("إجازة عائلية");

    expect(doc.dailyRecords).toHaveLength(2);
    expect(doc.dailyRecords[0]?.dateText).toBe("1/4/2026");
    expect(doc.dailyRecords[0]?.hasPenalty).toBe(true);
    expect(doc.dailyRecords[0]?.awayNote).toContain("خارج الموقع");
    expect(doc.dailyRecords[1]?.dateText).toBe("3/4/2026");
    expect(doc.dailyRecords[1]?.status).toBe("absent");
  });

  it("encodes PDF bytes to base64 and outputs valid PDF header from jsPDF", () => {
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    doc.text("AZO HR", 10, 10);
    const bytes = new Uint8Array(doc.output("arraybuffer"));
    const header = new TextDecoder().decode(bytes.subarray(0, 5));
    expect(header).toBe("%PDF-");

    const base64 = uint8ArrayToBase64(bytes.subarray(0, 5));
    expect(atob(base64)).toBe("%PDF-");
  });

  it("strictly excludes out-of-cycle adjustments, attendance records, and leaves", () => {
    const outOfCycleAdj: Adjustment = {
      id: "a-other-cycle",
      employee_id: "emp-12345678",
      employee_name: "أحمد علي حسن",
      kind: "deduction",
      amount: 50000,
      reason: "خصم دورة أخرى",
      date: "2026-03-15",
      cycle_start: "2026-03-01",
      cycle_end: "2026-03-31",
      settled: true,
      created_at: "2026-03-15T10:00:00Z",
    };
    const outOfCycleRecord = makeRecord({
      id: "r-other-cycle",
      date: "2026-03-28",
      status: "present",
      check_in: "09:00",
      check_out: "17:00",
    });

    const doc = buildPayrollPdfDocument({
      report: {
        ...sampleReport,
        attendance: {
          ...sampleReport.attendance,
          records: [...sampleReport.attendance.records, outOfCycleRecord],
        },
      },
      cycle: {
        cycle_start: "2026-04-01",
        cycle_end: "2026-04-30",
        status: "draft",
        base_salary: 900000,
        allowances: 100000,
        deductions: 0,
        bonus_total: 75000,
        adjustment_deductions: 25000,
        late_minutes: 45,
        away_minutes: 20,
        late_deduction: 4063,
        absence_days: 2,
        absence_deduction: 60000,
        net: 985937,
      },
      adjustments: [...sampleAdjustments, outOfCycleAdj],
      generatedAt: "2026-04-30",
    });

    expect(doc.adjustments).toHaveLength(2);
    expect(doc.adjustments.some((a) => a.reason === "خصم دورة أخرى")).toBe(false);
    expect(doc.dailyRecords).toHaveLength(2);
    expect(doc.dailyRecords.every((r) => r.dateText.endsWith("/4/2026"))).toBe(true);
    expect(doc.leavesInCycle).toHaveLength(1);
    expect(doc.financialRows[5]?.note).toBe("1 بند خصم في الدورة");
  });
});
