from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from pymongo.errors import DuplicateKeyError

from models.hr import EmployeeCreate


class _EmployeeCollection:
    def __init__(self, duplicate_on_insert=()):
        self.documents = []
        self.duplicate_on_insert = set(duplicate_on_insert)

    async def find_one(self, query):
        return next(
            (
                document
                for document in self.documents
                if all(document.get(key) == value for key, value in query.items())
            ),
            None,
        )

    async def insert_one(self, document):
        if document["access_code"] in self.duplicate_on_insert:
            self.duplicate_on_insert.remove(document["access_code"])
            raise DuplicateKeyError(
                "duplicate access code", details={"keyPattern": {"access_code": 1}}
            )
        self.documents.append(document)
        return SimpleNamespace(inserted_id=document["id"])


def _payload(**overrides):
    values = {
        "name": "موظف تجريبي",
        "job_title": "محاسب",
        "email": "employee@example.com",
        "base_salary": 0,
        "hire_date": "2026-11-21",
    }
    return EmployeeCreate(**(values | overrides))


@pytest.mark.asyncio
async def test_create_employee_hashes_password_and_does_not_return_it(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")

    from lib.auth import verify_password
    from routers import employees

    collection = _EmployeeCollection()
    monkeypatch.setattr(employees, "db", SimpleNamespace(employees=collection))

    result = await employees.create_employee(_payload(password="secure-pass-123"))

    saved = collection.documents[0]
    assert saved["password_hash"] != "secure-pass-123"
    assert verify_password("secure-pass-123", saved["password_hash"])
    assert "password" not in saved
    assert "password_hash" not in result.model_dump()
    assert "password" not in result.model_dump()


@pytest.mark.asyncio
async def test_create_employee_requires_email_when_password_is_set(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")

    from routers import employees

    collection = _EmployeeCollection()
    monkeypatch.setattr(employees, "db", SimpleNamespace(employees=collection))

    with pytest.raises(HTTPException) as error:
        await employees.create_employee(_payload(email="", password="secure-pass-123"))

    assert error.value.status_code == 400
    assert collection.documents == []


def test_create_employee_rejects_short_passwords():
    with pytest.raises(ValidationError):
        _payload(password="12345")


def test_employee_access_code_index_is_unique_for_nonempty_codes(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")

    from lib.db import INDEXES

    index = next(
        model
        for model in INDEXES["employees"]
        if model.document["name"] == "access_code_unique"
    )

    assert index.document["unique"] is True
    assert index.document["partialFilterExpression"] == {
        "access_code": {"$type": "string", "$gt": ""}
    }


@pytest.mark.asyncio
async def test_create_employee_without_password_keeps_access_code_login(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")

    from routers import employees

    collection = _EmployeeCollection()
    monkeypatch.setattr(employees, "db", SimpleNamespace(employees=collection))

    result = await employees.create_employee(_payload(password=""))

    assert result.access_code
    assert "password_hash" not in collection.documents[0]


@pytest.mark.asyncio
async def test_create_employee_retries_access_code_collision(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")

    from routers import employees

    collection = _EmployeeCollection(duplicate_on_insert={"MW-1111"})
    monkeypatch.setattr(employees, "db", SimpleNamespace(employees=collection))
    codes = iter(("MW-1111", "MW-2222"))
    monkeypatch.setattr(employees, "new_access_code", lambda: next(codes))

    result = await employees.create_employee(_payload())

    assert result.access_code == "MW-2222"
    assert collection.documents[0]["access_code"] == "MW-2222"


class _SelfPasswordCollection:
    def __init__(self, doc):
        self.doc = doc
        self.updated = None

    async def find_one(self, query):
        if self.doc and all(self.doc.get(key) == value for key, value in query.items()):
            return dict(self.doc)
        return None

    async def update_one(self, query, update):
        if self.doc and all(self.doc.get(key) == value for key, value in query.items()):
            for key, value in update.get("$set", {}).items():
                self.doc[key] = value
            self.updated = update
            return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)


def _principal(employee_id="emp-1"):
    from lib.auth import Principal

    return Principal(role="employee", employee_id=employee_id, tenant_id="main-workspace")


@pytest.mark.asyncio
async def test_employee_can_set_first_email_password_from_profile(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")
    from lib.auth import verify_password
    from models.hr import SelfPasswordChange
    from routers import me

    doc = {
        "id": "emp-1",
        "name": "موظف",
        "job_title": "محاسب",
        "email": " Emp@Example.com ",
        "hire_date": "2026-11-21",
        "access_code": "MW-1234",
    }
    monkeypatch.setattr(me, "db", SimpleNamespace(employees=_SelfPasswordCollection(doc)))

    result = await me.change_my_password(
        SelfPasswordChange(new_password="new-secret-99"),
        _principal(),
    )
    assert result.ok is True
    assert result.has_password is True
    assert doc["email"] == "emp@example.com"
    assert verify_password("new-secret-99", doc["password_hash"])


@pytest.mark.asyncio
async def test_employee_can_change_existing_email_password_with_current_password(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")
    from lib.auth import hash_password, verify_password
    from models.hr import SelfPasswordChange
    from routers import me

    doc = {
        "id": "emp-1",
        "name": "موظف",
        "job_title": "محاسب",
        "email": "emp@example.com",
        "hire_date": "2026-11-21",
        "access_code": "MW-1234",
        "password_hash": hash_password("old-secret-11"),
    }
    monkeypatch.setattr(me, "db", SimpleNamespace(employees=_SelfPasswordCollection(doc)))

    result = await me.change_my_password(
        SelfPasswordChange(current_password="old-secret-11", new_password="updated-secret-22"),
        _principal(),
    )
    assert result.ok is True
    assert verify_password("updated-secret-22", doc["password_hash"])
    assert not verify_password("old-secret-11", doc["password_hash"])


@pytest.mark.asyncio
async def test_employee_can_change_existing_email_password_with_access_code(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")
    from lib.auth import hash_password, verify_password
    from models.hr import SelfPasswordChange
    from routers import me

    doc = {
        "id": "emp-1",
        "name": "موظف",
        "job_title": "محاسب",
        "email": "emp@example.com",
        "hire_date": "2026-11-21",
        "access_code": "MW-9876",
        "password_hash": hash_password("old-secret-11"),
    }
    monkeypatch.setattr(me, "db", SimpleNamespace(employees=_SelfPasswordCollection(doc)))

    result = await me.change_my_password(
        SelfPasswordChange(current_password="mw-9876", new_password="code-reset-77"),
        _principal(),
    )
    assert result.ok is True
    assert verify_password("code-reset-77", doc["password_hash"])


@pytest.mark.asyncio
async def test_employee_password_change_rejects_wrong_credential_and_missing_email(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")
    from lib.auth import hash_password
    from models.hr import SelfPasswordChange
    from routers import me

    doc_with_pw = {
        "id": "emp-1",
        "name": "موظف",
        "job_title": "محاسب",
        "email": "emp@example.com",
        "hire_date": "2026-11-21",
        "access_code": "MW-1234",
        "password_hash": hash_password("old-secret-11"),
    }
    monkeypatch.setattr(me, "db", SimpleNamespace(employees=_SelfPasswordCollection(doc_with_pw)))

    with pytest.raises(HTTPException) as bad_cred:
        await me.change_my_password(
            SelfPasswordChange(current_password="wrong-password", new_password="new-secret-99"),
            _principal(),
        )
    assert bad_cred.value.status_code == 401

    doc_no_email = {
        "id": "emp-1",
        "name": "موظف",
        "job_title": "محاسب",
        "email": "",
        "hire_date": "2026-11-21",
        "access_code": "MW-1234",
    }
    monkeypatch.setattr(me, "db", SimpleNamespace(employees=_SelfPasswordCollection(doc_no_email)))

    with pytest.raises(HTTPException) as no_email:
        await me.change_my_password(
            SelfPasswordChange(new_password="new-secret-99"),
            _principal(),
        )
    assert no_email.value.status_code == 400


@pytest.mark.asyncio
async def test_my_profile_exposes_has_password_without_hash(monkeypatch):
    from datetime import datetime, timezone

    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "employee_password_test")
    from routers import me

    doc = {
        "id": "emp-1",
        "name": "موظف",
        "job_title": "محاسب",
        "email": "emp@example.com",
        "hire_date": "2026-11-21",
        "created_at": datetime.now(timezone.utc),
        "password_hash": "$2b$12$hashed",
    }
    monkeypatch.setattr(me, "db", SimpleNamespace(employees=_SelfPasswordCollection(doc)))

    profile = await me.my_profile(_principal())
    dumped = profile.model_dump()
    assert dumped["has_password"] is True
    assert "password_hash" not in dumped


def test_self_password_change_validates_length_and_bcrypt_limit():
    from models.hr import SelfPasswordChange

    with pytest.raises(ValidationError):
        SelfPasswordChange(new_password="12345")
    with pytest.raises(ValidationError):
        SelfPasswordChange(new_password="      ")
    with pytest.raises(ValidationError):
        SelfPasswordChange(new_password="كلمة" * 10)
