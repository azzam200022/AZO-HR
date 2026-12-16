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

    def sort(self, field, direction):
        reverse = direction < 0
        self._docs.sort(key=lambda d: d.get(field) or "", reverse=reverse)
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
        query = query or {}
        return _Cursor([d for d in self.docs if self._matches(d, query)])

    async def find_one(self, query):
        for d in self.docs:
            if self._matches(d, query):
                return deepcopy(d)
        return None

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
    def __init__(
        self,
        employees=(),
        payroll=(),
        adjustments=(),
        salary_deduction_requests=(),
        attendance=(),
        leaves=(),
    ):
        self.employees = _Collection(employees)
        self.payroll = _Collection(payroll)
        self.adjustments = _Collection(adjustments)
        self.salary_deduction_requests = _Collection(salary_deduction_requests)
        self.attendance = _Collection(attendance)
        self.attendance_archive = _Collection()
        self.leaves = _Collection(leaves)


@pytest.mark.asyncio
async def test_employee_deduction_request_flow_and_limits(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "deductions_test")

    from lib import adjustments as adj_lib, db as db_mod, payroll_rules, salary_deductions
    from routers import me as me_router, salary_deductions as admin_router

    # 900,000 + 100,000 = 1,000,000 monthly -> on day 9 (before shift end on 2026-06-10) = 300,000 earned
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
    monkeypatch.setattr(salary_deductions, "now_time", lambda: "10:00")
    monkeypatch.setattr(me_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(admin_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "10:00")

    async def clean_figures(employee, on=None):
        from lib.cycle import pay_cycle

        start, end = pay_cycle(employee, on or "2026-06-10")
        bonus, adj_ded = await adj_lib.adjustment_totals(employee, start, end)
        return {
            "cycle_start": start,
            "cycle_end": end,
            "late_minutes": 0,
            "away_minutes": 0,
            "late_deduction": 0.0,
            "absence_days": 0,
            "absence_deduction": 0.0,
            "bonus_total": bonus,
            "adjustment_deductions": adj_ded,
        }

    monkeypatch.setattr(salary_deductions, "cycle_figures", clean_figures)

    principal = Principal(role="employee", email="emp1@local", employee_id="emp-1")
    notify_mgr = AsyncMock()
    notify_emp = AsyncMock()
    monkeypatch.setattr(me_router, "notify_manager_event", notify_mgr)
    monkeypatch.setattr(admin_router, "notify_employee_event", notify_emp)

    initial = await me_router.my_salary_deductions(principal=principal)
    assert initial.summary.completed_days == 9
    assert initial.summary.earned_salary == 300_000
    assert initial.summary.available_net == 300_000
    assert initial.summary.can_request is True

    # Requesting more than completed-days earned salary (e.g. 450,000 when 300,000 is earned) fails
    with pytest.raises(HTTPException) as exc:
        await me_router.request_salary_deduction(
            SelfSalaryDeductionCreate(amount=450_000, reason="سلفة"),
            principal=principal,
        )
    assert exc.value.status_code == 400

    req1 = await me_router.request_salary_deduction(
        SelfSalaryDeductionCreate(amount=180_000, reason="ظرف طارئ"),
        principal=principal,
    )
    assert req1.status == "pending"
    assert req1.available_net == 120_000
    assert notify_mgr.await_count == 1
    assert notify_mgr.await_args.kwargs["kind"] == "deduction_request"

    after_req1 = await me_router.my_salary_deductions(principal=principal)
    assert after_req1.summary.pending_requests_total == 180_000
    assert after_req1.summary.available_net == 120_000

    with pytest.raises(HTTPException) as exc2:
        await me_router.request_salary_deduction(
            SelfSalaryDeductionCreate(amount=150_000, reason="طلب ثان"),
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

    listed = await admin_router.list_salary_deductions(status="pending")
    assert len(listed) == 1
    assert listed[0].available_net == 300_000

    reviewed = await admin_router.review_salary_deduction(
        req1.id,
        SalaryDeductionReview(status="approved", manager_note="موافق عليه"),
    )
    assert reviewed.status == "approved"
    assert reviewed.adjustment_id != ""
    assert len(fake_db.adjustments.docs) == 1
    adj = fake_db.adjustments.docs[0]
    assert adj["kind"] == "deduction"
    assert adj["amount"] == 180_000
    assert adj["cycle_start"] == req1.cycle_start
    # Draft payroll continues to reflect the full monthly salary net minus approved deductions
    assert fake_db.payroll.docs[0]["adjustment_deductions"] == 180_000
    assert fake_db.payroll.docs[0]["net"] == 820_000
    assert notify_emp.await_count == 1
    assert notify_emp.await_args.kwargs["kind"] == "deduction_status"

    with pytest.raises(HTTPException) as exc3:
        await me_router.cancel_my_salary_deduction(req1.id, principal=principal)
    assert exc3.value.status_code == 409

    with pytest.raises(HTTPException) as exc4:
        await admin_router.delete_salary_deduction(req1.id)
    assert exc4.value.status_code == 409


@pytest.mark.asyncio
async def test_prorated_cap_600k_10_days_and_attendance_deductions(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "deductions_prorated_test")

    from lib import adjustments as adj_lib, db as db_mod, payroll_rules, salary_deductions
    from routers import me as me_router

    emp = {
        "id": "emp-600",
        "name": "حسن كريم",
        "status": "active",
        "base_salary": 600_000,
        "allowances": 0,
        "hire_date": "2026-01-01",
        "shift_start": "08:00",
        "shift_end": "16:00",
        "grace_minutes": 15,
        "work_days": [0, 1, 2, 3, 4, 5, 6],
        "created_at": "2026-01-01T00:00:00Z",
    }
    # June 1..10 = 10 days. 2026-06-01..2026-06-08 present on time;
    # 2026-06-09 absent (deduction = 600,000 / 30 = 20,000);
    # 2026-06-10 present with 60 min late (check_in 09:15 -> 75 - 15 grace = 60? wait: late_minutes checks > grace, 09:00 = 60 min) + 30 min away = 90 billable min -> 600,000/30/480 * 90 = 3,750.
    attendance = [
        {"id": f"a-{d}", "employee_id": "emp-600", "date": f"2026-06-0{d}", "check_in": "08:00", "check_out": "16:00"}
        for d in range(1, 9)
    ] + [
        {
            "id": "a-10",
            "employee_id": "emp-600",
            "date": "2026-06-10",
            "check_in": "09:00",
            "check_out": "16:00",
            "away_minutes": 30,
        }
    ]

    fake_db = _FakeDb(employees=[emp], attendance=attendance)
    for mod in (db_mod, salary_deductions, payroll_rules, adj_lib, me_router):
        monkeypatch.setattr(mod, "db", fake_db, raising=False)

    monkeypatch.setattr(salary_deductions, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(salary_deductions, "now_time", lambda: "17:00")
    monkeypatch.setattr(me_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "17:00")
    monkeypatch.setattr(me_router, "notify_manager_event", AsyncMock())

    principal = Principal(role="employee", email="emp600@local", employee_id="emp-600")
    res = await me_router.my_salary_deductions(principal=principal)
    assert res.summary.completed_days == 10
    assert res.summary.earned_salary == 200_000
    assert res.summary.absence_deduction == 20_000
    assert res.summary.late_deduction == 3_750
    assert res.summary.current_net == 176_250
    assert res.summary.available_net == 176_250

    with pytest.raises(HTTPException) as exc:
        await me_router.request_salary_deduction(
            SelfSalaryDeductionCreate(amount=180_000, reason="أعلى من الصافي"),
            principal=principal,
        )
    assert exc.value.status_code == 400

    ok = await me_router.request_salary_deduction(
        SelfSalaryDeductionCreate(amount=176_250, reason="كامل الصافي"),
        principal=principal,
    )
    assert ok.amount == 176_250
    assert ok.available_net == 0


@pytest.mark.asyncio
async def test_day_one_before_shift_end_blocks_and_full_cycle_is_100_percent(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "deductions_day_one_test")

    from lib import adjustments as adj_lib, db as db_mod, payroll_rules, salary_deductions
    from routers import me as me_router

    emp = {
        "id": "emp-new",
        "name": "علي حسن",
        "status": "active",
        "base_salary": 600_000,
        "allowances": 0,
        "hire_date": "2026-06-01",
        "shift_start": "08:00",
        "shift_end": "16:00",
        "grace_minutes": 15,
    }
    fake_db = _FakeDb(employees=[emp])
    for mod in (db_mod, salary_deductions, payroll_rules, adj_lib, me_router):
        monkeypatch.setattr(mod, "db", fake_db, raising=False)

    monkeypatch.setattr(salary_deductions, "today_iso", lambda: "2026-06-01")
    monkeypatch.setattr(salary_deductions, "now_time", lambda: "10:00")
    monkeypatch.setattr(me_router, "today_iso", lambda: "2026-06-01")
    monkeypatch.setattr(payroll_rules, "today_iso", lambda: "2026-06-01")
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "10:00")

    principal = Principal(role="employee", email="empnew@local", employee_id="emp-new")
    day1 = await me_router.my_salary_deductions(principal=principal)
    assert day1.summary.completed_days == 0
    assert day1.summary.earned_salary == 0
    assert day1.summary.available_net == 0
    assert day1.summary.can_request is False

    # Full completed 28-day February cycle earns 100% of monthly salary
    assert (
        salary_deductions.earned_salary_for_cycle(
            600_000,
            "2026-02-01",
            "2026-02-28",
            28,
            hire_date="2026-01-01",
        )
        == 600_000.0
    )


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
        "base_salary": 900_000,
        "allowances": 0,
        "hire_date": "2026-01-01",
    }
    attendance = [
        {"id": f"a2-{d}", "employee_id": "emp-2", "date": f"2026-06-{d:02d}", "check_in": "08:00", "check_out": "16:00"}
        for d in range(1, 11)
    ]
    fake_db = _FakeDb(employees=[emp], attendance=attendance)
    for mod in (db_mod, salary_deductions, payroll_rules, adj_lib, me_router, admin_router):
        monkeypatch.setattr(mod, "db", fake_db, raising=False)

    monkeypatch.setattr(salary_deductions, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(salary_deductions, "now_time", lambda: "17:00")
    monkeypatch.setattr(me_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(admin_router, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "today_iso", lambda: "2026-06-10")
    monkeypatch.setattr(payroll_rules, "now_time", lambda: "17:00")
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
