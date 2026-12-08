"""Read-only employee backup export helpers (Excel XLSX, UTF-8 BOM CSV, JSON)."""

from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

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

STATUS_LABELS = {
    "active": "نشط",
    "inactive": "موقوف",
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


def _normalized_employees(
    employees: list[dict],
    locations: list[dict],
    *,
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
) -> tuple[list[dict[str, Any]], dict[str, dict], dict[str, int]]:
    locations_by_id = {str(loc.get("id", "")): loc for loc in locations if loc.get("id")}
    location_counts: dict[str, int] = {}
    rows: list[dict[str, Any]] = []

    for emp in employees:
        loc_id = str(emp.get("location_id") or "")
        if loc_id:
            location_counts[loc_id] = location_counts.get(loc_id, 0) + 1
        base_salary = float(emp.get("base_salary") or 0)
        allowances = float(emp.get("allowances") or 0)
        tenant_id = str(emp.get("tenant_id") or "")
        tenant_info = (tenants_by_id or {}).get(tenant_id, {})
        work_days_list = emp.get("work_days")
        rows.append(
            {
                "id": str(emp.get("id") or ""),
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
                "location_name": _resolve_location_name(loc_id, locations_by_id),
                "access_code": str(emp.get("access_code") or ""),
                "can_login": bool(emp.get("can_login", True)),
                "can_login_label": "مفعل" if emp.get("can_login", True) else "معطل",
                "status": str(emp.get("status") or "active"),
                "status_label": STATUS_LABELS.get(str(emp.get("status") or "active"), "نشط"),
                "email": str(emp.get("email") or ""),
                "phone": str(emp.get("phone") or ""),
                "hire_date": str(emp.get("hire_date") or ""),
                "payroll_cycle_start": str(emp.get("payroll_cycle_start") or ""),
                "payroll_cycle_label": str(emp.get("payroll_cycle_start") or "") or "حسب تاريخ التعيين",
                "monthly_leave_quota": int(
                    emp.get("monthly_leave_quota") if emp.get("monthly_leave_quota") is not None else 2
                ),
                **(
                    {
                        "organization": str(tenant_info.get("organization") or "المساحة الرئيسية"),
                        "manager_name": str(tenant_info.get("name") or "المدير"),
                        "manager_email": str(tenant_info.get("email") or ""),
                    }
                    if include_org_columns
                    else {}
                ),
            }
        )

    return rows, locations_by_id, location_counts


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
        row["email"],
        row["phone"],
        row["hire_date"],
        row["payroll_cycle_label"],
        row["monthly_leave_quota"],
        row["location_id"],
        row["id"],
    ]


def build_employees_backup_xlsx(
    employees: list[dict],
    locations: list[dict],
    *,
    workspace_label: str,
    exported_by: str,
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
) -> bytes:
    rows, _, location_counts = _normalized_employees(
        employees,
        locations,
        tenants_by_id=tenants_by_id,
        include_org_columns=include_org_columns,
    )
    exported_at, _ = _export_timestamp(now)

    wb = Workbook()
    ws_emp = wb.active
    assert ws_emp is not None
    ws_emp.title = "بيانات الموظفين"
    ws_emp.views.sheetView[0].rightToLeft = True

    header_fill = PatternFill(start_color="0F766E", end_color="0F766E", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    zebra_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    body_font = Font(name="Calibri", size=11, color="0F172A")
    code_font = Font(name="Calibri", size=11, bold=True, color="0F766E")
    thin_side = Side(style="thin", color="CBD5E1")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    headers = _headers(include_org_columns)
    ws_emp.append(headers)
    ws_emp.row_dimensions[1].height = 28
    for col_idx in range(1, len(headers) + 1):
        cell = ws_emp.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.border = cell_border
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    numeric_headers = {
        "#",
        "الراتب الأساسي (د.ع)",
        "البدلات (د.ع)",
        "إجمالي الراتب الثابت (د.ع)",
        "فترة السماح (دقيقة)",
        "رصيد الإجازات الشهري",
    }
    currency_headers = {
        "الراتب الأساسي (د.ع)",
        "البدلات (د.ع)",
        "إجمالي الراتب الثابت (د.ع)",
    }

    for idx, row in enumerate(rows, start=1):
        values = _row_values(idx, row, include_org_columns)
        excel_row = idx + 1
        ws_emp.row_dimensions[excel_row].height = 22
        for col_idx, header in enumerate(headers, start=1):
            raw_val = values[col_idx - 1]
            cell = ws_emp.cell(row=excel_row, column=col_idx)
            if header in numeric_headers:
                cell.value = raw_val
                if header in currency_headers:
                    cell.number_format = "#,##0"
                cell.alignment = Alignment(horizontal="center", vertical="center")
            else:
                cell.value = _safe_excel_text(raw_val)
                cell.data_type = "s"
                cell.number_format = "@"
                cell.alignment = Alignment(
                    horizontal="center" if header in {"رمز الدخول", "بداية الدوام", "نهاية الدوام", "الحالة", "السماح بالدخول"} else "right",
                    vertical="center",
                )
            cell.font = code_font if header == "رمز الدخول" else body_font
            cell.border = cell_border
            if idx % 2 == 0:
                cell.fill = zebra_fill

    ws_emp.freeze_panes = "A2"
    if rows:
        ws_emp.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{len(rows) + 1}"

    for col_idx, header in enumerate(headers, start=1):
        max_len = len(header)
        for row_idx in range(2, len(rows) + 2):
            val_str = str(ws_emp.cell(row=row_idx, column=col_idx).value or "")
            if len(val_str) > max_len:
                max_len = len(val_str)
        ws_emp.column_dimensions[get_column_letter(col_idx)].width = min(max(max_len + 6, 12), 42)

    # Sheet 2: Work Locations
    ws_loc = wb.create_sheet("مواقع العمل")
    ws_loc.views.sheetView[0].rightToLeft = True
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
    ws_loc.append(loc_headers)
    ws_loc.row_dimensions[1].height = 26
    for col_idx in range(1, len(loc_headers) + 1):
        cell = ws_loc.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.border = cell_border
        cell.alignment = Alignment(horizontal="center", vertical="center")

    for idx, loc in enumerate(locations, start=1):
        loc_id = str(loc.get("id") or "")
        tenant_id = str(loc.get("tenant_id") or "")
        org_name = str((tenants_by_id or {}).get(tenant_id, {}).get("organization") or "المساحة الرئيسية")
        loc_values: list[Any] = [
            idx,
            *([org_name] if include_org_columns else []),
            str(loc.get("name") or ""),
            loc.get("lat", ""),
            loc.get("lng", ""),
            loc.get("radius_m", 100),
            location_counts.get(loc_id, 0),
            loc_id,
        ]
        r_idx = idx + 1
        for col_idx, val in enumerate(loc_values, start=1):
            cell = ws_loc.cell(row=r_idx, column=col_idx)
            if isinstance(val, (int, float)):
                cell.value = val
                cell.alignment = Alignment(horizontal="center", vertical="center")
            else:
                cell.value = _safe_excel_text(val)
                cell.data_type = "s"
                cell.number_format = "@"
                cell.alignment = Alignment(horizontal="right", vertical="center")
            cell.font = body_font
            cell.border = cell_border
            if idx % 2 == 0:
                cell.fill = zebra_fill

    ws_loc.freeze_panes = "A2"
    for col_idx, header in enumerate(loc_headers, start=1):
        max_len = len(header)
        for row_idx in range(2, len(locations) + 2):
            val_str = str(ws_loc.cell(row=row_idx, column=col_idx).value or "")
            if len(val_str) > max_len:
                max_len = len(val_str)
        ws_loc.column_dimensions[get_column_letter(col_idx)].width = min(max(max_len + 6, 14), 40)

    # Sheet 3: Backup Summary
    ws_sum = wb.create_sheet("ملخص النسخة الاحتياطية")
    ws_sum.views.sheetView[0].rightToLeft = True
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
    ws_sum.column_dimensions["A"].width = 32
    ws_sum.column_dimensions["B"].width = 38

    output = io.BytesIO()
    wb.save(output)
    return output.getvalue()


def build_employees_backup_csv(
    employees: list[dict],
    locations: list[dict],
    *,
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
) -> bytes:
    rows, _, _ = _normalized_employees(
        employees,
        locations,
        tenants_by_id=tenants_by_id,
        include_org_columns=include_org_columns,
    )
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
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
) -> bytes:
    rows, _, location_counts = _normalized_employees(
        employees,
        locations,
        tenants_by_id=tenants_by_id,
        include_org_columns=include_org_columns,
    )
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
    filename_prefix: str = "نسخة-احتياطية-الموظفين",
    ascii_prefix: str = "azo-employees-backup",
    tenants_by_id: dict[str, dict] | None = None,
    include_org_columns: bool = False,
    now: datetime | None = None,
):
    from fastapi.responses import Response

    _, date_slug = _export_timestamp(now)
    if file_format == "csv":
        content = build_employees_backup_csv(
            employees,
            locations,
            tenants_by_id=tenants_by_id,
            include_org_columns=include_org_columns,
        )
        media_type = "text/csv; charset=utf-8"
        ext = "csv"
    elif file_format == "json":
        content = build_employees_backup_json(
            employees,
            locations,
            workspace_label=workspace_label,
            exported_by=exported_by,
            tenants_by_id=tenants_by_id,
            include_org_columns=include_org_columns,
            now=now,
        )
        media_type = "application/json; charset=utf-8"
        ext = "json"
    else:
        content = build_employees_backup_xlsx(
            employees,
            locations,
            workspace_label=workspace_label,
            exported_by=exported_by,
            tenants_by_id=tenants_by_id,
            include_org_columns=include_org_columns,
            now=now,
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
