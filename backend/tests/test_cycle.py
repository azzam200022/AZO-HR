import pytest

from lib.cycle import employee_pay_cycles, report_cycle_bounds, resolve_cycle_bounds
from lib.adjustments import cycle_adjustment_query


def test_current_and_previous_pay_cycles_use_employee_cycle_anchor():
    employee = {"hire_date": "2024-05-15", "payroll_cycle_start": "2024-09-20"}

    assert report_cycle_bounds(employee, "current", "2026-11-14") == (
        "2026-10-20",
        "2026-11-19",
    )
    assert report_cycle_bounds(employee, "previous", "2026-11-14") == (
        "2026-09-20",
        "2026-10-19",
    )


def test_previous_pay_cycle_handles_end_of_month_anchor():
    employee = {"hire_date": "2024-01-31"}

    assert report_cycle_bounds(employee, "current", "2024-03-15") == (
        "2024-02-29",
        "2024-03-30",
    )
    assert report_cycle_bounds(employee, "previous", "2024-03-15") == (
        "2024-01-31",
        "2024-02-28",
    )


def test_previous_pay_cycle_does_not_go_before_hire_date():
    employee = {"hire_date": "2026-11-10"}

    current = report_cycle_bounds(employee, "current", "2026-11-14")
    previous = report_cycle_bounds(employee, "previous", "2026-11-14")

    assert previous == current


def test_cycle_adjustment_query_uses_saved_cycle_and_legacy_date_fallback():
    query = cycle_adjustment_query("emp-1", "2026-10-20", "2026-11-19")

    assert query["employee_id"] == "emp-1"
    assert query["$or"][0] == {"cycle_start": "2026-10-20"}
    assert query["$or"][1] == {
        "cycle_start": {"$in": ["", None]},
        "date": {"$gte": "2026-10-20", "$lte": "2026-11-19"},
    }


def test_employee_pay_cycles_lists_cycles_newest_first_until_anchor():
    employee = {"hire_date": "2024-05-15", "payroll_cycle_start": "2026-09-20"}
    assert employee_pay_cycles(employee, "2026-11-14", limit=12) == [
        ("2026-10-20", "2026-11-19"),
        ("2026-09-20", "2026-10-19"),
    ]


def test_resolve_cycle_bounds_selects_any_of_last_six_previous_cycles():
    employee = {"hire_date": "2024-01-20", "payroll_cycle_start": "2024-01-20"}
    cycles = employee_pay_cycles(employee, "2026-11-14", limit=7)
    assert len(cycles) == 7  # current + 6 previous cycles
    # Oldest of the last 6 previous cycles (6th previous cycle)
    assert cycles[-1] == ("2026-04-20", "2026-05-19")
    assert resolve_cycle_bounds(employee, cycle_start="2026-04-20", on="2026-11-14") == (
        "2026-04-20",
        "2026-05-19",
    )


def test_resolve_cycle_bounds_rejects_invalid_cycle_start():
    employee = {"hire_date": "2026-09-20", "payroll_cycle_start": "2026-09-20"}
    with pytest.raises(ValueError):
        resolve_cycle_bounds(employee, cycle_start="2026-08-20", on="2026-11-14")


@pytest.mark.asyncio
async def test_cycles_endpoints_return_current_plus_last_six_previous_cycles(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "cycle_list_test")

    from lib.auth import Principal
    from routers import employees as employees_router
    from routers import me as me_router

    employee = {
        "id": "emp-1",
        "name": "أحمد",
        "hire_date": "2025-01-15",
        "payroll_cycle_start": "2025-01-15",
        "status": "active",
        "created_at": "2025-10-01T00:00:00Z",
    }

    class _EmployeesCol:
        async def find_one(self, query):
            if query.get("id") == "emp-1":
                return dict(employee)
            return None

    class _FakeDb:
        employees = _EmployeesCol()

    monkeypatch.setattr(employees_router, "db", _FakeDb())
    monkeypatch.setattr(employees_router, "today_iso", lambda: "2026-11-20")
    monkeypatch.setattr(me_router, "db", _FakeDb())
    monkeypatch.setattr(me_router, "today_iso", lambda: "2026-11-20")

    mgr_cycles = await employees_router.employee_cycles("emp-1")
    me_cycles = await me_router.my_cycles(principal=Principal(role="employee", employee_id="emp-1"))

    assert len(mgr_cycles) == 7
    assert mgr_cycles == me_cycles
    assert mgr_cycles[0].is_current is True
    assert mgr_cycles[0].cycle_start == "2026-11-15"
    previous = [c for c in mgr_cycles if not c.is_current]
    assert len(previous) == 6
    assert [c.cycle_start for c in previous] == [
        "2026-10-15",
        "2026-09-15",
        "2026-08-15",
        "2026-07-15",
        "2026-06-15",
        "2026-05-15",
    ]

@pytest.mark.asyncio
async def test_build_report_scopes_to_selected_cycle_and_supports_stored_payroll_cycle(monkeypatch):
    from lib import payroll_rules as pr_lib
    from lib import reports as reports_lib

    employee = {
        "id": "emp-stored",
        "name": "سالم",
        "job_title": "محاسب",
        "hire_date": "2025-10-01",
        "payroll_cycle_start": "2026-06-01",
        "shift_start": "09:00",
        "shift_end": "17:00",
        "grace_minutes": 10,
        "work_days": [0, 1, 2, 3, 4, 5, 6],
        "base_salary": 900000,
        "allowances": 0,
        "monthly_leave_quota": 2,
        "status": "active",
        "created_at": "2026-01-01T00:00:00Z",
    }

    class _FakeCursor:
        def __init__(self, docs):
            self._docs = docs

        def sort(self, *_args, **_kwargs):
            return self

        async def to_list(self, _limit):
            return list(self._docs)

    class _Col:
        def __init__(self, docs):
            self._docs = docs

        async def find_one(self, query):
            for doc in self._docs:
                if all(doc.get(k) == v for k, v in query.items()):
                    return dict(doc)
            return None

        def find(self, query):
            matched = []
            for doc in self._docs:
                ok = True
                for k, v in query.items():
                    if k == "date" and isinstance(v, dict):
                        val = doc.get("date", "")
                        if "$gte" in v and val < v["$gte"]:
                            ok = False
                        if "$lte" in v and val > v["$lte"]:
                            ok = False
                    elif isinstance(v, dict) and "$in" in v:
                        if doc.get(k) not in v["$in"]:
                            ok = False
                    elif doc.get(k) != v:
                        ok = False
                if ok:
                    matched.append(dict(doc))
            return _FakeCursor(matched)

    attendance_docs = [
        {"employee_id": "emp-stored", "date": "2025-12-05", "status": "present", "check_in": "09:00", "check_out": "17:00", "away_minutes": 0},
        {"employee_id": "emp-stored", "date": "2026-06-05", "status": "present", "check_in": "09:00", "check_out": "17:00", "away_minutes": 0},
    ]

    class _FakeDb:
        payroll = _Col([{"employee_id": "emp-stored", "cycle_start": "2025-12-01", "cycle_end": "2025-12-31"}])
        attendance = _Col(attendance_docs)
        attendance_archive = _Col([])
        leaves = _Col([])
        locations = _Col([])

    fake_db = _FakeDb()
    monkeypatch.setattr(reports_lib, "db", fake_db)
    monkeypatch.setattr(reports_lib, "today_iso", lambda: "2026-06-15")
    monkeypatch.setattr(reports_lib, "now_time", lambda: "12:00")

    import lib.db as lib_db
    monkeypatch.setattr(lib_db, "db", fake_db)
    monkeypatch.setattr(pr_lib, "today_iso", lambda: "2026-06-15")

    report = await reports_lib.build_report(employee, cycle_start="2025-12-01")
    assert report.attendance.cycle_start == "2025-12-01"
    assert report.attendance.cycle_end == "2025-12-31"
    assert all(r.date.startswith("2025-12-") for r in report.attendance.records)
    assert report.attendance.days_present == 1
