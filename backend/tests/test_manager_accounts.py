import os
import importlib
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "manager_accounts_test")

import lib.auth as auth
from lib.auth import manager_account_is_active
from models.auth import ManagerAccountCreate, ManagerAccountUpdate


class MemoryCollection:
    def __init__(self, documents=None):
        self.documents = [dict(document) for document in (documents or [])]

    @staticmethod
    def matches(document, query):
        for key, value in (query or {}).items():
            if key == "$ne":
                continue
            actual = document.get(key)
            if isinstance(value, dict):
                if "$ne" in value and actual == value["$ne"]:
                    return False
                if "$in" in value and actual not in value["$in"]:
                    return False
            elif actual != value:
                return False
        return True

    async def find_one(self, query, *args, **kwargs):
        return next((doc for doc in self.documents if self.matches(doc, query)), None)

    def find(self, query=None, *args, **kwargs):
        documents = [
            dict(doc) for doc in self.documents if self.matches(doc, query or {})
        ]

        class Cursor:
            def sort(self, _key, _direction):
                return self

            async def to_list(self, limit):
                return documents[:limit]

        return Cursor()

    async def insert_one(self, document):
        self.documents.append(dict(document))

    async def replace_one(self, query, replacement, upsert=False):
        for idx, document in enumerate(self.documents):
            if self.matches(document, query):
                self.documents[idx] = dict(replacement)
                return SimpleNamespace(matched_count=1, modified_count=1)
        if upsert:
            self.documents.append(dict(replacement))
            return SimpleNamespace(matched_count=0, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def update_one(self, query, update, **kwargs):
        for document in self.documents:
            if not self.matches(document, query):
                continue
            document.update(update.get("$set", {}))
            return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    async def delete_many(self, query):
        before = len(self.documents)
        self.documents = [
            doc for doc in self.documents if not self.matches(doc, query)
        ]
        return SimpleNamespace(deleted_count=before - len(self.documents))

    async def delete_one(self, query):
        before = len(self.documents)
        self.documents = [
            doc for doc in self.documents if not self.matches(doc, query)
        ]
        return SimpleNamespace(deleted_count=before - len(self.documents))


def load_admin_router(monkeypatch, users, sessions, employees=None):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "manager_accounts_test")
    module = importlib.import_module("routers.admin_managers")
    database = SimpleNamespace(users=users)
    raw_ns = SimpleNamespace(sessions=sessions)
    if employees is not None:
        raw_ns.employees = employees
    monkeypatch.setattr(module, "db", database)
    monkeypatch.setattr(module, "raw_db", raw_ns)
    monkeypatch.setattr(module, "hash_password", lambda value: f"hashed:{value}")
    return module


def test_manager_activation_window_blocks_early_disabled_and_expired_accounts():
    now = datetime.now(timezone.utc)
    assert manager_account_is_active({"is_active": True}, now)
    assert not manager_account_is_active({"is_active": False}, now)
    assert not manager_account_is_active(
        {"is_active": True, "valid_from": now + timedelta(days=1)}, now
    )
    assert not manager_account_is_active(
        {"is_active": True, "valid_until": now - timedelta(seconds=1)}, now
    )


def test_manager_password_rejects_values_beyond_bcrypt_byte_limit():
    with pytest.raises(ValidationError):
        ManagerAccountCreate(
            email="manager@example.com",
            password="كلمة" * 10,
            name="مدير",
        )


@pytest.mark.asyncio
async def test_super_admin_dependency_rejects_sub_managers(monkeypatch):
    monkeypatch.setattr(
        auth,
        "_principal_from_token",
        lambda _token: _resolved(auth.Principal(role="manager", is_super_admin=False)),
    )
    with pytest.raises(HTTPException) as error:
        await auth.require_super_admin("sub-manager-session")
    assert error.value.status_code == 403


@pytest.mark.asyncio
async def test_super_admin_can_create_tenant_and_disable_revokes_its_sessions(monkeypatch):
    users = MemoryCollection(
        [
            {
                "id": "root-id",
                "email": "root@example.com",
                "role": "manager",
                "is_super_admin": True,
            }
        ]
    )
    sessions = MemoryCollection(
        [
            {"user_id": "new-manager", "tenant_id": "new-manager", "token": "active"},
            {"user_id": "other-manager", "tenant_id": "other-manager", "token": "other"},
        ]
    )
    router = load_admin_router(monkeypatch, users, sessions)
    payload = ManagerAccountCreate(
        email="  new@example.com ",
        password="correct-horse-battery",
        name="مدير الفرع",
        organization="الفرع الأول",
    )

    created = await router.create_manager(payload)

    account = next(doc for doc in users.documents if doc.get("email") == "new@example.com")
    assert created.email == "new@example.com"
    assert created.id == account["id"] == account["tenant_id"]
    assert account["password_hash"] == "hashed:correct-horse-battery"
    assert "password_hash" not in created.model_dump()

    sessions.documents[0]["user_id"] = created.id
    sessions.documents[0]["tenant_id"] = created.id
    result = await router.update_manager(created.id, ManagerAccountUpdate(is_active=False))

    assert result.status == "disabled"
    assert result.is_active is False
    assert [doc["user_id"] for doc in sessions.documents] == ["other-manager"]


async def _resolved(value):
    return value


@pytest.mark.asyncio
async def test_manager_list_never_returns_super_admin(monkeypatch):
    users = MemoryCollection(
        [
            {"id": "root", "email": "root@example.com", "role": "manager", "is_super_admin": True},
            {
                "id": "branch",
                "tenant_id": "branch",
                "email": "branch@example.com",
                "name": "مدير الفرع",
                "role": "manager",
                "is_active": True,
                "created_at": datetime.now(timezone.utc),
            },
        ]
    )
    router = load_admin_router(monkeypatch, users, MemoryCollection())

    result = await router.list_managers()

    assert [account.id for account in result] == ["branch"]
    assert any(
        dependency.dependency is auth.require_super_admin
        for dependency in router.router.dependencies
    )


@pytest.mark.asyncio
async def test_session_is_rechecked_against_account_status_every_request(monkeypatch):
    now = datetime.now(timezone.utc)
    account = {
        "id": "manager-1",
        "tenant_id": "tenant-1",
        "email": "manager@example.com",
        "name": "مدير",
        "role": "manager",
        "is_active": True,
        "is_super_admin": False,
    }
    sessions = MemoryCollection(
        [
            {
                "token": "manager-session",
                "role": "manager",
                "user_id": "manager-1",
                "tenant_id": "tenant-1",
                "email": "manager@example.com",
                "expires_at": now + timedelta(days=1),
            }
        ]
    )
    users = MemoryCollection([account])
    monkeypatch.setattr(auth, "db", SimpleNamespace(sessions=sessions, users=users))

    principal = await auth._principal_from_token("manager-session")
    assert principal.tenant_id == "tenant-1"
    assert principal.is_super_admin is False

    users.documents[0]["is_active"] = False
    principal = await auth._principal_from_token("manager-session")
    assert principal is None
    assert sessions.documents == []


@pytest.mark.asyncio
async def test_expired_manager_session_is_rejected_and_deleted(monkeypatch):
    account = {
        "id": "manager-1",
        "tenant_id": "tenant-1",
        "email": "manager@example.com",
        "role": "manager",
        "is_active": True,
        "valid_until": datetime.now(timezone.utc) - timedelta(seconds=1),
    }
    sessions = MemoryCollection(
        [
            {
                "token": "expired-manager-session",
                "role": "manager",
                "user_id": "manager-1",
                "tenant_id": "tenant-1",
                "email": "manager@example.com",
            }
        ]
    )
    monkeypatch.setattr(
        auth, "db", SimpleNamespace(sessions=sessions, users=MemoryCollection([account]))
    )

    principal = await auth._principal_from_token("expired-manager-session")

    assert principal is None
    assert sessions.documents == []


@pytest.mark.asyncio
async def test_manager_list_includes_employee_count_per_manager(monkeypatch):
    users = MemoryCollection(
        [
            {"id": "root", "email": "root@example.com", "role": "manager", "is_super_admin": True},
            {
                "id": "mgr-1",
                "tenant_id": "mgr-1",
                "email": "m1@example.com",
                "name": "مدير 1",
                "role": "manager",
                "is_active": True,
                "created_at": datetime.now(timezone.utc),
            },
            {
                "id": "mgr-2",
                "tenant_id": "mgr-2",
                "email": "m2@example.com",
                "name": "مدير 2",
                "role": "manager",
                "is_active": True,
                "created_at": datetime.now(timezone.utc),
            },
        ]
    )
    employees = MemoryCollection(
        [
            {"id": "e1", "tenant_id": "mgr-1"},
            {"id": "e2", "tenant_id": "mgr-1"},
            {"id": "e3", "tenant_id": "mgr-2"},
            {"id": "e4", "tenant_id": "main-workspace"},
        ]
    )
    router = load_admin_router(monkeypatch, users, MemoryCollection(), employees=employees)
    result = await router.list_managers()
    counts = {item.id: item.employee_count for item in result}
    assert counts == {"mgr-1": 2, "mgr-2": 1}


@pytest.mark.asyncio
async def test_disabling_manager_revokes_and_blocks_their_employees_until_reactivated(monkeypatch):
    from fastapi import Response
    from starlette.requests import Request
    from models.auth import EmployeeLogin

    now = datetime.now(timezone.utc)
    users = MemoryCollection(
        [
            {
                "id": "mgr-1",
                "tenant_id": "mgr-1",
                "email": "m1@example.com",
                "name": "مدير الفرع",
                "role": "manager",
                "is_active": True,
                "is_super_admin": False,
                "created_at": now,
            }
        ]
    )
    employees = MemoryCollection(
        [
            {
                "id": "emp-1",
                "tenant_id": "mgr-1",
                "name": "موظف 1",
                "access_code": "MW-1111",
                "status": "active",
                "can_login": True,
                "trusted_device_id": "11111111-1111-4111-8111-111111111111",
            },
            {
                "id": "emp-other",
                "tenant_id": "mgr-2",
                "name": "موظف آخر",
                "access_code": "MW-2222",
                "status": "active",
                "can_login": True,
            },
        ]
    )
    sessions = MemoryCollection(
        [
            {
                "token": "mgr-session",
                "role": "manager",
                "user_id": "mgr-1",
                "tenant_id": "mgr-1",
                "expires_at": now + timedelta(days=1),
            },
            {
                "token": "emp-session",
                "role": "employee",
                "employee_id": "emp-1",
                "tenant_id": "mgr-1",
                "device_id": "11111111-1111-4111-8111-111111111111",
                "expires_at": now + timedelta(days=1),
            },
            {
                "token": "other-emp-session",
                "role": "employee",
                "employee_id": "emp-other",
                "tenant_id": "mgr-2",
                "expires_at": now + timedelta(days=1),
            },
        ]
    )

    admin_router = load_admin_router(monkeypatch, users, sessions, employees=employees)
    auth_router = importlib.import_module("routers.auth")
    fake_db = SimpleNamespace(
        sessions=sessions,
        users=users,
        employees=employees,
        push_tokens=MemoryCollection(),
        web_push_subscriptions=MemoryCollection(),
    )
    monkeypatch.setattr(auth, "db", fake_db)
    monkeypatch.setattr(auth_router, "db", fake_db)
    monkeypatch.setattr(auth_router, "cancel_pending_account_deletion", lambda _emp: _resolved(False))

    # Active manager allows employee session.
    assert (await auth._principal_from_token("emp-session")).employee_id == "emp-1"

    # Disable manager: revokes both manager and employee sessions in mgr-1 tenant.
    updated = await admin_router.update_manager("mgr-1", ManagerAccountUpdate(is_active=False))
    assert updated.is_active is False
    assert updated.employee_count == 1
    assert [doc["token"] for doc in sessions.documents] == ["other-emp-session"]

    # Re-check employee login is blocked with 403 while manager is disabled.
    req = Request({"type": "http", "headers": []})
    payload = EmployeeLogin(
        access_code="MW-1111",
        device_id="11111111-1111-4111-8111-111111111111",
    )
    with pytest.raises(HTTPException) as login_exc:
        await auth_router.employee_login(payload, Response(), req)
    assert login_exc.value.status_code == 403

    # Even if a session existed, _principal_from_token rejects and deletes it.
    sessions.documents.append(
        {
            "token": "stale-emp-session",
            "role": "employee",
            "employee_id": "emp-1",
            "tenant_id": "mgr-1",
            "device_id": "11111111-1111-4111-8111-111111111111",
            "expires_at": now + timedelta(days=1),
        }
    )
    assert await auth._principal_from_token("stale-emp-session") is None
    assert all(doc["token"] != "stale-emp-session" for doc in sessions.documents)

    # Re-enable manager: employee can log in again immediately.
    reactivated = await admin_router.update_manager("mgr-1", ManagerAccountUpdate(is_active=True))
    assert reactivated.is_active is True
    session_info = await auth_router.employee_login(payload, Response(), req)
    assert session_info.authenticated is True
    assert session_info.employee_id == "emp-1"
