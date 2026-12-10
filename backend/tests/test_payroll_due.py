from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from lib.payroll_due import (
    due_tomorrow_cycle,
    employee_due_status,
    run_payroll_due_reminder_cycle,
)


class _Cursor:
    def __init__(self, docs):
        self.docs = list(docs)

    async def to_list(self, _limit=None):
        return deepcopy(self.docs)


class _Collection:
    def __init__(self, docs=()):
        self.docs = [deepcopy(d) for d in docs]

    @staticmethod
    def _matches(doc, query):
        for key, expected in (query or {}).items():
            if doc.get(key) != expected:
                return False
        return True

    def find(self, query=None):
        return _Cursor([d for d in self.docs if self._matches(d, query)])

    async def find_one(self, query):
        for doc in self.docs:
            if self._matches(doc, query):
                return deepcopy(doc)
        return None

    async def update_one(self, query, update, upsert=False):
        for doc in self.docs:
            if self._matches(doc, query):
                return SimpleNamespace(upserted_id=None)
        if not upsert:
            return SimpleNamespace(upserted_id=None)
        doc = deepcopy(update["$setOnInsert"])
        self.docs.append(doc)
        return SimpleNamespace(upserted_id=doc["id"])


def test_due_tomorrow_cycle_matches_cycle_ending_today_unless_settled():
    emp = {
        "id": "emp-1",
        "name": "سارة محمد",
        "status": "active",
        "hire_date": "2026-10-11",
        "payroll_cycle_start": "2026-10-11",
    }
    # Cycle is 2026-11-11 .. 2026-12-10 -> payday is 2026-12-11 (tomorrow on 2026-12-10)
    assert due_tomorrow_cycle(emp, [], today="2026-12-10") == {
        "cycle_start": "2026-11-11",
        "cycle_end": "2026-12-10",
        "due_date": "2026-12-11",
    }
    # Draft payslip still triggers reminder
    assert due_tomorrow_cycle(
        emp,
        [{"cycle_start": "2026-11-11", "status": "draft"}],
        today="2026-12-10",
    ) is not None
    # Paid or pending_receipt skips reminder
    assert (
        due_tomorrow_cycle(
            emp,
            [{"cycle_start": "2026-11-11", "status": "paid"}],
            today="2026-12-10",
        )
        is None
    )
    assert (
        due_tomorrow_cycle(
            emp,
            [{"cycle_start": "2026-11-11", "status": "pending_receipt"}],
            today="2026-12-10",
        )
        is None
    )
    # Different day or inactive employee does not trigger
    assert due_tomorrow_cycle(emp, [], today="2026-12-09") is None
    assert due_tomorrow_cycle({**emp, "status": "inactive"}, [], today="2026-12-10") is None


@pytest.mark.asyncio
async def test_notify_manager_payroll_due_tomorrow_deduplicates_per_cycle(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "payroll_due_test")
    from lib import notify

    notifications = _Collection()
    send = AsyncMock()
    monkeypatch.setattr(notify, "db", SimpleNamespace(notifications=notifications))
    monkeypatch.setattr(notify, "send_notification", send)
    monkeypatch.setattr(notify, "today_iso", lambda: "2026-12-10")
    monkeypatch.setattr(notify, "now_time", lambda: "09:00")

    employee = {"id": "emp-1", "name": "أحمد كريم"}
    first = await notify.notify_manager_payroll_due_tomorrow(
        employee,
        cycle_start="2026-11-11",
        cycle_end="2026-12-10",
        due_date="2026-12-11",
    )
    second = await notify.notify_manager_payroll_due_tomorrow(
        employee,
        cycle_start="2026-11-11",
        cycle_end="2026-12-10",
        due_date="2026-12-11",
    )

    assert first is True
    assert second is False
    assert len(notifications.docs) == 1
    saved = notifications.docs[0]
    assert saved["id"] == "payroll-due-tomorrow:emp-1:2026-11-11"
    assert saved["audience"] == "manager"
    assert saved["kind"] == "payroll"
    assert "أحمد كريم" in saved["message"]
    assert "يستحق غداً راتب" in saved["message"]
    assert "2026-12-11" in saved["message"]
    send.assert_awaited_once_with(saved)


@pytest.mark.asyncio
async def test_run_payroll_due_reminder_cycle_notifies_only_due_tomorrow():
    employees = [
        {
            "id": "due-tomorrow",
            "name": "سارة علي",
            "status": "active",
            "hire_date": "2026-10-11",
            "payroll_cycle_start": "2026-10-11",
        },
        {
            "id": "already-paid",
            "name": "زيد حسن",
            "status": "active",
            "hire_date": "2026-10-11",
            "payroll_cycle_start": "2026-10-11",
        },
        {
            "id": "not-tomorrow",
            "name": "نور الدين",
            "status": "active",
            "hire_date": "2026-10-20",
            "payroll_cycle_start": "2026-10-20",
        },
    ]
    database = SimpleNamespace(
        employees=_Collection(employees),
        payroll=_Collection(
            [{"employee_id": "already-paid", "cycle_start": "2026-11-11", "status": "paid"}]
        ),
    )
    sender = AsyncMock()
    count = await run_payroll_due_reminder_cycle(
        today="2026-12-10",
        database=database,
        reminder_sender=sender,
    )

    assert count == 1
    sender.assert_awaited_once_with(
        employee=employees[0],
        cycle_start="2026-11-11",
        cycle_end="2026-12-10",
        due_date="2026-12-11",
    )


def test_employee_due_status_computes_overdue_days_and_avoids_ancient_unsettled_history():
    # Employee hired years ago with no payroll records only flags most recent completed cycle
    veteran = {
        "id": "vet-1",
        "name": "خالد",
        "status": "active",
        "hire_date": "2024-01-05",
    }
    vet_due = employee_due_status(veteran, [], today="2026-12-10")
    assert vet_due["due_status"] == "overdue"
    assert vet_due["cycle_start"] == "2026-11-05"
    assert vet_due["due_date"] == "2026-12-05"
    assert vet_due["overdue_days"] == 5

    # Employee with an earlier settled cycle and TWO missed cycles picks the oldest missed cycle
    missed_two = {
        "id": "emp-2",
        "name": "مرتضى",
        "status": "active",
        "hire_date": "2026-08-01",
    }
    due_two = employee_due_status(
        missed_two,
        [{"employee_id": "emp-2", "cycle_start": "2026-09-01", "status": "paid"}],
        today="2026-12-10",
    )
    assert due_two["due_status"] == "overdue"
    assert due_two["cycle_start"] == "2026-10-01"
    assert due_two["due_date"] == "2026-11-01"
    assert due_two["overdue_days"] == 39


@pytest.mark.asyncio
async def test_payroll_router_sorts_most_overdue_first_and_due_overview_matches(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "payroll_due_router_test")
    from routers import payroll as payroll_router

    employees = [
        {
            "id": "emp-upcoming",
            "name": "د. قادم",
            "job_title": "موظف",
            "status": "active",
            "hire_date": "2026-11-20",
            "payroll_cycle_start": "2026-11-20",
            "base_salary": 2_000_000,
        },
        {
            "id": "emp-paid",
            "name": "هـ. مدفوع",
            "job_title": "موظف",
            "status": "active",
            "hire_date": "2026-10-02",
            "payroll_cycle_start": "2026-10-02",
            "base_salary": 1_500_000,
        },
        {
            "id": "emp-due-today",
            "name": "ج. مستحق اليوم",
            "job_title": "موظف",
            "status": "active",
            "hire_date": "2026-10-10",
            "payroll_cycle_start": "2026-10-10",
            "base_salary": 800_000,
        },
        {
            "id": "emp-overdue-5",
            "name": "ب. متأخر 5",
            "job_title": "موظف",
            "status": "active",
            "hire_date": "2026-10-05",
            "payroll_cycle_start": "2026-10-05",
            "base_salary": 700_000,
        },
        {
            "id": "emp-overdue-9",
            "name": "أ. متأخر 9",
            "job_title": "موظف",
            "status": "active",
            "hire_date": "2026-10-01",
            "payroll_cycle_start": "2026-10-01",
            "base_salary": 600_000,
        },
    ]
    payroll_docs = [
        # Current 2026-12 drafts (note highest net is emp-upcoming, lowest net is emp-overdue-9!)
        {
            "id": "p-upcoming",
            "employee_id": "emp-upcoming",
            "month": "2026-11",
            "cycle_start": "2026-11-20",
            "cycle_end": "2026-12-19",
            "net": 2_000_000,
            "status": "draft",
        },
        {
            "id": "p-paid-prev",
            "employee_id": "emp-paid",
            "month": "2026-11",
            "cycle_start": "2026-11-02",
            "cycle_end": "2026-12-01",
            "net": 1_500_000,
            "status": "paid",
        },
        {
            "id": "p-paid-cur",
            "employee_id": "emp-paid",
            "month": "2026-12",
            "cycle_start": "2026-12-02",
            "cycle_end": "2027-01-01",
            "net": 1_500_000,
            "status": "paid",
        },
        {
            "id": "p-today-cur",
            "employee_id": "emp-due-today",
            "month": "2026-12",
            "cycle_start": "2026-12-10",
            "cycle_end": "2027-01-09",
            "net": 800_000,
            "status": "draft",
        },
        {
            "id": "p-over5-cur",
            "employee_id": "emp-overdue-5",
            "month": "2026-12",
            "cycle_start": "2026-12-05",
            "cycle_end": "2027-01-04",
            "net": 700_000,
            "status": "draft",
        },
        {
            "id": "p-over9-cur",
            "employee_id": "emp-overdue-9",
            "month": "2026-12",
            "cycle_start": "2026-12-01",
            "cycle_end": "2026-12-31",
            "net": 600_000,
            "status": "draft",
        },
    ]

    fake = SimpleNamespace(
        employees=_Collection(employees),
        payroll=_Collection(payroll_docs),
    )
    monkeypatch.setattr(payroll_router, "db", fake)
    monkeypatch.setattr(payroll_router, "today_iso", lambda: "2026-12-10")

    rows = await payroll_router.list_payroll(month="2026-12")
    assert [r.employee_id for r in rows] == [
        "emp-overdue-9",
        "emp-overdue-5",
        "emp-due-today",
        "emp-upcoming",
        "emp-paid",
    ]
    assert rows[0].due_status == "overdue"
    assert rows[0].overdue_days == 9
    assert rows[0].due_cycle_start == "2026-11-01"
    assert rows[1].due_status == "overdue"
    assert rows[1].overdue_days == 5
    assert rows[1].due_cycle_start == "2026-11-05"
    assert rows[2].due_status == "due_today"
    assert rows[2].due_cycle_start == "2026-11-10"
    assert rows[3].due_status == "upcoming"
    assert rows[4].due_status == "paid"

    overview = await payroll_router.payroll_due_overview()
    assert [o.employee_id for o in overview] == [
        "emp-overdue-9",
        "emp-overdue-5",
        "emp-due-today",
        "emp-upcoming",
        "emp-paid",
    ]
    assert overview[0].overdue_days == 9
    assert overview[1].overdue_days == 5
    assert overview[2].due_status == "due_today"
