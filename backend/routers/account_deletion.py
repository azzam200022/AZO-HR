"""Self-service account deletion for Google Play and in-app requests."""

import hashlib
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from lib.account_deletion import cancel_pending_account_deletion
from lib.auth import Principal, require_employee, verify_password
from lib.db import db
from lib.notify import notify_manager_event
from lib.tenancy import tenant_scope

router = APIRouter(tags=["account-deletion"])
DELETION_GRACE_DAYS = 30


class DeletionRequestIn(BaseModel):
    reason: str = Field(default="", max_length=500)


class PublicDeletionRequestIn(BaseModel):
    contact: str = Field(min_length=3, max_length=160)
    credential: str
    reason: str = Field(default="", max_length=500)


class DeletionRequestOut(BaseModel):
    id: str
    status: str
    created_at: str
    scheduled_for: str = ""


async def _save(employee: dict, source: str, contact: str, reason: str) -> DeletionRequestOut:
    created_at = datetime.now(timezone.utc)
    scheduled_for = created_at + timedelta(days=DELETION_GRACE_DAYS)
    record = DeletionRequestOut(
        id=str(uuid.uuid4()),
        status="pending",
        created_at=created_at.isoformat(),
        scheduled_for=scheduled_for.isoformat(),
    )
    await db.account_deletion_requests.insert_one(
        {
            **record.model_dump(),
            "employee_id": employee["id"],
            "name": employee.get("name", ""),
            "contact": contact,
            "reason": reason,
            "source": source,
        }
    )
    await notify_manager_event(
        kind="account_deletion",
        employee=employee,
        message=(
            f"طلب {employee.get('name') or 'الموظف'} حذف حسابه. سيُحذف الحساب تلقائياً بعد "
            f"{DELETION_GRACE_DAYS} يوماً ما لم يُلغَ الطلب؛ لا تتطلب العملية موافقة المدير."
        ),
    )
    return record


@router.get("/me/account-deletion", response_model=DeletionRequestOut | None)
async def my_deletion_request(principal: Principal = Depends(require_employee)):
    doc = await db.account_deletion_requests.find_one(
        {"employee_id": principal.employee_id, "status": "pending"},
        sort=[("created_at", -1)],
    )
    return DeletionRequestOut(**doc) if doc else None


@router.post("/me/account-deletion", response_model=DeletionRequestOut, status_code=201)
async def request_my_deletion(
    payload: DeletionRequestIn, principal: Principal = Depends(require_employee)
):
    existing = await db.account_deletion_requests.find_one(
        {"employee_id": principal.employee_id, "status": "pending"}
    )
    if existing:
        return DeletionRequestOut(**existing)
    processing = await db.account_deletion_requests.find_one(
        {"employee_id": principal.employee_id, "status": "processing"}
    )
    if processing:
        raise HTTPException(status_code=409, detail="بدأ تنفيذ حذف الحساب ولا يمكن إنشاء طلب جديد")
    employee = await db.employees.find_one({"id": principal.employee_id}) or {
        "id": principal.employee_id,
        "name": principal.name,
        "tenant_id": principal.tenant_id,
    }
    contact = employee.get("email") or employee.get("phone") or ""
    return await _save(employee, "app", contact, payload.reason.strip())


@router.post("/me/account-deletion/cancel")
async def cancel_my_deletion(principal: Principal = Depends(require_employee)):
    employee = await db.employees.find_one({"id": principal.employee_id}) or {
        "id": principal.employee_id,
        "name": principal.name,
        "tenant_id": principal.tenant_id,
    }
    cancelled = await cancel_pending_account_deletion(employee)
    return {"cancelled": cancelled}


def _credential_matches(employee: dict, credential: str) -> bool:
    if not credential or len(credential) > 128:
        return False
    access_code = (employee.get("access_code") or "").strip().upper()
    if access_code and secrets.compare_digest(credential.strip().upper(), access_code):
        return True
    return verify_password(credential, employee.get("password_hash", ""))


@router.post("/public/account-deletion", response_model=DeletionRequestOut, status_code=201)
async def request_public_deletion(payload: PublicDeletionRequestIn):
    """Public web resource; verify the employee's existing credential without storing it."""
    contact = payload.contact.strip()
    if not contact or len(payload.credential) > 128:
        raise HTTPException(status_code=401, detail="تعذر التحقق من بيانات الحساب")
    now = datetime.now(timezone.utc)
    contact_hash = hashlib.sha256(contact.casefold().encode("utf-8")).hexdigest()
    recent_attempts = await db.account_deletion_attempts.find(
        {"contact_hash": contact_hash, "created_at": {"$gt": now - timedelta(minutes=15)}}
    ).to_list(5)
    await db.account_deletion_attempts.insert_one(
        {"contact_hash": contact_hash, "created_at": now}
    )
    if len(recent_attempts) >= 5:
        raise HTTPException(status_code=429, detail="كثرت محاولات التحقق؛ أعد المحاولة بعد 15 دقيقة")
    candidates = await db.employees.find(
        {
            "$or": [
                {"email": {"$regex": f"^{re.escape(contact)}$", "$options": "i"}},
                {"phone": contact},
            ]
        }
    ).to_list(1000)
    verified = [
        candidate for candidate in candidates if _credential_matches(candidate, payload.credential)
    ]
    if not verified:
        raise HTTPException(status_code=401, detail="تعذر التحقق من بيانات الحساب")
    if len(verified) > 1:
        raise HTTPException(
            status_code=409,
            detail="توجد حسابات متعددة بهذه البيانات؛ سجّل الدخول إلى الحساب المطلوب ثم أرسل الطلب من التطبيق.",
        )
    employee = verified[0]
    tenant_id = employee.get("tenant_id", "")
    if not tenant_id:
        raise HTTPException(status_code=409, detail="تعذر تحديد جهة العمل لهذا الحساب")
    with tenant_scope(tenant_id):
        existing = await db.account_deletion_requests.find_one(
            {"employee_id": employee["id"], "status": "pending"}
        )
        if existing:
            return DeletionRequestOut(**existing)
        processing = await db.account_deletion_requests.find_one(
            {"employee_id": employee["id"], "status": "processing"}
        )
        if processing:
            raise HTTPException(status_code=409, detail="بدأ تنفيذ حذف الحساب ولا يمكن إنشاء طلب جديد")
        return await _save(
            employee,
            "web",
            contact,
            payload.reason.strip(),
        )
