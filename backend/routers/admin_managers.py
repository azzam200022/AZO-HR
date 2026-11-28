"""Super-admin-only lifecycle management for tenant manager accounts."""

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pymongo.errors import DuplicateKeyError

from lib.auth import hash_password, manager_account_is_active, require_super_admin
from lib.db import db, raw_db
from models.auth import ManagerAccountCreate, ManagerAccountUpdate, ManagerAccountView

router = APIRouter(
    prefix="/admin/managers",
    tags=["manager administration"],
    dependencies=[Depends(require_super_admin)],
)


def _account_status(account: dict, now: datetime | None = None) -> str:
    current = now or datetime.now(timezone.utc)
    if account.get("is_active") is False:
        return "disabled"
    valid_from = account.get("valid_from")
    if isinstance(valid_from, datetime):
        if valid_from.tzinfo is None:
            valid_from = valid_from.replace(tzinfo=timezone.utc)
        if current < valid_from:
            return "scheduled"
    valid_until = account.get("valid_until")
    if isinstance(valid_until, datetime):
        if valid_until.tzinfo is None:
            valid_until = valid_until.replace(tzinfo=timezone.utc)
        if current >= valid_until:
            return "expired"
    return "active"


def _to_view(account: dict) -> ManagerAccountView:
    return ManagerAccountView(
        id=account["id"],
        email=account.get("email", ""),
        name=account.get("name", ""),
        phone=account.get("phone", ""),
        organization=account.get("organization", ""),
        is_active=account.get("is_active", True),
        status=_account_status(account),
        valid_from=account.get("valid_from"),
        valid_until=account.get("valid_until"),
        created_at=account.get("created_at") or datetime.now(timezone.utc),
    )


@router.get("", response_model=list[ManagerAccountView])
async def list_managers():
    accounts = await db.users.find(
        {"role": "manager", "is_super_admin": {"$ne": True}}
    ).sort("created_at", -1).to_list(1000)
    return [_to_view(account) for account in accounts]


@router.post("", response_model=ManagerAccountView, status_code=201)
async def create_manager(payload: ManagerAccountCreate):
    if await db.users.find_one({"email": payload.email}):
        raise HTTPException(status_code=409, detail="هذا البريد مستخدم لحساب مدير بالفعل")

    account_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    account = {
        "id": account_id,
        "tenant_id": account_id,
        "role": "manager",
        "is_super_admin": False,
        "is_active": True,
        "email": payload.email,
        "password_hash": hash_password(payload.password),
        "name": payload.name,
        "phone": payload.phone,
        "organization": payload.organization,
        "valid_from": payload.valid_from,
        "valid_until": payload.valid_until,
        "created_at": now,
        "updated_at": now,
    }
    try:
        await db.users.insert_one(account)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="هذا البريد مستخدم لحساب مدير بالفعل")
    return _to_view(account)


@router.patch("/{manager_id}", response_model=ManagerAccountView)
async def update_manager(manager_id: str, payload: ManagerAccountUpdate):
    account = await db.users.find_one(
        {"id": manager_id, "role": "manager", "is_super_admin": {"$ne": True}}
    )
    if not account:
        raise HTTPException(status_code=404, detail="حساب المدير غير موجود")

    updates = payload.model_dump(exclude_unset=True)
    password = updates.pop("password", None)
    if password:
        updates["password_hash"] = hash_password(password)
    updates = {
        key: value
        for key, value in updates.items()
        if value is not None or key in {"valid_from", "valid_until"}
    }
    revoke_sessions = bool(
        set(updates) & {"is_active", "valid_from", "valid_until", "email", "password_hash"}
    )
    updates["updated_at"] = datetime.now(timezone.utc)

    email = updates.get("email")
    if email:
        other_account = await db.users.find_one({"email": email})
        if other_account and other_account.get("id") != manager_id:
            raise HTTPException(status_code=409, detail="هذا البريد مستخدم لحساب آخر")

    candidate = {**account, **updates}
    valid_from = candidate.get("valid_from")
    valid_until = candidate.get("valid_until")
    if valid_from and valid_until and valid_until <= valid_from:
        raise HTTPException(
            status_code=422,
            detail="تاريخ الانتهاء يجب أن يكون بعد تاريخ بدء التفعيل",
        )

    if updates:
        try:
            await db.users.update_one({"id": manager_id}, {"$set": updates})
        except DuplicateKeyError:
            raise HTTPException(status_code=409, detail="هذا البريد مستخدم لحساب آخر")

    # Credential or activation changes take effect immediately; profile edits do not log
    # the manager out unnecessarily.
    if revoke_sessions:
        await raw_db.sessions.delete_many({"user_id": manager_id})
    fresh = await db.users.find_one({"id": manager_id})
    return _to_view(fresh)
