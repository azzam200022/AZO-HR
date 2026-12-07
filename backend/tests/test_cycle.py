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
