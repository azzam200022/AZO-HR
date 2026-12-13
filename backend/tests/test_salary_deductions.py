from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest
from fastapi import HTTPException

from lib.auth import Principal
from models.hr import SalaryDeductionReview, SelfSalaryDeductionCreate


class _Cursor:
    def __init__(self, docs):
        self._docs = list(docs)

    def sort(self, key, direction=1):
        self._docs.sort(key=lambda d: str(d.get(key) or ""), reverse=(direction == -1))
        return self

    async def to_list(self, length):
        return [deepcopy(d) for d in self._docs[:length]]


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

    async def find_one(self, query):
        for doc in self.docs:
            if self._matches(doc, query):
                return deepcopy(doc)
        return None

    def find(self, query=None, _proj=None):
        return _Cursor([d for d in self.docs if self._matches(d, query)])

    async def insert_one(self, doc):
        self.docs.append(deepcopy(doc))

    async def update_one(self, query, update):
        for doc in self.docs:
            if self._matches(doc, query):
                for k, v in update.get("$set", {}).items():
                    doc[k] = deepcopy(v)
                return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def delete_one(self, query):
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, query):
                self.docs.pop(idx)
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)


class _FakeDb:
    def __init__(self, employees=(), payroll=(), adjustments=(), salary_deduction_requests=()):
        self.employees = _Collection(employees)
        self.payroll = _Collection(payroll)
        self.adjustments = _Collection(adjustments)
        self.salary_deduction_requests = _Collection(salary_deduction_requests)
        self.attendance = _Collection()
        self.attendance_archive = _Collection()
        self.leaves = _Collection()


@pytest.mark.asyncio
async def test_employee_deduction_request_flow_and_limits(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "deductions_test")

    from lib import adjustments as adj_lib, db as db_mod, payroll_rules, salary_deductions
    from routers import me as me_router, salary_deductions as admin_router

    emp = {
        "id": "emp-1",
        "name": "سعد علي",
        "status": "active",
        "base_salary": 900000,
        "allowances": 100000,
        "hire_date": "2026-01-01",
        "shift_start": "08:00",
        "shift_end": "16:00",
        "grace_minutes": 15,
    }
    fake_db = _FakeDb(employees=[emp])

    for mod in (db_mod, salary_deductions, payroll_rules, adj_lib, me_router, admin_router):
        monkeypatch.setattr(mod, "db", fake_db, raising=False)

    monkeypatch.setattr(salary_deductions, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(me_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(admin_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "10:00")

    async def clean_figures(employee, on=None):
        from lib.cycle import pay_cycle
        start, end = pay_cycle(employee, on or "2026-06-10")
        return {
            "cycle_start": start,
            "cycle_end": end,
            "late_minutes": 0,
            "away_minutes": 0,
            "late_deduction": 0.0,
            "absence_days": 0,
            "absence_deduction": 0.0,
            "bonus_total": 0.0,
            "adjustment_deductions": 0.0,
        }

    monkeypatch.setattr(salary_deductions, "cycle_figures", clean_figures)
    principal = Principal(role="employee", email="emp1@local", employee_id="emp-1")

    notify_mgr = AsyncMock()
    notify_emp = AsyncMock()
    monkeypatch.setattr(me_router, "notify_manager_event", notify_mgr)
    monkeypatch.setattr(admin_router, "notify_employee_event", notify_emp)

    initial = await me_router.my_salary_deductions(principal=principal)
    assert initial.summary.available_net == 1_000_000
    assert initial.summary.can_request is True

    with pytest.raises(HTTPException) as exc:
        await me_router.request_salary_deduction(
            SelfSalaryDeductionCreate(amount=1_200_000, reason="سلفة"),
            principal=principal,
        )
    assert exc.value.status_code == 400

    req1 = await me_router.request_salary_deduction(
        SelfSalaryDeductionCreate(amount=400_000, reason="ظرف طارئ"),
        principal=principal,
    )
    assert req1.status == "pending"
    assert req1.available_net == 600_000
    assert notify_mgr.await_count == 1
    assert notify_mgr.await_args.kwargs["kind"] == "deduction_request"

    after_req1 = await me_router.my_salary_deductions(principal=principal)
    assert after_req1.summary.pending_requests_total == 400_000
    assert after_req1.summary.available_net == 600_000

    with pytest.raises(HTTPException) as exc2:
        await me_router.request_salary_deduction(
            SelfSalaryDeductionCreate(amount=700_000, reason="طلب ثان"),
            principal=principal,
        )
    assert exc2.value.status_code == 400

    fake_db.payroll.docs.append(
        {
            "id": "pay-1",
            "employee_id": "emp-1",
            "month": "2026-06",
            "cycle_start": req1.cycle_start,
            "cycle_end": req1.cycle_end,
            "base_salary": 900_000.0,
            "allowances": 100_000.0,
            "deductions": 0.0,
            "adjustment_deductions": 0.0,
            "bonus_total": 0.0,
            "late_deduction": 0.0,
            "absence_deduction": 0.0,
            "net": 1_000_000.0,
            "status": "draft",
        }
    )

    monkeypatch.setattr(salary_deductions, "cycle_figures", payroll_rules.cycle_figures)

    listed = await admin_router.list_salary_deductions(status="pending")
    assert len(listed) == 1
    assert listed[0].available_net == 1_000_000

    reviewed = await admin_router.review_salary_deduction(
        req1.id,
        SalaryDeductionReview(status="approved", manager_note="موافق عليه"),
    )
    assert reviewed.status == "approved"
    assert reviewed.adjustment_id != ""
    assert len(fake_db.adjustments.docs) == 1
    adj = fake_db.adjustments.docs[0]
    assert adj["kind"] == "deduction"
    assert adj["amount"] == 400_000
    assert adj["cycle_start"] == req1.cycle_start
    assert fake_db.payroll.docs[0]["adjustment_deductions"] == 400_000
    assert fake_db.payroll.docs[0]["net"] == 600_000
    assert notify_emp.await_count == 1
    assert notify_emp.await_args.kwargs["kind"] == "deduction_status"

    with pytest.raises(HTTPException) as exc3:
        await me_router.cancel_my_salary_deduction(req1.id, principal=principal)
    assert exc3.value.status_code == 409

    with pytest.raises(HTTPException) as exc4:
        await admin_router.delete_salary_deduction(req1.id)
    assert exc4.value.status_code == 409


@pytest.mark.asyncio
async def test_reject_and_paid_cycle_blocks_deduction(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "deductions_test_2")

    from lib import adjustments as adj_lib, db as db_mod, payroll_rules, salary_deductions
    from routers import me as me_router, salary_deductions as admin_router

    emp = {
        "id": "emp-2",
        "name": "نور حسن",
        "status": "active",
        "base_salary": 800_000,
        "allowances": 0,
        "hire_date": "2026-01-01",
    }
    fake_db = _FakeDb(employees=[emp])
    for mod in (db_mod, salary_deductions, payroll_rules, adj_lib, me_router, admin_router):
        monkeypatch.setattr(mod, "db", fake_db, raising=False)
    monkeypatch.setattr(salary_deductions, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(me_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(admin_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "10:00")
    monkeypatch.setattr(me_router, "notify_manager_event", AsyncMock())
    monkeypatch.setattr(admin_router, "notify_employee_event", AsyncMock())

    principal = Principal(role="employee", email="emp2@local", employee_id="emp-2")
    req = await me_router.request_salary_deduction(
        SelfSalaryDeductionCreate(amount=200_000, reason="دفعة مقدمة"),
        principal=principal,
    )
    rejected = await admin_router.review_salary_deduction(
        req.id,
        SalaryDeductionReview(status="rejected", manager_note="السيولة غير متوفرة حالياً"),
    )
    assert rejected.status == "rejected"
    assert len(fake_db.adjustments.docs) == 0

    fake_db.payroll.docs.append(
        {
            "id": "pay-2",
            "employee_id": "emp-2",
            "cycle_start": req.cycle_start,
            "cycle_end": req.cycle_end,
            "status": "paid",
        }
    )
    with pytest.raises(HTTPException) as exc:
        await me_router.request_salary_deduction(
            SelfSalaryDeductionCreate(amount=100_000, reason="اختبار"),
            principal=principal,
        )
    assert exc.value.status_code == 409
