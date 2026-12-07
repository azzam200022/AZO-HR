from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from models.hr import PayrollCyclePay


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

    async def to_list(self, length):
        return [deepcopy(d) for d in self._docs[:length]]


class _Collection:
    def __init__(self, docs=()):
        self.docs = [deepcopy(d) for d in docs]

    def _matches(self, doc, query):
        for key, value in query.items():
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

    async def find_one(self, query):
        for doc in self.docs:
            if self._matches(doc, query):
                return deepcopy(doc)
        return None

    def find(self, query=None):
        q = query or {}
        return _Cursor([d for d in self.docs if self._matches(d, q)])

    async def insert_one(self, doc):
        self.docs.append(deepcopy(doc))

    async def insert_many(self, docs):
        for doc in docs:
            self.docs.append(deepcopy(doc))

    async def delete_many(self, query):
        self.docs = [d for d in self.docs if not self._matches(d, query)]

    async def update_one(self, query, update):
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, query):
                if "$set" in update:
                    self.docs[idx] = {**doc, **deepcopy(update["$set"])}
                return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def update_many(self, query, update):
        count = 0
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, query):
                if "$set" in update:
                    self.docs[idx] = {**doc, **deepcopy(update["$set"])}
                count += 1
        return SimpleNamespace(matched_count=count, modified_count=count)


def _fake_db(employees=(), payroll=(), attendance=(), leaves=(), adjustments=()):
    return SimpleNamespace(
        employees=_Collection(employees),
        payroll=_Collection(payroll),
        attendance=_Collection(attendance),
        attendance_archive=_Collection([]),
        leaves=_Collection(leaves),
        adjustments=_Collection(adjustments),
        notifications=_Collection([]),
    )


@pytest.mark.asyncio
async def test_pay_cycle_awaits_employee_receipt_confirmation_before_completing(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "payroll_cycle_test")

    from lib import db as db_mod
    from lib import notify as notify_mod
    from lib import payroll_rules as payroll_rules_mod
    from lib.auth import Principal
    from routers import me as me_router
    from routers import payroll as payroll_router

    employee = {
        "id": "emp-1",
        "name": "أحمد علي",
        "status": "active",
        "hire_date": "2026-09-20",
        "payroll_cycle_start": "2026-09-20",
        "shift_start": "08:00",
        "shift_end": "16:00",
        "work_days": list(range(7)),
        "base_salary": 900_000,
        "allowances": 100_000,
    }
    attendance_doc = {
        "id": "att-1",
        "employee_id": "emp-1",
        "date": "2026-09-25",
        "check_in": "08:00",
        "check_out": "16:00",
    }
    fake = _fake_db(employees=[employee], attendance=[attendance_doc])

    monkeypatch.setattr(payroll_router, "db", fake)
    monkeypatch.setattr(payroll_router, "today_iso", lambda: "2026-11-10")
    monkeypatch.setattr(payroll_rules_mod, "today_iso", lambda: "2026-11-10")
    monkeypatch.setattr(payroll_rules_mod, "now_time", lambda: "18:00")
    monkeypatch.setattr(db_mod, "db", fake)
    monkeypatch.setattr(me_router, "db", fake)
    monkeypatch.setattr(notify_mod, "db", fake)
    send_push = AsyncMock()
    monkeypatch.setattr(notify_mod, "send_notification", send_push)

    cycles = await payroll_router.list_employee_cycles("emp-1")
    assert [(c.cycle_start, c.cycle_end, c.status) for c in cycles] == [
        ("2026-10-20", "2026-11-19", "unpaid"),
        ("2026-09-20", "2026-10-19", "unpaid"),
    ]

    # Step 1: Manager initiates payment approval -> pending_receipt, NOT paid/archived yet.
    approved = await payroll_router.pay_employee_cycle(
        PayrollCyclePay(employee_id="emp-1", cycle_start="2026-09-20")
    )
    assert approved.status == "pending_receipt"
    assert approved.payment_approved_at is not None
    assert approved.paid_at is None
    assert approved.received_at is None
    assert approved.archived_days == 0
    assert len(fake.attendance.docs) == 1
    assert len(fake.attendance_archive.docs) == 0

    # Manager cannot re-approve while waiting for employee confirmation.
    with pytest.raises(HTTPException) as pending_exc:
        await payroll_router.pay_employee_cycle(
            PayrollCyclePay(employee_id="emp-1", cycle_start="2026-09-20")
        )
    assert pending_exc.value.status_code == 409

    # Employee receives notification instructing them to press «تم الاستلام».
    assert len(fake.notifications.docs) == 1
    emp_note = fake.notifications.docs[0]
    assert emp_note["audience"] == "employee"
    assert emp_note["kind"] == "payroll"
    assert "2026-09-20" in emp_note["message"]
    assert "تم الاستلام" in emp_note["message"]

    # Step 2: Employee clicks «تم الاستلام» -> payment completes and settles the cycle.
    principal = Principal(role="employee", employee_id="emp-1")
    completed = await me_router.confirm_my_payroll_receipt(approved.id, principal=principal)
    assert completed.status == "paid"
    assert completed.paid_at is not None
    assert completed.received_at is not None
    assert completed.archived_days == 1
    assert len(fake.attendance.docs) == 0
    assert len(fake.attendance_archive.docs) == 1

    # Manager cycle list reflects both approval date and receipt completion.
    refreshed_cycles = await payroll_router.list_employee_cycles("emp-1")
    assert [(c.cycle_start, c.status) for c in refreshed_cycles] == [
        ("2026-10-20", "unpaid"),
        ("2026-09-20", "paid"),
    ]
    assert refreshed_cycles[1].payment_approved_at is not None
    assert refreshed_cycles[1].received_at is not None

    # Manager receives confirmation notification from employee.
    assert len(fake.notifications.docs) == 2
    mgr_note = fake.notifications.docs[1]
    assert mgr_note["audience"] == "manager"
    assert mgr_note["kind"] == "payroll"
    assert "استلام" in mgr_note["message"]
    assert send_push.await_count == 2

    # Confirming receipt twice is rejected.
    with pytest.raises(HTTPException) as duplicate_exc:
        await me_router.confirm_my_payroll_receipt(approved.id, principal=principal)
    assert duplicate_exc.value.status_code == 409


@pytest.mark.asyncio
async def test_confirm_receipt_rejects_draft_payslip(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "payroll_cycle_test")

    from lib.auth import Principal
    from routers import me as me_router

    fake = _fake_db(
        employees=[{"id": "emp-1", "name": "موظف", "status": "active"}],
        payroll=[
            {
                "id": "pay-draft",
                "employee_id": "emp-1",
                "month": "2026-11",
                "status": "draft",
            }
        ],
    )
    monkeypatch.setattr(me_router, "db", fake)
    principal = Principal(role="employee", employee_id="emp-1")

    with pytest.raises(HTTPException) as exc:
        await me_router.confirm_my_payroll_receipt("pay-draft", principal=principal)
    assert exc.value.status_code == 409


@pytest.mark.asyncio
async def test_pay_employee_cycle_rejects_mismatched_cycle_start(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "payroll_cycle_test")

    from routers import payroll as payroll_router

    employee = {
        "id": "emp-1",
        "name": "أحمد علي",
        "status": "active",
        "hire_date": "2026-09-20",
        "payroll_cycle_start": "2026-09-20",
    }
    fake = _fake_db(employees=[employee])
    monkeypatch.setattr(payroll_router, "db", fake)

    with pytest.raises(HTTPException) as exc:
        await payroll_router.pay_employee_cycle(
            PayrollCyclePay(employee_id="emp-1", cycle_start="2026-09-25")
        )
    assert exc.value.status_code == 400
