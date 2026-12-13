from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from lib.account_deletion import (
    cancel_pending_account_deletion,
    process_due_account_deletions,
    schedule_legacy_deletion_requests,
)


class MemoryCollection:
    def __init__(self, documents=None):
        self.documents = [dict(item) for item in (documents or [])]

    @classmethod
    def matches(cls, document, query):
        for key, expected in query.items():
            if key == "$or":
                if not any(cls.matches(document, option) for option in expected):
                    return False
                continue
            actual = document.get(key)
            if isinstance(expected, dict):
                if "$exists" in expected and (key in document) != expected["$exists"]:
                    return False
                if "$lte" in expected and (actual is None or actual > expected["$lte"]):
                    return False
                if "$lt" in expected and (actual is None or actual >= expected["$lt"]):
                    return False
                if "$in" in expected and actual not in expected["$in"]:
                    return False
            elif actual != expected:
                return False
        return True

    async def find_one(self, query, projection=None):
        return next((item for item in self.documents if self.matches(item, query)), None)

    def find(self, query):
        collection = self
        class Cursor:
            async def to_list(self, limit):
                return [item for item in collection.documents if collection.matches(item, query)][:limit]
        return Cursor()

    async def update_one(self, query, update, upsert=False):
        for item in self.documents:
            if self.matches(item, query):
                self.apply(item, update)
                return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def update_many(self, query, update):
        matches = [item for item in self.documents if self.matches(item, query)]
        for item in matches:
            self.apply(item, update)
        return SimpleNamespace(matched_count=len(matches), modified_count=len(matches))

    @staticmethod
    def apply(item, update):
        item.update(update.get("$set", {}))
        for key in update.get("$unset", {}):
            item.pop(key, None)

    async def delete_one(self, query):
        before = len(self.documents)
        self.documents = [item for item in self.documents if not self.matches(item, query)]
        return SimpleNamespace(deleted_count=before - len(self.documents))

    async def delete_many(self, query):
        return await self.delete_one(query)


class MemoryDatabase:
    COLLECTIONS = (
        "account_deletion_requests", "employees", "messages", "notifications", "attendance",
        "attendance_archive", "leaves", "salary_deduction_requests", "payroll", "adjustments", "employee_products",
        "sessions", "device_change_requests", "push_tokens", "web_push_subscriptions",
    )

    def __init__(self, **documents):
        self.collections = {name: MemoryCollection(documents.get(name)) for name in self.COLLECTIONS}

    def __getattr__(self, name):
        if name in self.collections:
            return self.collections[name]
        raise AttributeError(name)

    def __getitem__(self, name):
        return self.collections[name]


@pytest.mark.asyncio
async def test_due_request_removes_account_data_and_anonymizes_audit_record():
    now = datetime(2026, 11, 30, tzinfo=timezone.utc)
    employee_id = "employee-1"
    request = {
        "id": "deletion-1", "employee_id": employee_id, "name": "موظف تجريبي",
        "contact": "employee@example.com", "reason": "سبب خاص", "status": "pending",
        "scheduled_for": now - timedelta(seconds=1), "tenant_id": "tenant-1",
    }
    group_time = now - timedelta(days=2)
    database = MemoryDatabase(
        account_deletion_requests=[request],
        employees=[{"id": employee_id, "name": "موظف تجريبي"}, {"id": "employee-2", "name": "زميل"}],
        messages=[
            {"id": "direct-1", "thread": "direct", "employee_id": employee_id},
            {"id": "group-1", "thread": "group", "sender": "employee", "sender_name": "موظف تجريبي", "sender_employee_id": employee_id},
            {"id": "group-legacy-target", "thread": "group", "sender": "employee", "sender_name": "موظف تجريبي", "body": "رسالة قديمة", "created_at": group_time + timedelta(seconds=1)},
            {"id": "group-legacy-other", "thread": "group", "sender": "employee", "sender_name": "موظف تجريبي", "body": "رسالة قديمة", "created_at": group_time + timedelta(seconds=40)},
            {"id": "group-other", "thread": "group", "sender": "employee", "sender_name": "زميل", "body": "تبقى"},
        ],
        notifications=[
            {"id": "manager-note", "employee_id": employee_id, "audience": "manager", "kind": "message", "message": "موظف تجريبي كتب في مجموعة الفريق: رسالة قديمة", "created_at": group_time},
            {"id": "employee-note", "employee_id": employee_id, "audience": "employee", "kind": "payroll"},
            {"id": "other-note", "employee_id": "employee-2", "audience": "manager", "kind": "message"},
        ],
        attendance=[{"id": "a1", "employee_id": employee_id}, {"id": "a2", "employee_id": "employee-2"}],
        attendance_archive=[{"id": "aa1", "employee_id": employee_id}],
        leaves=[{"id": "l1", "employee_id": employee_id}],
        payroll=[{"id": "p1", "employee_id": employee_id}],
        adjustments=[{"id": "adj1", "employee_id": employee_id}],
        employee_products=[{"id": "product1", "employee_id": employee_id}],
        sessions=[{"token": "s1", "employee_id": employee_id}],
        device_change_requests=[{"id": "device1", "employee_id": employee_id}],
        push_tokens=[{"token": "push1", "employee_id": employee_id}],
        web_push_subscriptions=[{"endpoint": "web1", "employee_id": employee_id}],
    )

    completed = await process_due_account_deletions(now=now, database=database)

    assert completed == 1
    assert [item["id"] for item in database.employees.documents] == ["employee-2"]
    assert [item["id"] for item in database.messages.documents] == ["group-legacy-other", "group-other"]
    assert [item["id"] for item in database.notifications.documents] == ["other-note"]
    for collection in (
        "attendance", "attendance_archive", "leaves", "payroll", "adjustments",
        "employee_products", "sessions", "device_change_requests", "push_tokens",
        "web_push_subscriptions",
    ):
        assert all(item.get("employee_id") != employee_id for item in getattr(database, collection).documents)
    audit = database.account_deletion_requests.documents[0]
    assert audit["status"] == "completed"
    assert audit["employee_id"] == ""
    assert audit["name"] == audit["contact"] == audit["reason"] == ""


@pytest.mark.asyncio
async def test_login_cancellation_and_legacy_schedule_prevent_deletion():
    now = datetime(2026, 11, 30, tzinfo=timezone.utc)
    employee_id = "employee-1"
    database = MemoryDatabase(
        account_deletion_requests=[
            {"id": "legacy", "employee_id": employee_id, "status": "pending", "tenant_id": "tenant-1"}
        ],
        employees=[{"id": employee_id, "name": "موظف تجريبي"}],
    )

    assert await schedule_legacy_deletion_requests(now=now, database=database) == 1
    scheduled = database.account_deletion_requests.documents[0]["scheduled_for"]
    assert scheduled == now + timedelta(days=30)
    assert await cancel_pending_account_deletion(database.employees.documents[0], database=database, notify=False)
    cancelled = database.account_deletion_requests.documents[0]
    assert cancelled["status"] == "cancelled"
    assert cancelled["employee_id"] == cancelled["name"] == cancelled["contact"] == cancelled["reason"] == ""
    assert await process_due_account_deletions(now=now + timedelta(days=31), database=database) == 0
    assert database.employees.documents[0]["id"] == employee_id
