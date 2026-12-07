from datetime import datetime, timezone

import pytest


class _FakeCursor:
    def __init__(self, docs):
        self.docs = list(docs)

    def sort(self, field, direction=1):
        reverse = direction == -1
        self.docs.sort(key=lambda d: d.get(field, ""), reverse=reverse)
        return self

    async def to_list(self, limit):
        return [dict(d) for d in self.docs[:limit]]


class _FakeCollection:
    def __init__(self, docs=()):
        self.docs = [dict(d) for d in docs]

    def _matches(self, doc, query):
        for key, value in (query or {}).items():
            if isinstance(value, dict):
                v = doc.get(key)
                if "$gte" in value and (v is None or v < value["$gte"]):
                    return False
                if "$lte" in value and (v is None or v > value["$lte"]):
                    return False
                if "$in" in value and v not in value["$in"]:
                    return False
            elif doc.get(key) != value:
                return False
        return True

    def find(self, query=None, *_args, **_kwargs):
        return _FakeCursor([d for d in self.docs if self._matches(d, query or {})])

    async def count_documents(self, query=None):
        return sum(1 for d in self.docs if self._matches(d, query or {}))


class _FakeDB:
    def __init__(self, employees=(), attendance=(), leaves=(), payroll=()):
        self.employees = _FakeCollection(employees)
        self.attendance = _FakeCollection(attendance)
        self.attendance_archive = _FakeCollection([])
        self.leaves = _FakeCollection(leaves)
        self.payroll = _FakeCollection(payroll)


@pytest.mark.asyncio
async def test_dashboard_includes_absence_statistics(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "dashboard_test")

    from lib import db as db_mod
    from lib import discipline as discipline_mod
    from lib import payroll_rules as payroll_rules_mod
    from routers import dashboard as dashboard_mod

    # 2026-11-01..2026-11-05 (Sun..Thu -> all 5 are default workdays [0,1,2,3,6])
    today = "2026-11-05"
    monkeypatch.setattr(dashboard_mod, "today_iso", lambda: today)
    monkeypatch.setattr(dashboard_mod, "now_time", lambda: "18:00")
    monkeypatch.setattr(dashboard_mod, "current_month", lambda: "2026-11")
    monkeypatch.setattr(
        dashboard_mod,
        "past_days",
        lambda n: ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"],
    )
    monkeypatch.setattr(discipline_mod, "today_iso", lambda: today)
    monkeypatch.setattr(payroll_rules_mod, "today_iso", lambda: today)
    monkeypatch.setattr(payroll_rules_mod, "now_time", lambda: "18:00")

    employees = [
        {
            "id": "emp-present",
            "name": "سارة",
            "job_title": "محاسبة",
            "status": "active",
            "hire_date": "2026-11-01",
            "payroll_cycle_start": "2026-11-01",
            "shift_start": "08:00",
            "shift_end": "16:00",
            "grace_minutes": 0,
            "base_salary": 900000,
        },
        {
            "id": "emp-on-leave-today",
            "name": "نور",
            "job_title": "منسقة",
            "status": "active",
            "hire_date": "2026-11-01",
            "payroll_cycle_start": "2026-11-01",
            "shift_start": "08:00",
            "shift_end": "16:00",
            "grace_minutes": 0,
            "base_salary": 900000,
        },
        {
            "id": "emp-absent-two-days",
            "name": "علي",
            "job_title": "مشرف",
            "status": "active",
            "hire_date": "2026-11-01",
            "payroll_cycle_start": "2026-11-01",
            "shift_start": "08:00",
            "shift_end": "16:00",
            "grace_minutes": 0,
            "base_salary": 900000,
        },
    ]

    workdays = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]
    attendance = [
        {"id": f"p-{i}", "employee_id": "emp-present", "date": d, "check_in": "08:00", "check_out": "16:00"}
        for i, d in enumerate(workdays)
    ] + [
        {"id": f"l-{i}", "employee_id": "emp-on-leave-today", "date": d, "check_in": "08:00", "check_out": "16:00"}
        for i, d in enumerate(workdays[:4])
    ] + [
        {"id": f"a-{i}", "employee_id": "emp-absent-two-days", "date": d, "check_in": "08:00", "check_out": "16:00"}
        for i, d in enumerate(workdays[:3])
    ]
    leaves = [
        {
            "id": "leave-approved-today",
            "employee_id": "emp-on-leave-today",
            "leave_type": "annual",
            "start_date": "2026-11-05",
            "end_date": "2026-11-05",
            "status": "approved",
            "created_at": datetime(2026, 11, 5, 6, 0, tzinfo=timezone.utc),
        }
    ]

    fake = _FakeDB(employees=employees, attendance=attendance, leaves=leaves)
    monkeypatch.setattr(dashboard_mod, "db", fake)
    monkeypatch.setattr(discipline_mod, "db", fake)
    monkeypatch.setattr(db_mod, "db", fake)

    stats = await dashboard_mod.dashboard()
    assert stats.present_today == 1
    assert stats.absent_today == 1  # only علي (نور has approved leave today)
    assert stats.absent_days_month == 2
    assert stats.absent_employees_month == 1
    assert stats.absence_deduction_month == 60000.0
    assert [(e.employee_id, e.absent_days, e.absence_deduction) for e in stats.top_absent_employees] == [
        ("emp-absent-two-days", 2, 60000.0)
    ]
