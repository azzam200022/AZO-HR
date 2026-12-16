from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from lib.auth import Principal
from models.hr import (
    AdjustmentCreate,
    EmployeeUpdate,
    PayrollCyclePay,
    SalaryDeductionReview,
    SelfSalaryDeductionCreate,
)


class _Cursor:
    def __init__(self, docs):
        self._docs = list(docs)

    def sort(self, key_or_list, direction=None):
        if isinstance(key_or_list, list):
            for field, order in reversed(key_or_list):
                self._docs.sort(key=lambda d: str(d.get(field) or ""), reverse=(order == -1))
        else:
            self._docs.sort(key=lambda d: str(d.get(key_or_list) or ""), reverse=(direction == -1))
        return self

    async def to_list(self, limit):
        return [deepcopy(d) for d in self._docs[:limit]]


class _Collection:
    def __init__(self, docs=()):
        self.docs = [deepcopy(d) for d in docs]

    def _matches(self, doc, query):
        for key, value in (query or {}).items():
            if key == "$or":
                if not any(self._matches(doc, branch) for branch in value):
                    return False
                continue
            if isinstance(value, dict):
                val = doc.get(key)
                if "$in" in value and val not in value["$in"]:
                    return False
                if "$gte" in value and not ((val or "") >= value["$gte"]):
                    return False
                if "$lte" in value and not ((val or "") <= value["$lte"]):
                    return False
            elif doc.get(key) != value:
                return False
        return True

    def find(self, query=None):
        return _Cursor([d for d in self.docs if self._matches(d, query)])

    async def find_one(self, query):
        for doc in self.docs:
            if self._matches(doc, query):
                return deepcopy(doc)
        return None

    async def insert_one(self, doc):
        self.docs.append(deepcopy(doc))

    async def update_one(self, query, update):
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, query):
                if "$set" in update:
                    self.docs[idx] = {**doc, **deepcopy(update["$set"])}
                return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def delete_one(self, query):
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, query):
                self.docs.pop(idx)
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)


class _FakeDb:
    def __init__(self, employees=(), attendance=(), leaves=(), adjustments=(), payroll=()):
        self.employees = _Collection(employees)
        self.attendance = _Collection(attendance)
        self.attendance_archive = _Collection()
        self.leaves = _Collection(leaves)
        self.adjustments = _Collection(adjustments)
        self.payroll = _Collection(payroll)
        self.salary_deduction_requests = _Collection()
        self.notifications = _Collection()


@pytest.mark.asyncio
async def test_live_payroll_updates_without_generate_for_adjustments_attendance_salary_and_deductions(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "live_payroll_sync_test")

    from lib import adjustments as adj_lib, cycle as cycle_mod, db as db_mod, payroll_rules, payroll_sync, salary_deductions
    from routers import (
        adjustments as adj_router,
        employees as emp_router,
        me as me_router,
        payroll as payroll_router,
        salary_deductions as sd_admin_router,
    )

    emp = {
        "id": "emp-live",
        "name": "زينب كريم",
        "job_title": "محاسبة",
        "status": "active",
        "base_salary": 600_000,
        "allowances": 0,
        "hire_date": "2026-06-01",
        "payroll_cycle_start": "2026-06-01",
        "shift_start": "08:00",
        "shift_end": "16:00",
        "grace_minutes": 15,
        "work_days": [0, 1, 2, 3, 4, 5, 6],
        "created_at": "2026-06-01T00:00:00Z",
    }
    attendance = [
        {
            "id": f"att-{d}",
            "employee_id": "emp-live",
            "date": f"2026-06-0{d}",
            "check_in": "08:00",
            "check_out": "16:00",
        }
        for d in range(1, 9)
    ] + [
        {
            "id": "att-10",
            "employee_id": "emp-live",
            "date": "2026-06-10",
            "check_in": "09:00",
            "check_out": "16:00",
            "away_minutes": 30,
        }
    ]
    fake = _FakeDb(employees=[emp], attendance=attendance)
    for mod in (
        db_mod,
        payroll_rules,
        payroll_sync,
        salary_deductions,
        adj_lib,
        adj_router,
        emp_router,
        me_router,
        payroll_router,
        sd_admin_router,
    ):
        monkeypatch.setattr(mod, "db", fake, raising=False)

    for mod in (cycle_mod, payroll_sync, payroll_router, payroll_rules, salary_deductions, adj_router, me_router, sd_admin_router):
        monkeypatch.setattr(mod, "today_iso", lambda: "2026-06-10", raising=False)
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "17:00")
    monkeypatch.setattr(salary_deductions, "now_time", lambda: "17:00")
    monkeypatch.setattr(adj_router, "notify_employee_adjustment", AsyncMock())
    monkeypatch.setattr(me_router, "notify_manager_event", AsyncMock())
    monkeypatch.setattr(sd_admin_router, "notify_employee_event", AsyncMock())

    principal = Principal(role="employee", email="emp@local", employee_id="emp-live")

    rows = await payroll_router.list_payroll(month="2026-06")
    assert len(rows) == 1
    assert rows[0].absence_deduction == 20_000
    assert rows[0].late_deduction == 3_750
    assert rows[0].net == 600_000 - 20_000 - 3_750

    my_rows = await me_router.my_payroll(cycle="current", principal=principal)
    assert len(my_rows) == 1
    assert my_rows[0].net == 576_250

    bonus = await adj_router.create_adjustment(
        AdjustmentCreate(
            employee_id="emp-live",
            kind="bonus",
            amount=50_000,
            reason="مكافأة أداء",
            date="2026-06-10",
        )
    )
    my_after_bonus = await me_router.my_payroll(cycle="current", principal=principal)
    assert my_after_bonus[0].bonus_total == 50_000
    assert my_after_bonus[0].net == 626_250

    await adj_router.delete_adjustment(bonus.id)
    rows_after_del = await payroll_router.list_payroll(month="2026-06")
    assert rows_after_del[0].bonus_total == 0
    assert rows_after_del[0].net == 576_250

    req = await me_router.request_salary_deduction(
        SelfSalaryDeductionCreate(amount=40_000, reason="سلفة"),
        principal=principal,
    )
    await sd_admin_router.review_salary_deduction(
        req.id,
        SalaryDeductionReview(status="approved", manager_note="تم"),
    )
    my_after_sd = await me_router.my_payroll(cycle="current", principal=principal)
    assert my_after_sd[0].adjustment_deductions == 40_000
    assert my_after_sd[0].net == 536_250

    await emp_router.update_employee(
        "emp-live",
        EmployeeUpdate(base_salary=900_000, allowances=100_000),
    )
    rows_after_salary_edit = await payroll_router.list_payroll(month="2026-06")
    assert rows_after_salary_edit[0].base_salary == 900_000
    assert rows_after_salary_edit[0].allowances == 100_000
    assert rows_after_salary_edit[0].absence_deduction == 30_000
    assert rows_after_salary_edit[0].late_deduction == 5_625
    assert rows_after_salary_edit[0].net == 1_000_000 - 30_000 - 5_625 - 40_000


@pytest.mark.asyncio
async def test_frozen_pending_receipt_and_paid_cycles_do_not_mutate_automatically(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "frozen_payroll_sync_test")

    from lib import cycle as cycle_mod, db as db_mod, notify as notify_mod, payroll_rules, payroll_sync
    from routers import adjustments as adj_router, employees as emp_router, me as me_router, payroll as payroll_router

    emp = {
        "id": "emp-frozen",
        "name": "كرار علي",
        "job_title": "مشرف",
        "status": "active",
        "base_salary": 600_000,
        "allowances": 0,
        "hire_date": "2026-06-01",
        "payroll_cycle_start": "2026-06-01",
        "work_days": [0, 1, 2, 3, 4, 5, 6],
        "created_at": "2026-06-01T00:00:00Z",
    }
    attendance = [
        {
            "id": f"af-{d}",
            "employee_id": "emp-frozen",
            "date": f"2026-06-{d:02d}",
            "check_in": "08:00",
            "check_out": "16:00",
        }
        for d in range(1, 11)
    ]
    fake = _FakeDb(employees=[emp], attendance=attendance)
    for mod in (db_mod, payroll_rules, payroll_sync, adj_router, emp_router, me_router, payroll_router, notify_mod):
        monkeypatch.setattr(mod, "db", fake, raising=False)
    for mod in (cycle_mod, payroll_sync, payroll_router, payroll_rules, adj_router, me_router):
        monkeypatch.setattr(mod, "today_iso", lambda: "2026-06-10", raising=False)
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "17:00")
    monkeypatch.setattr(notify_mod, "send_notification", AsyncMock())
    monkeypatch.setattr(adj_router, "notify_employee_adjustment", AsyncMock())

    approved = await payroll_router.pay_employee_cycle(
        PayrollCyclePay(employee_id="emp-frozen", cycle_start="2026-06-01")
    )
    assert approved.status == "pending_receipt"
    assert approved.net == 600_000

    await emp_router.update_employee("emp-frozen", EmployeeUpdate(base_salary=900_000))
    rows = await payroll_router.list_payroll(month="2026-06")
    assert rows[0].status == "pending_receipt"
    assert rows[0].base_salary == 600_000
    assert rows[0].net == 600_000
