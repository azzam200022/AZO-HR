import io
import json
import os
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from openpyxl import load_workbook

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "employee_backup_test")

from fastapi import HTTPException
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
            "base_salary": 850000,
            "allowances": 150000,
            "shift_start": "08:30",
            "shift_end": "16:30",
            "grace_minutes": 15,
            "work_days": [5, 6, 0, 1, 2, 3],
            "location_id": "loc-a1",
            "access_code": "MW-4821",
            "can_login": True,
            "status": "active",
            "hire_date": "2025-02-01",
            "payroll_cycle_start": "2026-04-01",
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


def test_format_work_days_ar():
    assert format_work_days_ar(None) == "كل أيام الأسبوع"
    assert format_work_days_ar([0, 1, 2, 3, 4, 5, 6]) == "كل أيام الأسبوع"
    assert format_work_days_ar([5, 6, 0]) == "السبت، الأحد، الاثنين"


def test_build_xlsx_backup_contains_all_arabic_fields_and_rtl_sheets():
    employees = [_sample_employees()[0]]
    locations = [_sample_locations()[0]]
    raw = build_employees_backup_xlsx(
        employees,
        locations,
        workspace_label="شركة النور",
        exported_by="أحمد المدير (admin@org-a.com)",
        now=datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc),
    )

    wb = load_workbook(io.BytesIO(raw))
    assert wb.sheetnames == ["بيانات الموظفين", "مواقع العمل", "ملخص النسخة الاحتياطية"]

    ws_emp = wb["بيانات الموظفين"]
    assert ws_emp.views.sheetView[0].rightToLeft is True
    headers = [ws_emp.cell(row=1, column=i).value for i in range(1, ws_emp.max_column + 1)]
    assert "الاسم الكامل" in headers
    assert "المسمى الوظيفي" in headers
    assert "الراتب الأساسي (د.ع)" in headers
    assert "البدلات (د.ع)" in headers
    assert "أيام الدوام" in headers
    assert "موقع العمل" in headers
    assert "رمز الدخول" in headers

    row_map = {
        headers[i - 1]: ws_emp.cell(row=2, column=i).value
        for i in range(1, len(headers) + 1)
    }
    assert row_map["الاسم الكامل"] == "سارة محمد علي"
    assert row_map["المسمى الوظيفي"] == "محاسبة"
    assert row_map["الراتب الأساسي (د.ع)"] == 850000
    assert row_map["البدلات (د.ع)"] == 150000
    assert row_map["إجمالي الراتب الثابت (د.ع)"] == 1000000
    assert row_map["بداية الدوام"] == "08:30"
    assert row_map["نهاية الدوام"] == "16:30"
    assert row_map["أيام الدوام"] == "السبت، الأحد، الاثنين، الثلاثاء، الأربعاء، الخميس"
    assert row_map["موقع العمل"] == "مقر بغداد - المنصور"
    assert row_map["رمز الدخول"] == "MW-4821"
    assert row_map["رقم الهاتف"] == "+9647701234567"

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
    assert summary_dict["إجمالي الرواتب الأساسية (د.ع)"] == 850000


def test_build_csv_and_json_preserve_arabic_and_exclude_secrets():
    employees = _sample_employees()
    locations = _sample_locations()

    csv_bytes = build_employees_backup_csv(employees, locations)
    assert csv_bytes.startswith(b"\xef\xbb\xbf")
    csv_text = csv_bytes.decode("utf-8-sig")
    assert "سارة محمد علي" in csv_text
    assert "MW-4821" in csv_text
    assert "'=SUM(1,1)" in csv_text
    assert "SECRET_HASH" not in csv_text
    assert "HUGEBASESECRET" not in csv_text

    json_bytes = build_employees_backup_json(
        employees,
        locations,
        workspace_label="جميع المؤسسات",
        exported_by="المدير الرئيسي",
    )
    parsed = json.loads(json_bytes.decode("utf-8"))
    assert parsed["summary"]["total_employees"] == 2
    assert parsed["employees"][0]["location_name"] == "مقر بغداد - المنصور"
    assert "password_hash" not in parsed["employees"][0]
    assert "photo_data" not in parsed["employees"][0]


@pytest.mark.asyncio
async def test_backup_routes_enforce_tenant_isolation_and_read_only(monkeypatch):
    employees_col = _MemCollection(_sample_employees())
    locations_col = _MemCollection(_sample_locations())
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

    raw = _MemDb(employees=employees_col, locations=locations_col, users=users_col)
    scoped = TenantScopedDatabase(raw)

    monkeypatch.setattr(employees_router, "db", scoped)
    monkeypatch.setattr(employees_router, "raw_db", raw)
    monkeypatch.setattr(admin_managers_router, "db", scoped)
    monkeypatch.setattr(admin_managers_router, "raw_db", raw)

    # Organization manager A gets ONLY tenant-a employees, never tenant-b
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

    # Primary super admin exports ONE specific organization
    resp_b = await admin_managers_router.export_manager_organization_employees_backup(
        manager_id="mgr-b", format="json", principal=super_principal
    )
    data_b = json.loads(resp_b.body.decode("utf-8"))
    assert len(data_b["employees"]) == 1
    assert data_b["employees"][0]["id"] == "emp-2"

    # Zero database mutations occurred
    assert employees_col.writes == 0
    assert locations_col.writes == 0
    assert users_col.writes == 0


def test_backup_router_dependencies_restrict_to_managers_and_super_admin():
    # employees router enforces require_manager for all routes including /backup
    router_deps = [dep.dependency.__name__ for dep in employees_router.router.dependencies]
    assert "require_manager" in router_deps

    # admin_managers router enforces require_super_admin
    admin_deps = [dep.dependency.__name__ for dep in admin_managers_router.router.dependencies]
    assert "require_super_admin" in admin_deps

    # Route order check: /employees/backup must precede /employees/{employee_id}
    paths = [route.path for route in employees_router.router.routes]
    assert paths.index("/employees/backup") < paths.index("/employees/{employee_id}")
