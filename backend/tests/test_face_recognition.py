from copy import deepcopy
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from lib.auth import Principal
from lib.face_recognition import (
    FACE_MATCH_THRESHOLD,
    euclidean_distance,
    validate_face_descriptor,
    verify_employee_face,
)
from models.hr import EmployeeCreate, EmployeeUpdate, FaceDescriptorPayload, SelfPunch


def _sample_descriptor(base: float = 0.1) -> list[float]:
    return [round(base + ((idx % 7) * 0.01), 6) for idx in range(128)]


class _MemoryCursor:
    def __init__(self, docs):
        self._docs = [deepcopy(d) for d in docs]

    async def to_list(self, limit=None):
        if limit is None:
            return [deepcopy(d) for d in self._docs]
        return [deepcopy(d) for d in self._docs[:limit]]


class _MemoryEmployees:
    def __init__(self, docs):
        self.docs = [deepcopy(d) for d in docs]

    def find(self, query=None):
        query = query or {}
        matched = []
        for doc in self.docs:
            ok = True
            for key, cond in query.items():
                if isinstance(cond, dict):
                    if cond.get("$exists") and key not in doc:
                        ok = False
                    if "$ne" in cond and doc.get(key) == cond["$ne"]:
                        ok = False
                elif doc.get(key) != cond:
                    ok = False
            if ok:
                matched.append(doc)
        return _MemoryCursor(matched)

    async def find_one(self, query):
        for doc in self.docs:
            if all(doc.get(k) == v for k, v in query.items()):
                return deepcopy(doc)
        return None

    async def update_one(self, query, update):
        for doc in self.docs:
            if all(doc.get(k) == v for k, v in query.items()):
                if "$set" in update:
                    doc.update(deepcopy(update["$set"]))
                if "$unset" in update:
                    for key in update["$unset"]:
                        doc.pop(key, None)
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)


def test_validate_face_descriptor_rejects_invalid_shapes_and_zeros():
    with pytest.raises(HTTPException) as short_err:
        validate_face_descriptor([0.1] * 64)
    assert short_err.value.status_code == 422

    with pytest.raises(HTTPException) as zero_err:
        validate_face_descriptor([0.0] * 128)
    assert zero_err.value.status_code == 422

    with pytest.raises(HTTPException) as bool_err:
        validate_face_descriptor([True] + [0.1] * 127)
    assert bool_err.value.status_code == 422

    valid = _sample_descriptor()
    assert validate_face_descriptor(valid) == valid


def test_euclidean_distance_and_verify_employee_face():
    enrolled = _sample_descriptor(0.1)
    employee = {"id": "emp-1", "face_descriptor": enrolled}

    close_candidate = [v + 0.01 for v in enrolled]
    distance = verify_employee_face(employee, close_candidate)
    assert distance is not None
    assert distance <= FACE_MATCH_THRESHOLD
    assert euclidean_distance(enrolled, enrolled) == 0.0

    far_candidate = _sample_descriptor(-0.2)
    with pytest.raises(HTTPException) as mismatch_err:
        verify_employee_face(employee, far_candidate)
    assert mismatch_err.value.status_code == 403
    assert "غير مطابقة" in mismatch_err.value.detail

    with pytest.raises(HTTPException) as missing_err:
        verify_employee_face(employee, None)
    assert missing_err.value.status_code == 403

    with pytest.raises(HTTPException) as not_enrolled_err:
        verify_employee_face({"id": "emp-2"}, enrolled, require_enrolled=True)
    assert not_enrolled_err.value.status_code == 403
    assert "لم يتم تسجيل بصمة الوجه" in not_enrolled_err.value.detail


def test_face_descriptor_payload_enforces_128_floats():
    with pytest.raises(ValidationError):
        FaceDescriptorPayload(descriptor=[0.1] * 10)
    payload = FaceDescriptorPayload(descriptor=_sample_descriptor())
    assert len(payload.descriptor) == 128


@pytest.mark.asyncio
async def test_manager_save_and_delete_face_descriptor_endpoints(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "face_recognition_test")
    from routers import employees

    collection = _MemoryEmployees(
        [
            {
                "id": "emp-1",
                "name": "أحمد علي",
                "job_title": "مهندس",
                "hire_date": "2026-10-01",
                "base_salary": 1000,
                "allowances": 0,
                "status": "active",
                "created_at": datetime.now(timezone.utc),
            }
        ]
    )
    monkeypatch.setattr(employees, "db", SimpleNamespace(employees=collection))

    descriptor = _sample_descriptor(0.12)
    saved = await employees.save_employee_face_descriptor(
        "emp-1", FaceDescriptorPayload(descriptor=descriptor)
    )
    assert saved.has_face_descriptor is True
    assert saved.face_enrolled_at is not None
    assert "face_descriptor" not in saved.model_dump()
    assert collection.docs[0]["face_descriptor"] == descriptor

    cleared = await employees.delete_employee_face_descriptor("emp-1")
    assert cleared.has_face_descriptor is False
    assert cleared.face_enrolled_at is None
    assert "face_descriptor" not in collection.docs[0]


@pytest.mark.asyncio
async def test_me_face_descriptor_and_check_in_verification(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "face_recognition_test")
    from routers import me

    enrolled = _sample_descriptor(0.15)
    collection = _MemoryEmployees(
        [
            {
                "id": "emp-1",
                "name": "نور حسن",
                "job_title": "محاسبة",
                "hire_date": "2026-10-01",
                "base_salary": 1000,
                "allowances": 0,
                "status": "active",
                "background_tracking_consent": True,
                "face_descriptor": enrolled,
            }
        ]
    )
    monkeypatch.setattr(me, "db", SimpleNamespace(employees=collection))

    called_punch = {}

    async def _fake_punch_in(employee, lat, lng, **kwargs):
        called_punch["employee_id"] = employee["id"]
        return {
            "id": "att-1",
            "employee_id": employee["id"],
            "date": "2026-11-10",
            "status": "present",
            "check_in": "08:00",
        }

    monkeypatch.setattr(me, "punch_in", _fake_punch_in)

    principal = Principal(
        role="employee",
        email="",
        name="نور حسن",
        employee_id="emp-1",
    )

    view = await me.my_face_descriptor(principal=principal)
    assert view.has_face_descriptor is True
    assert view.descriptor == enrolled

    # Mismatched face descriptor stops check-in before punch_in runs
    with pytest.raises(HTTPException) as err:
        await me.my_check_in(
            SelfPunch(face_descriptor=_sample_descriptor(-0.35)),
            principal=principal,
        )
    assert err.value.status_code == 403
    assert called_punch == {}

    # Matching face descriptor proceeds cleanly
    result = await me.my_check_in(
        SelfPunch(face_descriptor=[v + 0.005 for v in enrolled]),
        principal=principal,
    )
    assert called_punch["employee_id"] == "emp-1"
    assert result["id"] == "att-1"



@pytest.mark.asyncio
async def test_create_and_update_employee_with_face_descriptor(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "face_recognition_test")
    from pymongo.errors import DuplicateKeyError
    from routers import employees

    class _CreateEmployees(_MemoryEmployees):
        async def insert_one(self, document):
            if any(d.get("access_code") == document.get("access_code") for d in self.docs):
                raise DuplicateKeyError("dup", details={"keyPattern": {"access_code": 1}})
            self.docs.append(deepcopy(document))
            return SimpleNamespace(inserted_id=document["id"])

    collection = _CreateEmployees([])
    monkeypatch.setattr(employees, "db", SimpleNamespace(employees=collection))

    descriptor = _sample_descriptor(0.14)
    created = await employees.create_employee(
        EmployeeCreate(
            name="سارة كريم",
            job_title="مصممة",
            base_salary=900,
            hire_date="2026-11-01",
            face_descriptor=descriptor,
        )
    )
    assert created.has_face_descriptor is True
    assert created.face_enrolled_at is not None
    assert collection.docs[0]["face_descriptor"] == descriptor

    updated_desc = _sample_descriptor(0.22)
    updated = await employees.update_employee(
        created.id, EmployeeUpdate(face_descriptor=updated_desc)
    )
    assert updated.has_face_descriptor is True
    assert collection.docs[0]["face_descriptor"] == updated_desc

    cleared = await employees.update_employee(
        created.id, EmployeeUpdate(clear_face_descriptor=True)
    )
    assert cleared.has_face_descriptor is False
    assert "face_descriptor" not in collection.docs[0]



def test_verify_employee_face_rejects_unverified_liveness():
    enrolled = _sample_descriptor(0.1)
    employee = {"id": "emp-1", "face_descriptor": enrolled}
    with pytest.raises(HTTPException) as err:
        verify_employee_face(employee, enrolled, liveness_verified=False)
    assert err.value.status_code == 403
    assert "حيوية" in err.value.detail


@pytest.mark.asyncio
async def test_unique_face_per_employee_and_liveness_on_enrollment(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "face_recognition_test")
    from pymongo.errors import DuplicateKeyError
    from routers import employees

    class _CreateEmployees(_MemoryEmployees):
        async def insert_one(self, document):
            if any(d.get("access_code") == document.get("access_code") for d in self.docs):
                raise DuplicateKeyError("dup", details={"keyPattern": {"access_code": 1}})
            self.docs.append(deepcopy(document))
            return SimpleNamespace(inserted_id=document["id"])

    face_a = _sample_descriptor(0.14)
    face_b = _sample_descriptor(-0.25)
    collection = _CreateEmployees(
        [
            {
                "id": "emp-1",
                "name": "أحمد علي",
                "job_title": "مهندس",
                "hire_date": "2026-10-01",
                "base_salary": 1000,
                "allowances": 0,
                "status": "active",
                "face_descriptor": face_a,
                "created_at": datetime.now(timezone.utc),
            },
            {
                "id": "emp-2",
                "name": "زيد سالم",
                "job_title": "محاسب",
                "hire_date": "2026-10-02",
                "base_salary": 1000,
                "allowances": 0,
                "status": "active",
                "created_at": datetime.now(timezone.utc),
            },
        ]
    )
    monkeypatch.setattr(employees, "db", SimpleNamespace(employees=collection))

    # Reject static/spoofed enrollment
    with pytest.raises(HTTPException) as spoof_err:
        await employees.save_employee_face_descriptor(
            "emp-2", FaceDescriptorPayload(descriptor=face_b, liveness_verified=False)
        )
    assert spoof_err.value.status_code == 403
    assert "حيوية" in spoof_err.value.detail

    # Reject enrolling emp-1's face onto emp-2 (one unique face per employee)
    with pytest.raises(HTTPException) as dup_enroll_err:
        await employees.save_employee_face_descriptor(
            "emp-2", FaceDescriptorPayload(descriptor=[v + 0.004 for v in face_a])
        )
    assert dup_enroll_err.value.status_code == 409
    assert "لكل موظف بصمة وجه واحدة" in dup_enroll_err.value.detail

    # Reject creating a new employee with an existing employee's face
    with pytest.raises(HTTPException) as dup_create_err:
        await employees.create_employee(
            EmployeeCreate(
                name="سارة كريم",
                job_title="مصممة",
                base_salary=900,
                hire_date="2026-11-01",
                face_descriptor=face_a,
            )
        )
    assert dup_create_err.value.status_code == 409

    # Reject updating emp-2 with emp-1's face
    with pytest.raises(HTTPException) as dup_update_err:
        await employees.update_employee(
            "emp-2", EmployeeUpdate(face_descriptor=face_a)
        )
    assert dup_update_err.value.status_code == 409

    # Re-enrolling / replacing emp-1's own single face succeeds cleanly
    replaced = await employees.save_employee_face_descriptor(
        "emp-1", FaceDescriptorPayload(descriptor=face_b)
    )
    assert replaced.has_face_descriptor is True
    assert collection.docs[0]["face_descriptor"] == face_b

    # Now emp-2 can enroll face_a since emp-1 no longer uses it
    enrolled_two = await employees.save_employee_face_descriptor(
        "emp-2", FaceDescriptorPayload(descriptor=face_a)
    )
    assert enrolled_two.has_face_descriptor is True
