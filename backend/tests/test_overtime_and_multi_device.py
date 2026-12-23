from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from lib import auth as auth_mod
from lib import payroll_rules
from lib import payroll_sync
from lib.payroll_rules import minute_rate
from lib.shift import overtime_minutes_for_record


class _Cursor:
    def __init__(self, docs):
        self._docs = list(docs)

    def sort(self, key_or_list, direction=None):
        if isinstance(key_or_list, list):
            for field, order in reversed(key_or_list):
                self._docs.sort(
                    key=lambda d: str(d.get(field) or ""),
                    reverse=(order == -1),
                )
        else:
            self._docs.sort(
                key=lambda d: str(d.get(key_or_list) or ""),
                reverse=(direction == -1),
            )
        return self

    async def to_list(self, limit):
        return [deepcopy(d) for d in self._docs[:limit]]


class _Collection:
    def __init__(self, docs=()):
        self.docs = [deepcopy(d) for d in docs]

    def _matches(self, doc, query):
        for key, value in (query or {}).items():
            if key == "$or":
                if not any(self._matches(doc, part) for part in value):
                    return False
            elif isinstance(value, dict):
                actual = doc.get(key)
                if "$lte" in value and not (actual is not None and actual <= value["$lte"]):
                    return False
                if "$gte" in value and not (actual is not None and actual >= value["$gte"]):
                    return False
                if "$ne" in value and actual == value["$ne"]:
                    return False
                if "$exists" in value and ((key in doc) != value["$exists"]):
                    return False
            elif doc.get(key) != value:
                return False
        return True

    async def find_one(self, query):
        for doc in self.docs:
            if self._matches(doc, query):
                return deepcopy(doc)
        return None

    def find(self, query):
        return _Cursor([d for d in self.docs if self._matches(doc, query)])

    async def insert_one(self, doc):
        self.docs.append(deepcopy(doc))

    async def update_one(self, query, update):
        for doc in self.docs:
            if self._matches(doc, query):
                if "$set" in update:
                    doc.update(deepcopy(update["$set"]))
                return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def delete_many(self, query):
        kept = [d for d in self.docs if not self._matches(d, query)]
        removed = len(self.docs) - len(kept)
        self.docs = kept
        return SimpleNamespace(deleted_count=removed)

    async def delete_one(self, query):
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, query):
                self.docs.pop(idx)
                return SimpleNamespace(deleted_count=1)
        return SimpleNamespace(deleted_count=0)


def test_overtime_minutes_normal_and_threshold():
    assert (
        overtime_minutes_for_record(
            {"date": "2026-04-06", "check_in": "08:00", "check_out": "18:00"},
            "08:00",
            "16:00",
            min_minutes=0,
            work_days=[0, 1, 2, 3, 4],
        )
        == 120
    )
    assert (
        overtime_minutes_for_record(
            {"date": "2026-04-06", "check_in": "08:00", "check_out": "16:25"},
            "08:00",
            "16:00",
            min_minutes=30,
            work_days=[0, 1, 2, 3, 4],
        )
        == 0
    )
    assert (
        overtime_minutes_for_record(
            {"date": "2026-04-06", "check_in": "08:00", "check_out": "16:30"},
            "08:00",
            "16:00",
            min_minutes=30,
            work_days=[0, 1, 2, 3, 4],
        )
        == 30
    )
    assert (
        overtime_minutes_for_record(
            {"date": "2026-04-06", "check_in": "08:00", "check_out": "21:30"},
            "08:00",
            "16:00",
            min_minutes=0,
            work_days=[0, 1, 2, 3, 4],
        )
        == 330
    )
    assert (
        overtime_minutes_for_record(
            {"date": "2026-04-06", "check_in": "08:00", "check_out": ""},
            "08:00",
            "16:00",
            min_minutes=0,
            work_days=[0, 1, 2, 3, 4],
        )
        == 0
    )
    assert (
        overtime_minutes_for_record(
            {"date": "2026-04-04", "check_in": "08:00", "check_out": "18:00"},
            "08:00",
            "16:00",
            min_minutes=0,
            work_days=[0, 1, 2, 3, 4],
        )
        == 0
    )


def test_overtime_minutes_overnight_shift():
    assert (
        overtime_minutes_for_record(
            {"date": "2026-04-06", "check_in": "16:00", "check_out": "02:00"},
            "16:00",
            "00:00",
            min_minutes=30,
            work_days=[0, 1, 2, 3, 4],
        )
        == 120
    )


@pytest.mark.asyncio
async def test_overtime_summary_and_net_formula():
    emp_disabled = {
        "id": "emp-1",
        "base_salary": 600000.0,
        "shift_start": "08:00",
        "shift_end": "16:00",
        "work_days": [0, 1, 2, 3, 4],
        "hire_date": "2026-04-01",
        "overtime_enabled": False,
        "overtime_min_minutes": 0,
    }
    docs = [
        {"date": "2026-04-06", "check_in": "08:00", "check_out": "18:00", "status": "present"}
    ]
    assert await payroll_rules.overtime_summary(emp_disabled, "2026-04-06", attendance_docs=docs) == (
        0,
        0.0,
    )

    emp_enabled = {**emp_disabled, "overtime_enabled": True, "overtime_min_minutes": 30}
    mins, bonus = await payroll_rules.overtime_summary(
        emp_enabled, "2026-04-06", attendance_docs=docs
    )
    assert mins == 120
    expected = round(minute_rate(600000.0, "08:00", "16:00") * 120, 2)
    assert bonus == expected
    assert (
        payroll_rules.net_of(
            {
                "base_salary": 600000,
                "allowances": 50000,
                "bonus_total": 10000,
                "overtime_bonus": expected,
                "deductions": 5000,
                "adjustment_deductions": 0,
                "late_deduction": 0,
                "absence_deduction": 0,
            }
        )
        == 600000 + 50000 + 10000 + expected - 5000
    )


@pytest.mark.asyncio
async def test_frozen_payroll_cycle_not_mutated_by_overtime_change():
    emp = {
        "id": "emp-2",
        "status": "active",
        "hire_date": "2026-04-01",
        "base_salary": 600000.0,
        "allowances": 0.0,
        "shift_start": "08:00",
        "shift_end": "16:00",
        "work_days": [0, 1, 2, 3, 4],
        "overtime_enabled": True,
        "overtime_min_minutes": 0,
    }
    frozen = {
        "id": "pay-frozen",
        "employee_id": "emp-2",
        "cycle_start": "2026-04-01",
        "cycle_end": "2026-04-30",
        "status": "paid",
        "overtime_minutes": 0,
        "overtime_bonus": 0.0,
        "net": 600000.0,
    }
    fake_db = SimpleNamespace(
        employees=_Collection([emp]),
        payroll=_Collection([frozen]),
        attendance=_Collection(
            [
                {
                    "employee_id": "emp-2",
                    "date": "2026-04-06",
                    "check_in": "08:00",
                    "check_out": "18:00",
                    "status": "present",
                }
            ]
        ),
        leaves=_Collection([]),
        adjustments=_Collection([]),
    )
    result = await payroll_sync.live_payroll_doc_for_cycle(
        emp, "2026-04-06", existing_doc=frozen, persist=True, database=fake_db
    )
    assert result["status"] == "paid"
    assert result["overtime_bonus"] == 0.0
    assert result["net"] == 600000.0


@pytest.mark.asyncio
async def test_multi_device_login_bypasses_approval_and_keeps_sessions(monkeypatch):
    fake_db = SimpleNamespace(
        sessions=_Collection([]),
        push_tokens=_Collection([{"employee_id": "emp-md", "token": "tok-1"}]),
        web_push_subscriptions=_Collection(
            [{"employee_id": "emp-md", "endpoint": "https://push/1"}]
        ),
        device_change_requests=_Collection([]),
        notifications=_Collection([]),
        employees=_Collection(
            [
                {
                    "id": "emp-md",
                    "tenant_id": "t1",
                    "allow_multi_device": True,
                    "trusted_device_id": "dev-1",
                },
                {
                    "id": "emp-single",
                    "tenant_id": "t1",
                    "allow_multi_device": False,
                    "trusted_device_id": "dev-1",
                },
            ]
        ),
    )
    monkeypatch.setattr(auth_mod, "db", fake_db)

    md_emp = await fake_db.employees.find_one({"id": "emp-md"})
    await auth_mod._require_trusted_employee_device_in_scope(md_emp, "dev-2")
    assert fake_db.device_change_requests.docs == []

    await auth_mod.create_session(
        role="employee",
        employee_id="emp-md",
        device_id="dev-1",
        tenant_id="t1",
        allow_multi_device=True,
    )
    await auth_mod.create_session(
        role="employee",
        employee_id="emp-md",
        device_id="dev-2",
        tenant_id="t1",
        allow_multi_device=True,
    )
    assert len(fake_db.sessions.docs) == 2
    assert len(fake_db.push_tokens.docs) == 1
    assert len(fake_db.web_push_subscriptions.docs) == 1

    single_emp = await fake_db.employees.find_one({"id": "emp-single"})
    with pytest.raises(HTTPException) as exc:
        await auth_mod._require_trusted_employee_device_in_scope(single_emp, "dev-2")
    assert exc.value.status_code == 403
    assert len(fake_db.device_change_requests.docs) == 1
