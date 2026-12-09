"""Read-only employee backup export helpers (Excel XLSX, UTF-8 BOM CSV, JSON)."""

from __future__ import annotations

import csv
import io
import json
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from lib.attendance_calendar import daily_attendance_records
from lib.cycle import pay_cycle
from lib.dates import now_time, today_iso
from lib.payroll_rules import absence_deduction, minute_rate, net_of
from lib.shift import (
    effective_away_minutes,
    employee_shift,
    is_working_day,
    late_minutes,
    onsite_worked_minutes,
)

BAGHDAD_TZ = ZoneInfo("Asia/Baghdad")

# Ordered Saturday -> Friday for clear Arabic schedule display, matching frontend/src/lib/work-days.ts.
WORK_DAYS_ORDERED: tuple[tuple[int, str], ...] = (
    (5, "السبت"),
    (6, "الأحد"),
    (0, "الاثنين"),
    (1, "الثلاثاء"),
    (2, "الأربعاء"),
    (3, "الخميس"),
    (4, "الجمعة"),
)

AR_WEEKDAYS = ("الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت", "الأحد")

STATUS_LABELS = {
    "active": "نشط",
    "inactive": "موقوف",
}

PAYROLL_STATUS_LABELS = {
    "unpaid": "غير مدفوعة",
    "draft": "مسوّدة",
    "pending_receipt": "بانتظار الاستلام",
    "paid": "تم الدفع",
}

ATTENDANCE_STATUS_LABELS = {
    "present": "حاضر",
    "absent": "غائب",
    "leave": "إجازة",
    "holiday": "عطلة",
}

LEAVE_TYPE_LABELS = {
    "annual": "سنوية",
    "sick": "مرضية",
    "unpaid": "بدون راتب",
}

LEAVE_STATUS_LABELS = {
    "pending": "قيد الانتظار",
    "approved": "مقبولة",
    "rejected": "مرفوضة",
}

BASE_COLUMNS: tuple[str, ...] = (
    "#",
    "الاسم الكامل",
    "المسمى الوظيفي",
    "الراتب الأساسي (د.ع)",
    "البدلات (د.ع)",
    "إجمالي الراتب الثابت (د.ع)",
    "بداية الدوام",
    "نهاية الدوام",
    "فترة السماح (دقيقة)",
    "أيام الدوام",
    "موقع العمل",
    "رمز الدخول",
    "السماح بالدخول",
    "الحالة",
    "الدورة الحالية",
    "حالة راتب الدورة",
    "أيام الحضور",
    "أيام الغياب",
    "أيام التأخير",
    "دقائق التأخير",
    "خارج الموقع (دقيقة)",
    "إجمالي ساعات العمل",
    "الحوافز (د.ع)",
    "الخصومات الإدارية (د.ع)",
    "الاستقطاعات الثابتة (د.ع)",
    "خصم التأخير وخارج الموقع (د.ع)",
    "خصم الغياب (د.ع)",
    "صافي الدورة (د.ع)",
    "البريد الإلكتروني",
    "رقم الهاتف",
    "تاريخ التعيين",
    "بداية دورة الراتب",
    "رصيد الإجازات الشهري",
    "معرّف موقع العمل",
    "معرّف الموظف",
)

ORG_COLUMNS: tuple[str, ...] = (
    "المؤسسة / الجهة",
    "مدير الجهة",
    "بريد المدير",
)


def format_work_days_ar(work_days: list[int] | tuple[int, ...] | None) -> str:
    if not work_days:
        return "كل أيام الأسبوع"
    selected = set(int(day) for day in work_days)
    if len(selected) == 7 and all(day in selected for day, _ in WORK_DAYS_ORDERED):
        return "كل أيام الأسبوع"
    labels = [label for day, label in WORK_DAYS_ORDERED if day in selected]
    return "، ".join(labels) if labels else "لم تُحدد"


def _weekday_ar(iso_date: str) -> str:
    try:
        from datetime import date as _date

        return AR_WEEKDAYS[_date.fromisoformat(iso_date).weekday()]
    except (TypeError, ValueError):
        return "—"


def _hours_label(minutes: int) -> str:
    safe = max(0, int(minutes))
    return f"{safe // 60}س {safe % 60}د"


def _safe_excel_text(value: Any) -> str:
    text = "" if value is None else str(value)
    if text.startswith(("=", "\t", "\r")):
        return f"'{text}"
    return text


def _safe_csv_text(value: Any) -> str:
    text = "" if value is None else str(value)
    if text.startswith(("=", "+", "-", "@", "\t", "\r")):
        return f"'{text}"
    return text


def _resolve_location_name(location_id: str, locations_by_id: dict[str, dict]) -> str:
    if not location_id:
        return "غير محدد (بدون تقييد موقع)"
    loc = locations_by_id.get(location_id)
    if not loc:
        return "موقع غير موجود"
    return str(loc.get("name") or "غير محدد")


def _export_timestamp(now: datetime | None = None) -> tuple[str, str]:
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    local = current.astimezone(BAGHDAD_TZ)
    return local.strftime("%Y-%m-%d %H:%M"), local.strftime("%Y-%m-%d")


def _format_iso_date(value: Any) -> str:
    if not value:
        return "—"
    if isinstance(value, datetime):
        return value.astimezone(BAGHDAD_TZ).strftime("%Y-%m-%d %H:%M")
    text = str(value)
    return text[:10] if len(text) >= 10 else text


def _cycle_adjustments(emp_adjustments: list[dict], start: str, end: str) -> tuple[float, float]:
    bonus = 0.0
    deduction = 0.0
    for adj in emp_adjustments:
        adj_start = adj.get("cycle_start") or ""
        adj_date = adj.get("date") or ""
        if adj_start == start or (not adj_start and start <= adj_date <= end):
            amount = float(adj.get("amount") or 0)
            if adj.get("kind") == "bonus":
                bonus += amount
            elif adj.get("kind") == "deduction":
                deduction += amount
    return round(bonus, 2), round(deduction, 2)


def _compute_cycle_metrics(
    emp: dict,
    *,
    cycle_start: str,
    cycle_end: str,
    live_docs: list[dict],
    archived_docs: list[dict],
    emp_leaves: list[dict],
    emp_adjustments: list[dict],
    payroll_doc: dict | None,
    today_str: str,
    now_hm: str,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    safe_emp = {
        **emp,
        "id": str(emp.get("id") or ""),
        "hire_date": str(emp.get("hire_date") or today_str),
    }
    cycle_live = [d for d in live_docs if cycle_start <= str(d.get("date") or "") <= cycle_end]
    if cycle_live:
        cycle_docs = cycle_live
        is_archived_cycle = False
    else:
        cycle_docs = [
            d for d in archived_docs if cycle_start <= str(d.get("date") or "") <= cycle_end
        ]
        is_archived_cycle = bool(cycle_docs)

    end_bound = min(cycle_end, today_str) if cycle_end else today_str
    records = daily_attendance_records(
        safe_emp,
        cycle_start,
        end_bound,
        cycle_docs,
        emp_leaves,
        today=today_str,
        now=now_hm,
    )

    present_records = [r for r in records if r.status == "present"]
    complete_records = [r for r in present_records if r.check_in and r.check_out]
    total_work_minutes = sum(
        onsite_worked_minutes(r.check_in, r.check_out, r.away_minutes)
        for r in present_records
    )
    check_ins = [r.check_in for r in present_records if r.check_in]
    avg_check_in = ""
    if check_ins:
        avg_min = sum(int(c[:2]) * 60 + int(c[3:5]) for c in check_ins) // len(check_ins)
        avg_check_in = f"{avg_min // 60:02d}:{avg_min % 60:02d}"

    shift_start, shift_end, grace = employee_shift(safe_emp)
    work_days = safe_emp.get("work_days")
    scheduled_present = [r for r in present_records if is_working_day(r.date, work_days)]
    late_records = [r for r in scheduled_present if r.late_minutes > 0]
    days_absent_report = sum(1 for r in records if r.status == "absent")

    live_late_min = sum(
        late_minutes(
            d.get("check_in", ""),
            shift_start,
            grace,
            work_date=d.get("date"),
            work_days=work_days,
        )
        for d in cycle_docs
    )
    live_away_min = sum(
        effective_away_minutes(d, now_hm, today_str, shift_start, shift_end)
        for d in cycle_docs
        if is_working_day(str(d.get("date") or ""), work_days)
    )
    base_salary = float(emp.get("base_salary") or 0)
    live_late_deduction = round(
        minute_rate(base_salary, shift_start, shift_end) * (live_late_min + live_away_min), 2
    )
    live_absence_deduction = absence_deduction(base_salary, days_absent_report)
    live_bonus, live_adj_ded = _cycle_adjustments(emp_adjustments, cycle_start, cycle_end)

    if payroll_doc and payroll_doc.get("status") in {"paid", "pending_receipt"}:
        status = str(payroll_doc["status"])
        p_base = float(payroll_doc.get("base_salary", base_salary))
        p_allow = float(payroll_doc.get("allowances", emp.get("allowances") or 0))
        p_ded = float(payroll_doc.get("deductions", 0))
        p_bonus = float(payroll_doc.get("bonus_total", live_bonus))
        p_adj_ded = float(payroll_doc.get("adjustment_deductions", live_adj_ded))
        p_late_min = int(payroll_doc.get("late_minutes", live_late_min))
        p_away_min = int(payroll_doc.get("away_minutes", live_away_min))
        p_late_ded = float(payroll_doc.get("late_deduction", live_late_deduction))
        p_abs_days = int(payroll_doc.get("absence_days", days_absent_report))
        p_abs_ded = float(payroll_doc.get("absence_deduction", live_absence_deduction))
        p_net = float(payroll_doc.get("net", 0))
        approved_at = _format_iso_date(payroll_doc.get("payment_approved_at"))
        received_at = _format_iso_date(payroll_doc.get("received_at") or payroll_doc.get("paid_at"))
    else:
        status = str(payroll_doc.get("status") or "draft") if payroll_doc else "unpaid"
        p_base = float(payroll_doc.get("base_salary", base_salary)) if payroll_doc else base_salary
        p_allow = (
            float(payroll_doc.get("allowances", emp.get("allowances") or 0))
            if payroll_doc
            else float(emp.get("allowances") or 0)
        )
        p_ded = float(payroll_doc.get("deductions", 0)) if payroll_doc else 0.0
        p_bonus = live_bonus
        p_adj_ded = live_adj_ded
        p_late_min = live_late_min
        p_away_min = live_away_min
        p_late_ded = live_late_deduction
        p_abs_days = days_absent_report
        p_abs_ded = live_absence_deduction
        p_net = net_of(
            {
                "base_salary": p_base,
                "allowances": p_allow,
                "bonus_total": p_bonus,
                "deductions": p_ded,
                "adjustment_deductions": p_adj_ded,
                "late_deduction": p_late_ded,
                "absence_deduction": p_abs_ded,
            }
        )
        approved_at = "—"
        received_at = "—"

    summary = {
        "cycle_start": cycle_start,
        "cycle_end": cycle_end,
        "cycle_period_label": f"{cycle_start} ← {cycle_end}",
        "payroll_status": status,
        "payroll_status_label": PAYROLL_STATUS_LABELS.get(status, status),
        "days_present": len(present_records),
        "days_absent": p_abs_days,
        "days_complete": len(complete_records),
        "total_work_minutes": total_work_minutes,
        "hours_label": _hours_label(total_work_minutes),
        "avg_check_in": avg_check_in or "—",
        "late_days": len(late_records),
        "late_minutes": p_late_min,
        "away_minutes": p_away_min,
        "base_salary": round(p_base, 2),
        "allowances": round(p_allow, 2),
        "bonus_total": round(p_bonus, 2),
        "deductions": round(p_ded, 2),
        "adjustment_deductions": round(p_adj_ded, 2),
        "late_deduction": round(p_late_ded, 2),
        "absence_deduction": round(p_abs_ded, 2),
        "net": round(p_net, 2),
        "approved_at": approved_at,
        "received_at": received_at,
    }

    daily_rows: list[dict[str, Any]] = []
    for rec in sorted(records, key=lambda item: item.date, reverse=True):
        worked = (
            onsite_worked_minutes(rec.check_in, rec.check_out, rec.away_minutes)
            if rec.status == "present" and rec.check_in and rec.check_out
            else 0
        )
        rec_source = "تلقائي" if rec.is_synthetic else ("مؤرشف" if is_archived_cycle else "فعلي")
        daily_rows.append(
            {
                "employee_id": safe_emp["id"],
                "date": rec.date,
                "weekday": _weekday_ar(rec.date),
                "status": rec.status,
                "status_label": ATTENDANCE_STATUS_LABELS.get(rec.status, rec.status),
                "check_in": rec.check_in or "—" if rec.status == "present" else "—",
                "check_out": rec.check_out or "—" if rec.status == "present" else "—",
                "hours_label": _hours_label(worked) if rec.status == "present" and rec.check_in and rec.check_out else "—",
                "late_minutes": int(rec.late_minutes) if rec.status == "present" else 0,
                "away_minutes": int(rec.away_minutes) if rec.status == "present" else 0,
                "source_label": rec_source,
                "location_id": rec.location_id or safe_emp.get("location_id") or "",
            }
        )

    return summary, daily_rows


def _prepare_backup_dataset(
    employees: list[dict],
    locations: list[dict],
    *,
    adjustments: list[dict] | None = None,
    attendance: list[dict] | None = None,
    attendance_archive: list[dict] | None = None,
    leaves: list[dict] | None = None,
    payroll_items: list[dict] | None = None,
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    locations_by_id = {str(loc.get("id", "")): loc for loc in locations if loc.get("id")}
    location_counts: dict[str, int] = {}
    employees_by_id = {str(emp.get("id") or ""): emp for emp in employees if emp.get("id")}

    adj_by_emp: dict[str, list[dict]] = defaultdict(list)
    for adj in adjustments or []:
        adj_by_emp[str(adj.get("employee_id") or "")].append(adj)

    live_att_by_emp: dict[str, list[dict]] = defaultdict(list)
    for doc in attendance or []:
        live_att_by_emp[str(doc.get("employee_id") or "")].append(doc)

    arch_att_by_emp: dict[str, list[dict]] = defaultdict(list)
    for doc in attendance_archive or []:
        arch_att_by_emp[str(doc.get("employee_id") or "")].append(doc)

    leaves_by_emp: dict[str, list[dict]] = defaultdict(list)
    for lv in leaves or []:
        leaves_by_emp[str(lv.get("employee_id") or "")].append(lv)

    payroll_by_emp: dict[str, list[dict]] = defaultdict(list)
    for p in payroll_items or []:
        payroll_by_emp[str(p.get("employee_id") or "")].append(p)

    local_now = (now or datetime.now(timezone.utc)).astimezone(BAGHDAD_TZ)
    today_str = local_now.strftime("%Y-%m-%d") if now else today_iso()
    now_hm = local_now.strftime("%H:%M") if now else now_time()

    employee_rows: list[dict[str, Any]] = []
    report_rows: list[dict[str, Any]] = []
    daily_attendance_rows: list[dict[str, Any]] = []
    seen_daily_keys: set[tuple[str, str]] = set()

    for emp in employees:
        emp_id = str(emp.get("id") or "")
        loc_id = str(emp.get("location_id") or "")
        if loc_id:
            location_counts[loc_id] = location_counts.get(loc_id, 0) + 1
        base_salary = float(emp.get("base_salary") or 0)
        allowances = float(emp.get("allowances") or 0)
        tenant_id = str(emp.get("tenant_id") or "")
        tenant_info = (tenants_by_id or {}).get(tenant_id, {})
        org_name = str(tenant_info.get("organization") or "المساحة الرئيسية")
        mgr_name = str(tenant_info.get("name") or "المدير")
        mgr_email = str(tenant_info.get("email") or "")
        work_days_list = emp.get("work_days")
        location_name = _resolve_location_name(loc_id, locations_by_id)

        safe_emp = {
            **emp,
            "id": emp_id,
            "hire_date": str(emp.get("hire_date") or today_str),
        }
        cur_start, cur_end = pay_cycle(safe_emp, today_str)
        emp_payroll = payroll_by_emp.get(emp_id, [])
        cur_payroll = next((p for p in emp_payroll if p.get("cycle_start") == cur_start), None)
        emp_live_att = live_att_by_emp.get(emp_id, [])
        emp_arch_att = arch_att_by_emp.get(emp_id, [])
        emp_leaves = leaves_by_emp.get(emp_id, [])
        emp_adj = adj_by_emp.get(emp_id, [])

        cur_summary, cur_daily = _compute_cycle_metrics(
            safe_emp,
            cycle_start=cur_start,
            cycle_end=cur_end,
            live_docs=emp_live_att,
            archived_docs=emp_arch_att,
            emp_leaves=emp_leaves,
            emp_adjustments=emp_adj,
            payroll_doc=cur_payroll,
            today_str=today_str,
            now_hm=now_hm,
        )

        emp_row: dict[str, Any] = {
            "id": emp_id,
            "name": str(emp.get("name") or ""),
            "job_title": str(emp.get("job_title") or ""),
            "base_salary": round(base_salary, 2),
            "allowances": round(allowances, 2),
            "total_salary": round(base_salary + allowances, 2),
            "shift_start": str(emp.get("shift_start") or "09:00"),
            "shift_end": str(emp.get("shift_end") or "17:00"),
            "grace_minutes": int(emp.get("grace_minutes") if emp.get("grace_minutes") is not None else 10),
            "work_days": list(work_days_list) if isinstance(work_days_list, (list, tuple)) else list(range(7)),
            "work_days_label": format_work_days_ar(work_days_list),
            "location_id": loc_id,
            "location_name": location_name,
            "access_code": str(emp.get("access_code") or ""),
            "can_login": bool(emp.get("can_login", True)),
            "can_login_label": "مفعل" if emp.get("can_login", True) else "معطل",
            "status": str(emp.get("status") or "active"),
            "status_label": STATUS_LABELS.get(str(emp.get("status") or "active"), "نشط"),
            "cycle_period_label": cur_summary["cycle_period_label"],
            "payroll_status_label": cur_summary["payroll_status_label"],
            "days_present": cur_summary["days_present"],
            "days_absent": cur_summary["days_absent"],
            "late_days": cur_summary["late_days"],
            "late_minutes": cur_summary["late_minutes"],
            "away_minutes": cur_summary["away_minutes"],
            "hours_label": cur_summary["hours_label"],
            "bonus_total": cur_summary["bonus_total"],
            "adjustment_deductions": cur_summary["adjustment_deductions"],
            "deductions": cur_summary["deductions"],
            "late_deduction": cur_summary["late_deduction"],
            "absence_deduction": cur_summary["absence_deduction"],
            "net": cur_summary["net"],
            "email": str(emp.get("email") or ""),
            "phone": str(emp.get("phone") or ""),
            "hire_date": str(emp.get("hire_date") or ""),
            "payroll_cycle_start": str(emp.get("payroll_cycle_start") or ""),
            "payroll_cycle_label": str(emp.get("payroll_cycle_start") or "") or "حسب تاريخ التعيين",
            "monthly_leave_quota": int(
                emp.get("monthly_leave_quota") if emp.get("monthly_leave_quota") is not None else 2
            ),
        }
        if include_org_columns:
            emp_row["organization"] = org_name
            emp_row["manager_name"] = mgr_name
            emp_row["manager_email"] = mgr_email
        employee_rows.append(emp_row)

        report_rows.append(
            {
                "employee_id": emp_id,
                "employee_name": emp_row["name"],
                "job_title": emp_row["job_title"],
                **({"organization": org_name} if include_org_columns else {}),
                **cur_summary,
            }
        )

        for drow in cur_daily:
            seen_daily_keys.add((emp_id, drow["date"]))
            daily_attendance_rows.append(
                {
                    **drow,
                    "employee_name": emp_row["name"],
                    "location_name": _resolve_location_name(drow["location_id"] or loc_id, locations_by_id),
                    **({"organization": org_name} if include_org_columns else {}),
                }
            )

        # Include any historical payroll cycles recorded for this employee
        for p_doc in sorted(
            emp_payroll, key=lambda item: str(item.get("cycle_start") or ""), reverse=True
        ):
            p_start = str(p_doc.get("cycle_start") or "")
            p_end = str(p_doc.get("cycle_end") or "")
            if not p_start or p_start == cur_start:
                continue
            hist_summary, hist_daily = _compute_cycle_metrics(
                safe_emp,
                cycle_start=p_start,
                cycle_end=p_end or p_start,
                live_docs=emp_live_att,
                archived_docs=emp_arch_att,
                emp_leaves=emp_leaves,
                emp_adjustments=emp_adj,
                payroll_doc=p_doc,
                today_str=today_str,
                now_hm=now_hm,
            )
            report_rows.append(
                {
                    "employee_id": emp_id,
                    "employee_name": emp_row["name"],
                    "job_title": emp_row["job_title"],
                    **({"organization": org_name} if include_org_columns else {}),
                    **hist_summary,
                }
            )
            for drow in hist_daily:
                if (emp_id, drow["date"]) in seen_daily_keys:
                    continue
                seen_daily_keys.add((emp_id, drow["date"]))
                daily_attendance_rows.append(
                    {
                        **drow,
                        "employee_name": emp_row["name"],
                        "location_name": _resolve_location_name(drow["location_id"] or loc_id, locations_by_id),
                        **({"organization": org_name} if include_org_columns else {}),
                    }
                )

        # Any remaining standalone attendance punches/archives not yet included
        for is_arch, raw_list in ((False, emp_live_att), (True, emp_arch_att)):
            for doc in raw_list:
                d_date = str(doc.get("date") or "")
                if not d_date or (emp_id, d_date) in seen_daily_keys:
                    continue
                seen_daily_keys.add((emp_id, d_date))
                s_start, s_end, grace = employee_shift(safe_emp)
                c_in = str(doc.get("check_in") or "")
                c_out = str(doc.get("check_out") or "")
                away_m = int(doc.get("away_minutes") or 0)
                late_m = late_minutes(
                    c_in, s_start, grace, work_date=d_date, work_days=safe_emp.get("work_days")
                )
                worked_m = onsite_worked_minutes(c_in, c_out, away_m) if c_in and c_out else 0
                d_loc = str(doc.get("location_id") or loc_id)
                daily_attendance_rows.append(
                    {
                        "employee_id": emp_id,
                        "employee_name": emp_row["name"],
                        "date": d_date,
                        "weekday": _weekday_ar(d_date),
                        "status": str(doc.get("status") or "present"),
                        "status_label": ATTENDANCE_STATUS_LABELS.get(
                            str(doc.get("status") or "present"), "حاضر"
                        ),
                        "check_in": c_in or "—",
                        "check_out": c_out or "—",
                        "hours_label": _hours_label(worked_m) if c_in and c_out else "—",
                        "late_minutes": late_m,
                        "away_minutes": away_m,
                        "source_label": "مؤرشف" if is_arch else "فعلي",
                        "location_id": d_loc,
                        "location_name": _resolve_location_name(d_loc, locations_by_id),
                        **({"organization": org_name} if include_org_columns else {}),
                    }
                )

    adjustment_rows: list[dict[str, Any]] = []
    for adj in sorted(adjustments or [], key=lambda item: str(item.get("date") or ""), reverse=True):
        emp_id = str(adj.get("employee_id") or "")
        emp_doc = employees_by_id.get(emp_id, {})
        tenant_id = str(adj.get("tenant_id") or emp_doc.get("tenant_id") or "")
        org_name = str((tenants_by_id or {}).get(tenant_id, {}).get("organization") or "المساحة الرئيسية")
        kind = str(adj.get("kind") or "bonus")
        adjustment_rows.append(
            {
                "id": str(adj.get("id") or ""),
                "employee_id": emp_id,
                "employee_name": str(adj.get("employee_name") or emp_doc.get("name") or "—"),
                **({"organization": org_name} if include_org_columns else {}),
                "kind": kind,
                "kind_label": "حافز" if kind == "bonus" else "خصم",
                "amount": round(float(adj.get("amount") or 0), 2),
                "reason": str(adj.get("reason") or ""),
                "date": str(adj.get("date") or ""),
                "cycle_start": str(adj.get("cycle_start") or ""),
                "cycle_end": str(adj.get("cycle_end") or ""),
                "settled": bool(adj.get("settled", False)),
                "settled_label": "مسوّى" if adj.get("settled") else "مفتوح",
            }
        )

    leave_rows: list[dict[str, Any]] = []
    for lv in sorted(leaves or [], key=lambda item: str(item.get("start_date") or ""), reverse=True):
        emp_id = str(lv.get("employee_id") or "")
        emp_doc = employees_by_id.get(emp_id, {})
        tenant_id = str(lv.get("tenant_id") or emp_doc.get("tenant_id") or "")
        org_name = str((tenants_by_id or {}).get(tenant_id, {}).get("organization") or "المساحة الرئيسية")
        lv_type = str(lv.get("leave_type") or "annual")
        lv_status = str(lv.get("status") or "pending")
        leave_rows.append(
            {
                "id": str(lv.get("id") or ""),
                "employee_id": emp_id,
                "employee_name": str(emp_doc.get("name") or "—"),
                **({"organization": org_name} if include_org_columns else {}),
                "leave_type": lv_type,
                "leave_type_label": LEAVE_TYPE_LABELS.get(lv_type, lv_type),
                "start_date": str(lv.get("start_date") or ""),
                "end_date": str(lv.get("end_date") or ""),
                "reason": str(lv.get("reason") or ""),
                "status": lv_status,
                "status_label": LEAVE_STATUS_LABELS.get(lv_status, lv_status),
                "manager_note": str(lv.get("manager_note") or ""),
            }
        )

    daily_attendance_rows.sort(
        key=lambda item: (str(item.get("date") or ""), str(item.get("employee_name") or "")),
        reverse=True,
    )

    return {
        "employees": employee_rows,
        "adjustments": adjustment_rows,
        "attendance_reports": report_rows,
        "daily_attendance": daily_attendance_rows,
        "leaves": leave_rows,
        "locations": locations,
        "location_counts": location_counts,
    }


def _headers(include_org_columns: bool) -> list[str]:
    if not include_org_columns:
        return list(BASE_COLUMNS)
    return [BASE_COLUMNS[0], *ORG_COLUMNS, *BASE_COLUMNS[1:]]


def _row_values(index: int, row: dict[str, Any], include_org_columns: bool) -> list[Any]:
    org_vals = (
        [row.get("organization", ""), row.get("manager_name", ""), row.get("manager_email", "")]
        if include_org_columns
        else []
    )
    return [
        index,
        *org_vals,
        row["name"],
        row["job_title"],
        row["base_salary"],
        row["allowances"],
        row["total_salary"],
        row["shift_start"],
        row["shift_end"],
        row["grace_minutes"],
        row["work_days_label"],
        row["location_name"],
        row["access_code"],
        row["can_login_label"],
        row["status_label"],
        row["cycle_period_label"],
        row["payroll_status_label"],
        row["days_present"],
        row["days_absent"],
        row["late_days"],
        row["late_minutes"],
        row["away_minutes"],
        row["hours_label"],
        row["bonus_total"],
        row["adjustment_deductions"],
        row["deductions"],
        row["late_deduction"],
        row["absence_deduction"],
        row["net"],
        row["email"],
        row["phone"],
        row["hire_date"],
        row["payroll_cycle_label"],
        row["monthly_leave_quota"],
        row["location_id"],
        row["id"],
    ]


def _style_sheet_table(
    ws,
    headers: list[str],
    rows_values: list[list[Any]],
    *,
    numeric_headers: set[str],
    currency_headers: set[str],
    centered_headers: set[str] | None = None,
    highlight_headers: dict[str, Font] | None = None,
) -> None:
    ws.views.sheetView[0].rightToLeft = True
    header_fill = PatternFill(start_color="0F766E", end_color="0F766E", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    zebra_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    body_font = Font(name="Calibri", size=11, color="0F172A")
    thin_side = Side(style="thin", color="CBD5E1")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    ws.append(headers)
    ws.row_dimensions[1].height = 28
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.border = cell_border
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    centered = centered_headers or set()
    highlights = highlight_headers or {}

    for idx, values in enumerate(rows_values, start=1):
        excel_row = idx + 1
        ws.row_dimensions[excel_row].height = 22
        for col_idx, header in enumerate(headers, start=1):
            raw_val = values[col_idx - 1]
            cell = ws.cell(row=excel_row, column=col_idx)
            if header in numeric_headers and isinstance(raw_val, (int, float)):
                cell.value = raw_val
                if header in currency_headers:
                    cell.number_format = "#,##0"
                cell.alignment = Alignment(horizontal="center", vertical="center")
            else:
                cell.value = _safe_excel_text(raw_val)
                cell.data_type = "s"
                cell.number_format = "@"
                cell.alignment = Alignment(
                    horizontal="center" if header in centered else "right",
                    vertical="center",
                )
            cell.font = highlights.get(header, body_font)
            cell.border = cell_border
            if idx % 2 == 0:
                cell.fill = zebra_fill

    ws.freeze_panes = "A2"
    if rows_values:
        ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{len(rows_values) + 1}"

    for col_idx, header in enumerate(headers, start=1):
        max_len = len(header)
        for row_idx in range(2, len(rows_values) + 2):
            val_str = str(ws.cell(row=row_idx, column=col_idx).value or "")
            if len(val_str) > max_len:
                max_len = len(val_str)
        ws.column_dimensions[get_column_letter(col_idx)].width = min(max(max_len + 6, 12), 42)


def build_employees_backup_xlsx(
    employees: list[dict],
    locations: list[dict],
    *,
    workspace_label: str,
    exported_by: str,
    adjustments: list[dict] | None = None,
    attendance: list[dict] | None = None,
    attendance_archive: list[dict] | None = None,
    leaves: list[dict] | None = None,
    payroll_items: list[dict] | None = None,
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
) -> bytes:
    dataset = _prepare_backup_dataset(
        employees,
        locations,
        adjustments=adjustments,
        attendance=attendance,
        attendance_archive=attendance_archive,
        leaves=leaves,
        payroll_items=payroll_items,
        tenants_by_id=tenants_by_id,
        include_org_columns=include_org_columns,
        now=now,
    )
    rows = dataset["employees"]
    exported_at, _ = _export_timestamp(now)

    wb = Workbook()
    code_font = Font(name="Calibri", size=11, bold=True, color="0F766E")
    red_font = Font(name="Calibri", size=11, bold=True, color="BE123C")
    green_font = Font(name="Calibri", size=11, bold=True, color="047857")

    # Sheet 1: Employees Master + Current Cycle Deductions/Bonuses/Attendance Summary
    ws_emp = wb.active
    assert ws_emp is not None
    ws_emp.title = "بيانات الموظفين"
    emp_headers = _headers(include_org_columns)
    emp_values = [_row_values(i, r, include_org_columns) for i, r in enumerate(rows, start=1)]
    _style_sheet_table(
        ws_emp,
        emp_headers,
        emp_values,
        numeric_headers={
            "#",
            "الراتب الأساسي (د.ع)",
            "البدلات (د.ع)",
            "إجمالي الراتب الثابت (د.ع)",
            "فترة السماح (دقيقة)",
            "أيام الحضور",
            "أيام الغياب",
            "أيام التأخير",
            "دقائق التأخير",
            "خارج الموقع (دقيقة)",
            "الحوافز (د.ع)",
            "الخصومات الإدارية (د.ع)",
            "الاستقطاعات الثابتة (د.ع)",
            "خصم التأخير وخارج الموقع (د.ع)",
            "خصم الغياب (د.ع)",
            "صافي الدورة (د.ع)",
            "رصيد الإجازات الشهري",
        },
        currency_headers={
            "الراتب الأساسي (د.ع)",
            "البدلات (د.ع)",
            "إجمالي الراتب الثابت (د.ع)",
            "الحوافز (د.ع)",
            "الخصومات الإدارية (د.ع)",
            "الاستقطاعات الثابتة (د.ع)",
            "خصم التأخير وخارج الموقع (د.ع)",
            "خصم الغياب (د.ع)",
            "صافي الدورة (د.ع)",
        },
        centered_headers={
            "رمز الدخول",
            "بداية الدوام",
            "نهاية الدوام",
            "الحالة",
            "السماح بالدخول",
            "الدورة الحالية",
            "حالة راتب الدورة",
            "إجمالي ساعات العمل",
        },
        highlight_headers={
            "رمز الدخول": code_font,
            "الحوافز (د.ع)": green_font,
            "الخصومات الإدارية (د.ع)": red_font,
            "الاستقطاعات الثابتة (د.ع)": red_font,
            "خصم التأخير وخارج الموقع (د.ع)": red_font,
            "خصم الغياب (د.ع)": red_font,
            "صافي الدورة (د.ع)": code_font,
        },
    )

    # Sheet 2: Itemized Bonuses & Deductions
    ws_adj = wb.create_sheet("الحوافز والخصومات")
    adj_headers = [
        "#",
        *(["المؤسسة / الجهة"] if include_org_columns else []),
        "اسم الموظف",
        "النوع",
        "المبلغ (د.ع)",
        "السبب",
        "التاريخ",
        "بداية الدورة",
        "نهاية الدورة",
        "حالة التسوية",
        "معرّف البند",
        "معرّف الموظف",
    ]
    adj_values = [
        [
            idx,
            *([adj["organization"]] if include_org_columns else []),
            adj["employee_name"],
            adj["kind_label"],
            adj["amount"],
            adj["reason"],
            adj["date"],
            adj["cycle_start"],
            adj["cycle_end"],
            adj["settled_label"],
            adj["id"],
            adj["employee_id"],
        ]
        for idx, adj in enumerate(dataset["adjustments"], start=1)
    ]
    _style_sheet_table(
        ws_adj,
        adj_headers,
        adj_values,
        numeric_headers={"#", "المبلغ (د.ع)"},
        currency_headers={"المبلغ (د.ع)"},
        centered_headers={"النوع", "التاريخ", "بداية الدورة", "نهاية الدورة", "حالة التسوية"},
    )

    # Sheet 3: Attendance & Cycle Payroll Reports
    ws_rep = wb.create_sheet("تقرير الحضور والدورات")
    rep_headers = [
        "#",
        *(["المؤسسة / الجهة"] if include_org_columns else []),
        "اسم الموظف",
        "المسمى الوظيفي",
        "الدورة",
        "حالة الراتب",
        "أيام الحضور",
        "أيام الغياب",
        "أيام مكتملة",
        "إجمالي ساعات العمل",
        "متوسط الحضور",
        "أيام التأخير",
        "دقائق التأخير",
        "خارج الموقع (دقيقة)",
        "الراتب الأساسي (د.ع)",
        "البدلات (د.ع)",
        "الحوافز (د.ع)",
        "الاستقطاعات الثابتة (د.ع)",
        "الخصومات الإدارية (د.ع)",
        "خصم التأخير (د.ع)",
        "خصم الغياب (د.ع)",
        "الصافي (د.ع)",
        "تاريخ الاعتماد",
        "تاريخ الاستلام",
    ]
    rep_values = [
        [
            idx,
            *([rep["organization"]] if include_org_columns else []),
            rep["employee_name"],
            rep["job_title"],
            rep["cycle_period_label"],
            rep["payroll_status_label"],
            rep["days_present"],
            rep["days_absent"],
            rep["days_complete"],
            rep["hours_label"],
            rep["avg_check_in"],
            rep["late_days"],
            rep["late_minutes"],
            rep["away_minutes"],
            rep["base_salary"],
            rep["allowances"],
            rep["bonus_total"],
            rep["deductions"],
            rep["adjustment_deductions"],
            rep["late_deduction"],
            rep["absence_deduction"],
            rep["net"],
            rep["approved_at"],
            rep["received_at"],
        ]
        for idx, rep in enumerate(dataset["attendance_reports"], start=1)
    ]
    _style_sheet_table(
        ws_rep,
        rep_headers,
        rep_values,
        numeric_headers={
            "#",
            "أيام الحضور",
            "أيام الغياب",
            "أيام مكتملة",
            "أيام التأخير",
            "دقائق التأخير",
            "خارج الموقع (دقيقة)",
            "الراتب الأساسي (د.ع)",
            "البدلات (د.ع)",
            "الحوافز (د.ع)",
            "الاستقطاعات الثابتة (د.ع)",
            "الخصومات الإدارية (د.ع)",
            "خصم التأخير (د.ع)",
            "خصم الغياب (د.ع)",
            "الصافي (د.ع)",
        },
        currency_headers={
            "الراتب الأساسي (د.ع)",
            "البدلات (د.ع)",
            "الحوافز (د.ع)",
            "الاستقطاعات الثابتة (د.ع)",
            "الخصومات الإدارية (د.ع)",
            "خصم التأخير (د.ع)",
            "خصم الغياب (د.ع)",
            "الصافي (د.ع)",
        },
        centered_headers={"الدورة", "حالة الراتب", "إجمالي ساعات العمل", "متوسط الحضور", "تاريخ الاعتماد", "تاريخ الاستلام"},
        highlight_headers={
            "الحوافز (د.ع)": green_font,
            "الخصومات الإدارية (د.ع)": red_font,
            "خصم التأخير (د.ع)": red_font,
            "خصم الغياب (د.ع)": red_font,
            "الصافي (د.ع)": code_font,
        },
    )

    # Sheet 4: Full Daily Attendance Log
    ws_daily = wb.create_sheet("سجل الحضور اليومي")
    daily_headers = [
        "#",
        *(["المؤسسة / الجهة"] if include_org_columns else []),
        "اسم الموظف",
        "التاريخ",
        "اليوم",
        "الحالة",
        "وقت الحضور",
        "وقت الانصراف",
        "ساعات العمل",
        "دقائق التأخير",
        "خارج الموقع (دقيقة)",
        "نوع السجل",
        "موقع العمل",
    ]
    daily_values = [
        [
            idx,
            *([d["organization"]] if include_org_columns else []),
            d["employee_name"],
            d["date"],
            d["weekday"],
            d["status_label"],
            d["check_in"],
            d["check_out"],
            d["hours_label"],
            d["late_minutes"],
            d["away_minutes"],
            d["source_label"],
            d["location_name"],
        ]
        for idx, d in enumerate(dataset["daily_attendance"], start=1)
    ]
    _style_sheet_table(
        ws_daily,
        daily_headers,
        daily_values,
        numeric_headers={"#", "دقائق التأخير", "خارج الموقع (دقيقة)"},
        currency_headers=set(),
        centered_headers={"التاريخ", "اليوم", "الحالة", "وقت الحضور", "وقت الانصراف", "ساعات العمل", "نوع السجل"},
    )

    # Sheet 5: Leaves
    ws_lv = wb.create_sheet("الإجازات")
    lv_headers = [
        "#",
        *(["المؤسسة / الجهة"] if include_org_columns else []),
        "اسم الموظف",
        "نوع الإجازة",
        "من تاريخ",
        "إلى تاريخ",
        "السبب",
        "الحالة",
        "ملاحظة المدير",
    ]
    lv_values = [
        [
            idx,
            *([lv["organization"]] if include_org_columns else []),
            lv["employee_name"],
            lv["leave_type_label"],
            lv["start_date"],
            lv["end_date"],
            lv["reason"],
            lv["status_label"],
            lv["manager_note"],
        ]
        for idx, lv in enumerate(dataset["leaves"], start=1)
    ]
    _style_sheet_table(
        ws_lv,
        lv_headers,
        lv_values,
        numeric_headers={"#"},
        currency_headers=set(),
        centered_headers={"نوع الإجازة", "من تاريخ", "إلى تاريخ", "الحالة"},
    )

    # Sheet 6: Work Locations
    ws_loc = wb.create_sheet("مواقع العمل")
    loc_headers = [
        "#",
        *(["المؤسسة / الجهة"] if include_org_columns else []),
        "اسم الموقع",
        "خط العرض",
        "خط الطول",
        "نطاق الحضور (متر)",
        "عدد الموظفين المربوطين",
        "معرّف الموقع",
    ]
    loc_values: list[list[Any]] = []
    location_counts = dataset["location_counts"]
    for idx, loc in enumerate(locations, start=1):
        loc_id = str(loc.get("id") or "")
        tenant_id = str(loc.get("tenant_id") or "")
        org_name = str((tenants_by_id or {}).get(tenant_id, {}).get("organization") or "المساحة الرئيسية")
        loc_values.append(
            [
                idx,
                *([org_name] if include_org_columns else []),
                str(loc.get("name") or ""),
                loc.get("lat", ""),
                loc.get("lng", ""),
                loc.get("radius_m", 100),
                location_counts.get(loc_id, 0),
                loc_id,
            ]
        )
    _style_sheet_table(
        ws_loc,
        loc_headers,
        loc_values,
        numeric_headers={"#", "خط العرض", "خط الطول", "نطاق الحضور (متر)", "عدد الموظفين المربوطين"},
        currency_headers=set(),
    )

    # Sheet 7: Backup Summary
    ws_sum = wb.create_sheet("ملخص النسخة الاحتياطية")
    ws_sum.views.sheetView[0].rightToLeft = True
    header_fill = PatternFill(start_color="0F766E", end_color="0F766E", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    zebra_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    body_font = Font(name="Calibri", size=11, color="0F172A")
    thin_side = Side(style="thin", color="CBD5E1")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    summary_rows = [
        ("البيان", "القيمة"),
        ("تاريخ التصدير (توقيت بغداد)", exported_at),
        ("الجهة / مساحة العمل", workspace_label),
        ("تم التصدير بواسطة", exported_by),
        ("إجمالي الموظفين", len(rows)),
        ("الموظفون النشطون", sum(1 for r in rows if r["status"] == "active")),
        ("الموظفون الموقوفون", sum(1 for r in rows if r["status"] != "active")),
        ("إجمالي الرواتب الأساسية (د.ع)", round(sum(r["base_salary"] for r in rows), 2)),
        ("إجمالي البدلات (د.ع)", round(sum(r["allowances"] for r in rows), 2)),
        ("إجمالي الحوافز للدورة الحالية (د.ع)", round(sum(r["bonus_total"] for r in rows), 2)),
        ("إجمالي الخصومات الإدارية للدورة الحالية (د.ع)", round(sum(r["adjustment_deductions"] for r in rows), 2)),
        ("إجمالي خصومات التأخير وخارج الموقع (د.ع)", round(sum(r["late_deduction"] for r in rows), 2)),
        ("إجمالي خصومات الغياب (د.ع)", round(sum(r["absence_deduction"] for r in rows), 2)),
        ("إجمالي صافي الرواتب للدورة الحالية (د.ع)", round(sum(r["net"] for r in rows), 2)),
        ("عدد بنود الحوافز والخصومات", len(dataset["adjustments"])),
        ("عدد سجلات الحضور اليومي", len(dataset["daily_attendance"])),
        ("عدد طلبات الإجازات", len(dataset["leaves"])),
        ("عدد مواقع العمل", len(locations)),
    ]
    for r_idx, (label, val) in enumerate(summary_rows, start=1):
        c1 = ws_sum.cell(row=r_idx, column=1, value=label)
        c2 = ws_sum.cell(row=r_idx, column=2)
        if r_idx == 1:
            c2.value = val
            for c in (c1, c2):
                c.fill = header_fill
                c.font = header_font
                c.border = cell_border
                c.alignment = Alignment(horizontal="center", vertical="center")
        else:
            c1.font = Font(name="Calibri", size=11, bold=True, color="0F172A")
            c1.fill = zebra_fill
            c1.alignment = Alignment(horizontal="right", vertical="center")
            if isinstance(val, (int, float)):
                c2.value = val
                if "د.ع" in label:
                    c2.number_format = "#,##0"
                c2.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c2.value = _safe_excel_text(val)
                c2.data_type = "s"
                c2.alignment = Alignment(horizontal="right", vertical="center")
            c2.font = body_font
            c1.border = cell_border
            c2.border = cell_border
    ws_sum.column_dimensions["A"].width = 40
    ws_sum.column_dimensions["B"].width = 38

    output = io.BytesIO()
    wb.save(output)
    return output.getvalue()


def build_employees_backup_csv(
    employees: list[dict],
    locations: list[dict],
    *,
    adjustments: list[dict] | None = None,
    attendance: list[dict] | None = None,
    attendance_archive: list[dict] | None = None,
    leaves: list[dict] | None = None,
    payroll_items: list[dict] | None = None,
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
) -> bytes:
    dataset = _prepare_backup_dataset(
        employees,
        locations,
        adjustments=adjustments,
        attendance=attendance,
        attendance_archive=attendance_archive,
        leaves=leaves,
        payroll_items=payroll_items,
        tenants_by_id=tenants_by_id,
        include_org_columns=include_org_columns,
        now=now,
    )
    rows = dataset["employees"]
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    headers = _headers(include_org_columns)
    writer.writerow(headers)
    for idx, row in enumerate(rows, start=1):
        values = _row_values(idx, row, include_org_columns)
        writer.writerow(
            [
                v if isinstance(v, (int, float)) else _safe_csv_text(v)
                for v in values
            ]
        )
    return buffer.getvalue().encode("utf-8-sig")


def build_employees_backup_json(
    employees: list[dict],
    locations: list[dict],
    *,
    workspace_label: str,
    exported_by: str,
    adjustments: list[dict] | None = None,
    attendance: list[dict] | None = None,
    attendance_archive: list[dict] | None = None,
    leaves: list[dict] | None = None,
    payroll_items: list[dict] | None = None,
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
) -> bytes:
    dataset = _prepare_backup_dataset(
        employees,
        locations,
        adjustments=adjustments,
        attendance=attendance,
        attendance_archive=attendance_archive,
        leaves=leaves,
        payroll_items=payroll_items,
        tenants_by_id=tenants_by_id,
        include_org_columns=include_org_columns,
        now=now,
    )
    rows = dataset["employees"]
    location_counts = dataset["location_counts"]
    exported_at, _ = _export_timestamp(now)
    payload = {
        "exported_at": exported_at,
        "workspace": workspace_label,
        "exported_by": exported_by,
        "summary": {
            "total_employees": len(rows),
            "active_employees": sum(1 for r in rows if r["status"] == "active"),
            "inactive_employees": sum(1 for r in rows if r["status"] != "active"),
            "total_base_salary": round(sum(r["base_salary"] for r in rows), 2),
            "total_allowances": round(sum(r["allowances"] for r in rows), 2),
            "total_bonuses": round(sum(r["bonus_total"] for r in rows), 2),
            "total_adjustment_deductions": round(sum(r["adjustment_deductions"] for r in rows), 2),
            "total_late_deductions": round(sum(r["late_deduction"] for r in rows), 2),
            "total_absence_deductions": round(sum(r["absence_deduction"] for r in rows), 2),
            "total_net_payroll": round(sum(r["net"] for r in rows), 2),
            "total_adjustments": len(dataset["adjustments"]),
            "total_daily_attendance": len(dataset["daily_attendance"]),
            "total_leaves": len(dataset["leaves"]),
            "total_locations": len(locations),
        },
        "locations": [
            {
                "id": str(loc.get("id") or ""),
                "name": str(loc.get("name") or ""),
                "lat": loc.get("lat"),
                "lng": loc.get("lng"),
                "radius_m": loc.get("radius_m", 100),
                "employee_count": location_counts.get(str(loc.get("id") or ""), 0),
            }
            for loc in locations
        ],
        "employees": rows,
        "adjustments": dataset["adjustments"],
        "attendance_reports": dataset["attendance_reports"],
        "daily_attendance": dataset["daily_attendance"],
        "leaves": dataset["leaves"],
    }
    return json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")


def backup_content_disposition(filename: str, fallback_ascii: str) -> str:
    encoded = quote(filename)
    return f'attachment; filename="{fallback_ascii}"; filename*=UTF-8\'\'{encoded}'


def backup_http_response(
    *,
    employees: list[dict],
    locations: list[dict],
    file_format: str,
    workspace_label: str,
    exported_by: str,
    adjustments: list[dict] | None = None,
    attendance: list[dict] | None = None,
    attendance_archive: list[dict] | None = None,
    leaves: list[dict] | None = None,
    payroll_items: list[dict] | None = None,
    filename_prefix: str = "نسخة-احتياطية-الموظفين",
    ascii_prefix: str = "azo-employees-backup",
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
):
    from fastapi.responses import Response

    _, date_slug = _export_timestamp(now)
    kwargs: dict[str, Any] = {
        "adjustments": adjustments,
        "attendance": attendance,
        "attendance_archive": attendance_archive,
        "leaves": leaves,
        "payroll_items": payroll_items,
        "tenants_by_id": tenants_by_id,
        "include_org_columns": include_org_columns,
        "now": now,
    }
    if file_format == "csv":
        content = build_employees_backup_csv(employees, locations, **kwargs)
        media_type = "text/csv; charset=utf-8"
        ext = "csv"
    elif file_format == "json":
        content = build_employees_backup_json(
            employees,
            locations,
            workspace_label=workspace_label,
            exported_by=exported_by,
            **kwargs,
        )
        media_type = "application/json; charset=utf-8"
        ext = "json"
    else:
        content = build_employees_backup_xlsx(
            employees,
            locations,
            workspace_label=workspace_label,
            exported_by=exported_by,
            **kwargs,
        )
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ext = "xlsx"

    filename = f"{filename_prefix}-{date_slug}.{ext}"
    fallback_ascii = f"{ascii_prefix}-{date_slug}.{ext}"
    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Content-Disposition": backup_content_disposition(filename, fallback_ascii),
            "Cache-Control": "no-store",
        },
    )
