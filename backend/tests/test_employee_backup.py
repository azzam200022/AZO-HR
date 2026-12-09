import io
import json
import os
from datetime import datetime, timezone

import pytest
from openpyxl import load_workbook

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "employee_backup_test")

from lib.auth import Principal
from lib.employee_backup import (
    build_employees_backup_csv,
    build_employees_backup_json,
    build_employees_backup_xlsx,
    format_work_days_ar,
)
from lib.tenancy import TenantScopedDatabase, tenant_scope
import routers.admin_managers as admin_managers_router
import routers.employees as employees_router


class _MemCollection:
    def __init__(self, docs=None):
        self.docs = [dict(d) for d in (docs or [])]
        self.writes = 0

    @classmethod
    def _matches(cls, doc, query):
        for key, value in (query or {}).items():
            if key == "$and":
                if not all(cls._matches(doc, part) for part in value):
                    return False
                continue
            actual = doc.get(key)
            if isinstance(value, dict):
                if "$ne" in value and actual == value["$ne"]:
                    return False
                if "$in" in value and actual not in value["$in"]:
                    return False
            elif actual != value:
                return False
        return True

    async def find_one(self, filter=None, *args, **kwargs):
        return next((dict(d) for d in self.docs if self._matches(d, filter or {})), None)

    def find(self, filter=None, *args, **kwargs):
        found = [dict(d) for d in self.docs if self._matches(d, filter or {})]

        class _Cursor:
            def sort(self, _k, _d):
                return self

            async def to_list(self, limit):
                return found[:limit]

        return _Cursor()

    async def insert_one(self, doc):
        self.writes += 1
        self.docs.append(dict(doc))

    async def update_one(self, *args, **kwargs):
        self.writes += 1


def _sample_employees():
    return [
        {
            "id": "emp-1",
            "tenant_id": "tenant-a",
            "name": "سارة محمد علي",
            "job_title": "محاسبة",
            "email": "sara@org-a.com",
            "phone": "+9647701234567",
            "base_salary": 900000,
            "allowances": 150000,
            "shift_start": "08:30",
            "shift_end": "16:30",
            "grace_minutes": 15,
            "work_days": [5, 6, 0, 1, 2, 3],
            "location_id": "loc-a1",
            "access_code": "MW-4821",
            "can_login": True,
            "status": "active",
            "hire_date": "2026-12-01",
            "payroll_cycle_start": "2026-12-01",
            "monthly_leave_quota": 2,
            "password_hash": "SECRET_HASH_MUST_NOT_APPEAR",
            "photo_data": "data:image/png;base64,HUGEBASESECRET",
        },
        {
            "id": "emp-2",
            "tenant_id": "tenant-b",
            "name": "علي حسن",
            "job_title": "=SUM(1,1)",
            "email": "ali@org-b.com",
            "phone": "07809998877",
            "base_salary": 600000,
            "allowances": 50000,
            "shift_start": "09:00",
            "shift_end": "17:00",
            "grace_minutes": 10,
            "work_days": [0, 1, 2, 3, 4, 5, 6],
            "location_id": "",
            "access_code": "MW-9910",
            "can_login": False,
            "status": "inactive",
            "hire_date": "2024-11-10",
            "payroll_cycle_start": "",
            "monthly_leave_quota": 3,
            "password_hash": "SECRET_HASH_B",
        },
    ]


def _sample_locations():
    return [
        {
            "id": "loc-a1",
            "tenant_id": "tenant-a",
            "name": "مقر بغداد - المنصور",
            "lat": 33.3152,
            "lng": 44.3661,
            "radius_m": 120,
        },
        {
            "id": "loc-b1",
            "tenant_id": "tenant-b",
            "name": "فرع البصرة",
            "lat": 30.5085,
            "lng": 47.7804,
            "radius_m": 150,
        },
    ]


def _sample_hr_history():
    # Reference export date in tests: 2026-12-08 (Tuesday)
    # emp-1 cycle: 2026-12-01..2026-12-31, work_days: [5, 6, 0, 1, 2, 3] (Fri=4 is holiday: 2026-12-04)
    # Schedule between Dec 1 and Dec 8:
    #   Dec 1 (Tue): present (09:00 -> 16:30, 30 min late, 10 min away)
    #   Dec 2 (Wed): present (08:30 -> 16:30, 0 min late, 0 min away)
    #   Dec 3 (Thu): approved leave
    #   Dec 4 (Fri): holiday (unscheduled weekday)
    #   Dec 5 (Sat): absent (no punch, shift ended)
    #   Dec 6 (Sun): present (08:35 -> 16:30, within 15m grace -> 0 late)
    #   Dec 7 (Mon): absent (no punch, shift ended)
    #   Dec 8 (Tue): 10:00 UTC = 13:00 Baghdad (shift ends 16:30 -> not absent yet)
    # Totals for emp-1 current cycle:
    #   days_present = 3, days_absent = 2, late_days = 1
    #   late_minutes = 30, away_minutes = 10 -> billable 40 min
    #   minute_rate(900000, 08:30, 16:30) = (900000 / 30) / 480 = 62.5 IQD/min
    #   late_deduction = round(62.5 * 40, 2) = 2500.0
    #   absence_deduction(900000, 2) = 60000.0
    adjustments = [
        {
            "id": "adj-1",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "employee_name": "سارة محمد علي",
            "kind": "bonus",
            "amount": 50000,
            "reason": "مكافأة التزام",
            "date": "2026-12-02",
            "cycle_start": "2026-12-01",
            "cycle_end": "2026-12-31",
            "settled": False,
        },
        {
            "id": "adj-2",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "employee_name": "سارة محمد علي",
            "kind": "deduction",
            "amount": 15000,
            "reason": "سلفة نقدية",
            "date": "2026-12-05",
            "cycle_start": "2026-12-01",
            "cycle_end": "2026-12-31",
            "settled": False,
        },
        {
            "id": "adj-3",
            "tenant_id": "tenant-b",
            "employee_id": "emp-2",
            "employee_name": "علي حسن",
            "kind": "deduction",
            "amount": 25000,
            "reason": "خصم مؤسسة ب",
            "date": "2026-12-03",
            "cycle_start": "2026-11-10",
            "cycle_end": "2026-12-09",
            "settled": False,
        },
    ]
    attendance = [
        {
            "id": "att-1",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "date": "2026-12-01",
            "status": "present",
            "check_in": "09:00",
            "check_out": "16:30",
            "away_minutes": 10,
            "location_id": "loc-a1",
        },
        {
            "id": "att-2",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "date": "2026-12-02",
            "status": "present",
            "check_in": "08:30",
            "check_out": "16:30",
            "away_minutes": 0,
            "location_id": "loc-a1",
        },
        {
            "id": "att-3",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "date": "2026-12-06",
            "status": "present",
            "check_in": "08:35",
            "check_out": "16:30",
            "away_minutes": 0,
            "location_id": "loc-a1",
        },
        {
            "id": "att-b1",
            "tenant_id": "tenant-b",
            "employee_id": "emp-2",
            "date": "2026-12-02",
            "status": "present",
            "check_in": "09:30",
            "check_out": "17:00",
            "away_minutes": 0,
        },
    ]
    attendance_archive = [
        {
            "id": "arch-1",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "date": "2026-11-15",
            "status": "present",
            "check_in": "08:40",
            "check_out": "16:30",
            "away_minutes": 5,
            "location_id": "loc-a1",
        }
    ]
    leaves = [
        {
            "id": "lv-1",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "leave_type": "annual",
            "start_date": "2026-12-03",
            "end_date": "2026-12-03",
            "reason": "مراجعة عائلية",
            "status": "approved",
            "manager_note": "بالموافقة",
        },
        {
            "id": "lv-2",
            "tenant_id": "tenant-b",
            "employee_id": "emp-2",
            "leave_type": "sick",
            "start_date": "2026-12-04",
            "end_date": "2026-12-04",
            "reason": "إجازة مرضية",
            "status": "pending",
        },
    ]
    payroll = [
        {
            "id": "pay-prev-1",
            "tenant_id": "tenant-a",
            "employee_id": "emp-1",
            "cycle_start": "2026-11-01",
            "cycle_end": "2026-11-30",
            "status": "paid",
            "base_salary": 900000,
            "allowances": 150000,
            "deductions": 5000,
            "bonus_total": 30000,
            "adjustment_deductions": 10000,
            "late_minutes": 10,
            "away_minutes": 5,
            "late_deduction": 937.5,
            "absence_days": 1,
            "absence_deduction": 30000,
            "net": 1034062.5,
            "payment_approved_at": "2026-12-01T08:00:00+00:00",
            "received_at": "2026-12-01T10:00:00+00:00",
        }
    ]
    return {
        "adjustments": adjustments,
        "attendance": attendance,
        "attendance_archive": attendance_archive,
        "leaves": leaves,
        "payroll_items": payroll,
    }


def test_format_work_days_ar():
    assert format_work_days_ar(None) == "كل أيام الأسبوع"
    assert format_work_days_ar([0, 1, 2, 3, 4, 5, 6]) == "كل أيام الأسبوع"
    assert format_work_days_ar([5, 6, 0]) == "السبت، الأحد، الاثنين"


def test_build_xlsx_backup_contains_all_arabic_fields_payroll_attendance_and_rtl_sheets():
    employees = [_sample_employees()[0]]
    locations = [_sample_locations()[0]]
    hr = _sample_hr_history()
    raw = build_employees_backup_xlsx(
        employees,
        locations,
        adjustments=[a for a in hr["adjustments"] if a["employee_id"] == "emp-1"],
        attendance=[a for a in hr["attendance"] if a["employee_id"] == "emp-1"],
        attendance_archive=hr["attendance_archive"],
        leaves=[l for l in hr["leaves"] if l["employee_id"] == "emp-1"],
        payroll_items=hr["payroll_items"],
        workspace_label="شركة النور",
        exported_by="أحمد المدير (admin@org-a.com)",
        now=datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc),
    )

    wb = load_workbook(io.BytesIO(raw))
    assert wb.sheetnames == [
        "بيانات الموظفين",
        "الحوافز والخصومات",
        "تقرير الحضور والدورات",
        "سجل الحضور اليومي",
        "الإجازات",
        "مواقع العمل",
        "ملخص النسخة الاحتياطية",
    ]

    ws_emp = wb["بيانات الموظفين"]
    assert ws_emp.views.sheetView[0].rightToLeft is True
    headers = [ws_emp.cell(row=1, column=i).value for i in range(1, ws_emp.max_column + 1)]
    for col in (
        "الاسم الكامل",
        "المسمى الوظيفي",
        "الراتب الأساسي (د.ع)",
        "البدلات (د.ع)",
        "أيام الحضور",
        "أيام الغياب",
        "أيام التأخير",
        "دقائق التأخير",
        "خارج الموقع (دقيقة)",
        "الحوافز (د.ع)",
        "الخصومات الإدارية (د.ع)",
        "خصم التأخير وخارج الموقع (د.ع)",
        "خصم الغياب (د.ع)",
        "صافي الدورة (د.ع)",
        "أيام الدوام",
        "موقع العمل",
        "رمز الدخول",
    ):
        assert col in headers

    row_map = {
        headers[i - 1]: ws_emp.cell(row=2, column=i).value
        for i in range(1, len(headers) + 1)
    }
    assert row_map["الاسم الكامل"] == "سارة محمد علي"
    assert row_map["المسمى الوظيفي"] == "محاسبة"
    assert row_map["الراتب الأساسي (د.ع)"] == 900000
    assert row_map["البدلات (د.ع)"] == 150000
    assert row_map["إجمالي الراتب الثابت (د.ع)"] == 1050000
    assert row_map["أيام الحضور"] == 3
    assert row_map["أيام الغياب"] == 2
    assert row_map["أيام التأخير"] == 1
    assert row_map["دقائق التأخير"] == 30
    assert row_map["خارج الموقع (دقيقة)"] == 10
    assert row_map["الحوافز (د.ع)"] == 50000
    assert row_map["الخصومات الإدارية (د.ع)"] == 15000
    assert row_map["خصم التأخير وخارج الموقع (د.ع)"] == 2500
    assert row_map["خصم الغياب (د.ع)"] == 60000
    # 900000 + 150000 + 50000 - 15000 - 2500 - 60000 = 1022500
    assert row_map["صافي الدورة (د.ع)"] == 1022500
    assert row_map["موقع العمل"] == "مقر بغداد - المنصور"
    assert row_map["رمز الدخول"] == "MW-4821"

    ws_adj = wb["الحوافز والخصومات"]
    assert ws_adj.views.sheetView[0].rightToLeft is True
    adj_headers = [ws_adj.cell(row=1, column=i).value for i in range(1, ws_adj.max_column + 1)]
    adj_rows = [
        {adj_headers[c - 1]: ws_adj.cell(row=r, column=c).value for c in range(1, len(adj_headers) + 1)}
        for r in range(2, ws_adj.max_row + 1)
    ]
    assert len(adj_rows) == 2
    assert {r["النوع"]: r["المبلغ (د.ع)"] for r in adj_rows} == {"حافز": 50000, "خصم": 15000}
    assert {r["السبب"] for r in adj_rows} == {"مكافأة التزام", "سلفة نقدية"}

    ws_rep = wb["تقرير الحضور والدورات"]
    assert ws_rep.views.sheetView[0].rightToLeft is True
    rep_headers = [ws_rep.cell(row=1, column=i).value for i in range(1, ws_rep.max_column + 1)]
    rep_rows = [
        {rep_headers[c - 1]: ws_rep.cell(row=r, column=c).value for c in range(1, len(rep_headers) + 1)}
        for r in range(2, ws_rep.max_row + 1)
    ]
    # Current cycle (2026-12-01..2026-12-31) + previous paid cycle (2026-11-01..2026-11-30)
    assert len(rep_rows) == 2
    paid_row = next(r for r in rep_rows if r["حالة الراتب"] == "تم الدفع")
    assert paid_row["الاستقطاعات الثابتة (د.ع)"] == 5000
    assert paid_row["الحوافز (د.ع)"] == 30000
    assert paid_row["خصم الغياب (د.ع)"] == 30000
    assert paid_row["الصافي (د.ع)"] == 1034062.5

    ws_daily = wb["سجل الحضور اليومي"]
    assert ws_daily.views.sheetView[0].rightToLeft is True
    daily_headers = [ws_daily.cell(row=1, column=i).value for i in range(1, ws_daily.max_column + 1)]
    daily_rows = [
        {daily_headers[c - 1]: ws_daily.cell(row=r, column=c).value for c in range(1, len(daily_headers) + 1)}
        for r in range(2, ws_daily.max_row + 1)
    ]
    by_date = {r["التاريخ"]: r for r in daily_rows}
    assert by_date["2026-12-01"]["الحالة"] == "حاضر"
    assert by_date["2026-12-01"]["دقائق التأخير"] == 30
    assert by_date["2026-12-01"]["خارج الموقع (دقيقة)"] == 10
    assert by_date["2026-12-03"]["الحالة"] == "إجازة"
    assert by_date["2026-12-04"]["الحالة"] == "عطلة"
    assert by_date["2026-12-05"]["الحالة"] == "غائب"
    assert by_date["2026-11-15"]["نوع السجل"] == "مؤرشف"

    ws_lv = wb["الإجازات"]
    assert ws_lv.views.sheetView[0].rightToLeft is True
    assert ws_lv.cell(row=2, column=4).value == "2026-12-03"
    assert ws_lv.cell(row=2, column=7).value == "مقبولة"

    ws_loc = wb["مواقع العمل"]
    assert ws_loc.views.sheetView[0].rightToLeft is True
    assert ws_loc.cell(row=2, column=2).value == "مقر بغداد - المنصور"
    assert ws_loc.cell(row=2, column=6).value == 1

    ws_sum = wb["ملخص النسخة الاحتياطية"]
    assert ws_sum.views.sheetView[0].rightToLeft is True
    summary_dict = {
        ws_sum.cell(row=r, column=1).value: ws_sum.cell(row=r, column=2).value
        for r in range(2, ws_sum.max_row + 1)
    }
    assert summary_dict["الجهة / مساحة العمل"] == "شركة النور"
    assert summary_dict["إجمالي الموظفين"] == 1
    assert summary_dict["إجمالي الرواتب الأساسية (د.ع)"] == 900000
    assert summary_dict["إجمالي الحوافز للدورة الحالية (د.ع)"] == 50000
    assert summary_dict["إجمالي الخصومات الإدارية للدورة الحالية (د.ع)"] == 15000
    assert summary_dict["إجمالي خصومات التأخير وخارج الموقع (د.ع)"] == 2500
    assert summary_dict["إجمالي خصومات الغياب (د.ع)"] == 60000
    assert summary_dict["إجمالي صافي الرواتب للدورة الحالية (د.ع)"] == 1022500
    assert summary_dict["عدد بنود الحوافز والخصومات"] == 2
    assert summary_dict["عدد طلبات الإجازات"] == 1


def test_build_csv_and_json_preserve_arabic_and_exclude_secrets():
    employees = _sample_employees()
    locations = _sample_locations()
    hr = _sample_hr_history()
    now = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)

    csv_bytes = build_employees_backup_csv(
        employees,
        locations,
        adjustments=hr["adjustments"],
        attendance=hr["attendance"],
        attendance_archive=hr["attendance_archive"],
        leaves=hr["leaves"],
        payroll_items=hr["payroll_items"],
        now=now,
    )
    assert csv_bytes.startswith(b"\xef\xbb\xbf")
    csv_text = csv_bytes.decode("utf-8-sig")
    assert "سارة محمد علي" in csv_text
    assert "MW-4821" in csv_text
    assert "الحوافز (د.ع)" in csv_text
    assert "خصم التأخير وخارج الموقع (د.ع)" in csv_text
    assert "خصم الغياب (د.ع)" in csv_text
    assert "'=SUM(1,1)" in csv_text
    assert "SECRET_HASH" not in csv_text
    assert "HUGEBASESECRET" not in csv_text

    json_bytes = build_employees_backup_json(
        employees,
        locations,
        adjustments=hr["adjustments"],
        attendance=hr["attendance"],
        attendance_archive=hr["attendance_archive"],
        leaves=hr["leaves"],
        payroll_items=hr["payroll_items"],
        workspace_label="جميع المؤسسات",
        exported_by="المدير الرئيسي",
        now=now,
    )
    parsed = json.loads(json_bytes.decode("utf-8"))
    assert parsed["summary"]["total_employees"] == 2
    assert parsed["summary"]["total_bonuses"] == 50000
    assert parsed["summary"]["total_adjustment_deductions"] == 40000
    assert parsed["employees"][0]["location_name"] == "مقر بغداد - المنصور"
    assert parsed["employees"][0]["late_deduction"] == 2500
    assert parsed["employees"][0]["absence_deduction"] == 60000
    assert len(parsed["adjustments"]) == 3
    assert len(parsed["attendance_reports"]) >= 3
    assert len(parsed["daily_attendance"]) >= 5
    assert len(parsed["leaves"]) == 2
    assert "password_hash" not in parsed["employees"][0]
    assert "photo_data" not in parsed["employees"][0]


@pytest.mark.asyncio
async def test_backup_routes_enforce_tenant_isolation_and_read_only(monkeypatch):
    hr = _sample_hr_history()
    employees_col = _MemCollection(_sample_employees())
    locations_col = _MemCollection(_sample_locations())
    adjustments_col = _MemCollection(hr["adjustments"])
    attendance_col = _MemCollection(hr["attendance"])
    archive_col = _MemCollection(hr["attendance_archive"])
    leaves_col = _MemCollection(hr["leaves"])
    payroll_col = _MemCollection(hr["payroll_items"])
    users_col = _MemCollection(
        [
            {
                "id": "mgr-a",
                "tenant_id": "tenant-a",
                "role": "manager",
                "is_super_admin": False,
                "name": "مدير أ",
                "email": "a@example.com",
                "organization": "مؤسسة أ",
            },
            {
                "id": "mgr-b",
                "tenant_id": "tenant-b",
                "role": "manager",
                "is_super_admin": False,
                "name": "مدير ب",
                "email": "b@example.com",
                "organization": "مؤسسة ب",
            },
        ]
    )

    class _MemDb(dict):
        def __getattr__(self, item):
            return self[item]

    raw = _MemDb(
        employees=employees_col,
        locations=locations_col,
        adjustments=adjustments_col,
        attendance=attendance_col,
        attendance_archive=archive_col,
        leaves=leaves_col,
        payroll=payroll_col,
        users=users_col,
    )
    scoped = TenantScopedDatabase(raw)

    monkeypatch.setattr(employees_router, "db", scoped)
    monkeypatch.setattr(employees_router, "raw_db", raw)
    monkeypatch.setattr(admin_managers_router, "db", scoped)
    monkeypatch.setattr(admin_managers_router, "raw_db", raw)

    # Organization manager A gets ONLY tenant-a employees, adjustments, leaves & reports
    principal_a = Principal(
        role="manager",
        email="a@example.com",
        name="مدير أ",
        user_id="mgr-a",
        tenant_id="tenant-a",
        is_super_admin=False,
    )
    with tenant_scope("tenant-a"):
        resp_a = await employees_router.export_employees_backup(format="json", principal=principal_a)
    data_a = json.loads(resp_a.body.decode("utf-8"))
    assert len(data_a["employees"]) == 1
    assert data_a["employees"][0]["id"] == "emp-1"
    assert data_a["workspace"] == "مؤسسة أ"
    assert {adj["id"] for adj in data_a["adjustments"]} == {"adj-1", "adj-2"}
    assert {lv["id"] for lv in data_a["leaves"]} == {"lv-1"}
    assert all(rep["employee_id"] == "emp-1" for rep in data_a["attendance_reports"])

    # Primary super admin exports ALL organizations on /admin/managers/employees-backup
    super_principal = Principal(
        role="manager",
        email="super@example.com",
        name="المدير الأساسي",
        user_id="super-1",
        tenant_id="main-workspace",
        is_super_admin=True,
    )
    resp_all = await admin_managers_router.export_all_organizations_employees_backup(
        format="json", principal=super_principal
    )
    data_all = json.loads(resp_all.body.decode("utf-8"))
    assert len(data_all["employees"]) == 2
    assert {e["organization"] for e in data_all["employees"]} == {"مؤسسة أ", "مؤسسة ب"}
    assert {adj["id"] for adj in data_all["adjustments"]} == {"adj-1", "adj-2", "adj-3"}
    assert {lv["id"] for lv in data_all["leaves"]} == {"lv-1", "lv-2"}

    # Primary super admin exports ONE specific organization
    resp_b = await admin_managers_router.export_manager_organization_employees_backup(
        manager_id="mgr-b", format="json", principal=super_principal
    )
    data_b = json.loads(resp_b.body.decode("utf-8"))
    assert len(data_b["employees"]) == 1
    assert data_b["employees"][0]["id"] == "emp-2"
    assert {adj["id"] for adj in data_b["adjustments"]} == {"adj-3"}
    assert {lv["id"] for lv in data_b["leaves"]} == {"lv-2"}

    # Partial DB without optional collections does not raise KeyError/AttributeError
    partial_raw = _MemDb(employees=employees_col, locations=locations_col, users=users_col)
    partial_scoped = TenantScopedDatabase(partial_raw)
    monkeypatch.setattr(employees_router, "db", partial_scoped)
    monkeypatch.setattr(employees_router, "raw_db", partial_raw)
    with tenant_scope("tenant-a"):
        resp_partial = await employees_router.export_employees_backup(format="json", principal=principal_a)
    assert len(json.loads(resp_partial.body.decode("utf-8"))["employees"]) == 1

    # Zero database mutations occurred
    for col in (
        employees_col,
        locations_col,
        adjustments_col,
        attendance_col,
        archive_col,
        leaves_col,
        payroll_col,
        users_col,
    ):
        assert col.writes == 0


def test_backup_router_dependencies_restrict_to_managers_and_super_admin():
    router_deps = [dep.dependency.__name__ for dep in employees_router.router.dependencies]
    assert "require_manager" in router_deps

    admin_deps = [dep.dependency.__name__ for dep in admin_managers_router.router.dependencies]
    assert "require_super_admin" in admin_deps

    paths = [route.path for route in employees_router.router.routes]
    assert paths.index("/employees/backup") < paths.index("/employees/{employee_id}")
