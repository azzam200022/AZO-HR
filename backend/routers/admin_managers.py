"""Super-admin-only lifecycle management for tenant manager accounts."""

import uuid
from datetime import datetime, timezone

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pymongo.errors import DuplicateKeyError

from lib.auth import MAIN_TENANT_ID, Principal, hash_password, manager_account_is_active, require_super_admin
from lib.employee_backup import backup_http_response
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


async def _employee_counts_by_tenant(tenant_ids: list[str]) -> dict[str, int]:
    employees_col = getattr(raw_db, "employees", None)
    if employees_col is None or not tenant_ids:
        return {}
    if hasattr(employees_col, "aggregate"):
        rows = await employees_col.aggregate(
            [
                {"$match": {"tenant_id": {"$in": tenant_ids}}},
                {"$group": {"_id": "$tenant_id", "count": {"$sum": 1}}},
            ]
        ).to_list(len(tenant_ids))
        return {str(row["_id"]): int(row["count"]) for row in rows if row.get("_id")}
    docs = await employees_col.find({"tenant_id": {"$in": tenant_ids}}).to_list(10000)
    counts: dict[str, int] = {}
    for doc in docs:
        tid = doc.get("tenant_id")
        if tid:
            counts[tid] = counts.get(tid, 0) + 1
    return counts


def _to_view(account: dict, employee_count: int = 0) -> ManagerAccountView:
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
        employee_count=employee_count,
        created_at=account.get("created_at") or datetime.now(timezone.utc),
    )


@router.get("", response_model=list[ManagerAccountView])
async def list_managers():
    accounts = await db.users.find(
        {"role": "manager", "is_super_admin": {"$ne": True}}
    ).sort("created_at", -1).to_list(1000)
    tenant_ids = [account.get("tenant_id") or account["id"] for account in accounts]
    counts = await _employee_counts_by_tenant(tenant_ids)
    return [
        _to_view(account, counts.get(account.get("tenant_id") or account["id"], 0))
        for account in accounts
    ]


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
    # the manager out unnecessarily. Disabling or expiring a manager also signs out all
    # employees in their workspace until the manager is activated again.
    tenant_id = account.get("tenant_id") or manager_id
    if not manager_account_is_active(candidate):
        await raw_db.sessions.delete_many({"tenant_id": tenant_id})
        await raw_db.sessions.delete_many({"user_id": manager_id})
    elif revoke_sessions:
        await raw_db.sessions.delete_many({"user_id": manager_id})
    fresh = await db.users.find_one({"id": manager_id})
    counts = await _employee_counts_by_tenant([tenant_id])
    return _to_view(fresh, counts.get(tenant_id, 0))



async def _find_docs(collection, query: dict | None = None, limit: int = 10000) -> list[dict]:
    cursor = collection.find(query or {})
    if hasattr(cursor, "sort"):
        cursor = cursor.sort("created_at", -1)
    return await cursor.to_list(limit)


async def _find_optional_raw_docs(
    name: str, query: dict | None = None, limit: int = 50000
) -> list[dict]:
    try:
        collection = getattr(raw_db, name, None)
    except KeyError:
        return []
    if collection is None:
        return []
    return await collection.find(query or {}).to_list(limit)


@router.get("/employees-backup", response_class=Response)
async def export_all_organizations_employees_backup(
    format: Literal["xlsx", "csv", "json"] = Query(default="xlsx"),
    principal: Principal = Depends(require_super_admin),
):
    """Super-admin read-only backup of employees, payroll adjustments, attendance, and leaves across all organizations."""
    accounts = await _find_docs(db.users, {"role": "manager"}, 2000)
    tenants_by_id: dict[str, dict] = {}
    for account in accounts:
        tid = account.get("tenant_id") or (
            MAIN_TENANT_ID if account.get("is_super_admin") else account.get("id", "")
        )
        if tid:
            tenants_by_id[str(tid)] = {
                "organization": account.get("organization")
                or ("المساحة الرئيسية" if account.get("is_super_admin") else account.get("name", "")),
                "name": account.get("name", ""),
                "email": account.get("email", ""),
            }
    employees = await _find_docs(raw_db.employees, {}, 10000)
    locations = await _find_optional_raw_docs("locations", {}, 2000)
    adjustments = await _find_optional_raw_docs("adjustments", {}, 50000)
    attendance = await _find_optional_raw_docs("attendance", {}, 100000)
    attendance_archive = await _find_optional_raw_docs("attendance_archive", {}, 100000)
    leaves = await _find_optional_raw_docs("leaves", {}, 25000)
    payroll_items = await _find_optional_raw_docs("payroll", {}, 50000)
    exported_by = (
        f"{principal.name} ({principal.email})" if principal.email else principal.name or "المدير الرئيسي"
    )
    return backup_http_response(
        employees=employees,
        locations=locations,
        adjustments=adjustments,
        attendance=attendance,
        attendance_archive=attendance_archive,
        leaves=leaves,
        payroll_items=payroll_items,
        file_format=format,
        workspace_label="جميع المؤسسات والمساحات",
        exported_by=exported_by,
        filename_prefix="نسخة-احتياطية-شاملة-للموظفين",
        ascii_prefix="azo-all-organizations-employees-backup",
        tenants_by_id=tenants_by_id,
        include_org_columns=True,
    )


@router.get("/{manager_id}/employees-backup", response_class=Response)
async def export_manager_organization_employees_backup(
    manager_id: str,
    format: Literal["xlsx", "csv", "json"] = Query(default="xlsx"),
    principal: Principal = Depends(require_super_admin),
):
    """Super-admin read-only backup of employees, payroll adjustments, attendance, and leaves belonging to one organization manager."""
    account = await db.users.find_one(
        {"id": manager_id, "role": "manager", "is_super_admin": {"$ne": True}}
    )
    if not account:
        raise HTTPException(status_code=404, detail="حساب المدير غير موجود")
    tenant_id = str(account.get("tenant_id") or manager_id)
    tenant_query = {"tenant_id": tenant_id}
    employees = await _find_docs(raw_db.employees, tenant_query, 5000)
    locations = await _find_optional_raw_docs("locations", tenant_query, 1000)
    adjustments = await _find_optional_raw_docs("adjustments", tenant_query, 20000)
    attendance = await _find_optional_raw_docs("attendance", tenant_query, 50000)
    attendance_archive = await _find_optional_raw_docs("attendance_archive", tenant_query, 50000)
    leaves = await _find_optional_raw_docs("leaves", tenant_query, 10000)
    payroll_items = await _find_optional_raw_docs("payroll", tenant_query, 20000)
    org_label = str(account.get("organization") or account.get("name") or tenant_id)
    exported_by = (
        f"{principal.name} ({principal.email})" if principal.email else principal.name or "المدير الرئيسي"
    )
    return backup_http_response(
        employees=employees,
        locations=locations,
        adjustments=adjustments,
        attendance=attendance,
        attendance_archive=attendance_archive,
        leaves=leaves,
        payroll_items=payroll_items,
        file_format=format,
        workspace_label=org_label,
        exported_by=exported_by,
        filename_prefix=f"نسخة-احتياطية-{org_label}",
        ascii_prefix=f"azo-employees-backup-{manager_id[:8]}",
    )
