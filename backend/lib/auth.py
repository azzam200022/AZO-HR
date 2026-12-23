"""Authentication and authorization for the main admin, tenant managers, and employees.

The principal and workspace are re-derived from the server-side session on every request.
The client never supplies an authoritative role, employee ID, or tenant ID.
"""

import logging
import os
import secrets
import string
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import Cookie, HTTPException
from passlib.context import CryptContext
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError

from lib.db import db
from lib.tenancy import tenant_scope

SESSION_COOKIE = "hr_session"
SESSION_TTL_DAYS = 14
MAIN_TENANT_ID = "main-workspace"

logger = logging.getLogger(__name__)

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


def hash_password(raw: str) -> str:
    return pwd_context.hash(raw)


def verify_password(raw: str, hashed: str) -> bool:
    if not hashed:
        return False
    try:
        return pwd_context.verify(raw, hashed)
    except ValueError:
        return False


def manager_email() -> str:
    return (os.environ.get("MANAGER_EMAIL") or "").strip().lower()


async def ensure_manager_account() -> dict | None:
    """Provision the fixed super-admin from runtime configuration, never source code."""
    email = manager_email()
    password = os.environ.get("MANAGER_PASSWORD") or ""
    if not email or not password:
        logger.warning("MANAGER_EMAIL and MANAGER_PASSWORD must be set to provision the manager account")
        return None

    await db.users.update_one(
        {"email": email},
        {
            "$set": {
                "role": "manager",
                "is_super_admin": True,
                "is_active": True,
                "tenant_id": MAIN_TENANT_ID,
                "password_hash": hash_password(password),
            },
            "$setOnInsert": {
                "id": str(uuid.uuid4()),
                "name": "مدير النظام",
                "created_at": datetime.now(timezone.utc),
            },
        },
        upsert=True,
    )
    account = await db.users.find_one({"email": email})
    if not account:
        return None
    # Older installations may have created the configured account before user IDs existed.
    if not account.get("id"):
        account_id = str(uuid.uuid4())
        await db.users.update_one({"email": email}, {"$set": {"id": account_id}})
        account["id"] = account_id
    account["tenant_id"] = MAIN_TENANT_ID
    logger.info("Manager account provisioned from runtime configuration")
    return account


def new_access_code() -> str:
    """Short, human-readable employee login code, e.g. MW-4821."""
    return "MW-" + "".join(secrets.choice(string.digits) for _ in range(4))


def new_secret_code(prefix: str = "MW") -> str:
    alphabet = string.ascii_uppercase + string.digits
    return f"{prefix}-" + "".join(secrets.choice(alphabet) for _ in range(5))


class Principal(BaseModel):
    """Server-derived identity for the current request."""

    role: Literal["manager", "employee"]
    email: str = ""
    employee_id: str = ""  # set for employee principals only
    name: str = ""
    user_id: str = ""
    tenant_id: str = ""
    is_super_admin: bool = False


async def create_session(
    role: str,
    *,
    email: str = "",
    employee_id: str = "",
    device_id: str = "",
    user_id: str = "",
    tenant_id: str = "",
    allow_multi_device: bool = False,
) -> str:
    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    session = {
        "token": token,
        "role": role,
        "email": email,
        "employee_id": employee_id,
        "user_id": user_id,
        "tenant_id": tenant_id,
        "device_id": device_id if role == "employee" else "",
        "created_at": now,
        "expires_at": now + timedelta(days=SESSION_TTL_DAYS),
    }
    with tenant_scope(tenant_id):
        if role == "employee" and not allow_multi_device:
            employee_identity = {"role": role, "employee_id": employee_id}
            # The login is permitted only after the installation has been trusted. Once it
            # reaches this point, replace the previous session and its notification routes.
            await db.push_tokens.delete_many(employee_identity)
            await db.web_push_subscriptions.delete_many(employee_identity)
            await db.sessions.delete_many(employee_identity)
            await db.sessions.replace_one(employee_identity, session, upsert=True)
        else:
            await db.sessions.insert_one(session)
    return token


async def require_trusted_employee_device(employee: dict, device_id: str) -> None:
    with tenant_scope(employee.get("tenant_id")):
        await _require_trusted_employee_device_in_scope(employee, device_id)


async def _require_trusted_employee_device_in_scope(employee: dict, device_id: str) -> None:
    """Enroll the first installation, or require manager approval to replace it.

    Existing employee sessions without a stored installation ID are treated as an
    already-used account during rollout: a new installation must be approved rather
    than silently taking over an unknown legacy session.
    """
    if employee.get("allow_multi_device", False):
        return
    employee_id = employee["id"]
    trusted_device_id = employee.get("trusted_device_id") or ""
    if trusted_device_id == device_id:
        return

    if not trusted_device_id:
        now = datetime.now(timezone.utc)
        active_session = await db.sessions.find_one(
            {
                "role": "employee",
                "employee_id": employee_id,
                "expires_at": {"$gt": now},
            }
        )
        if not active_session:
            result = await db.employees.update_one(
                {
                    "id": employee_id,
                    "$or": [
                        {"trusted_device_id": {"$exists": False}},
                        {"trusted_device_id": None},
                        {"trusted_device_id": ""},
                    ],
                },
                {"$set": {"trusted_device_id": device_id}},
            )
            if result.modified_count:
                return

            # Another login may have won the first-device race. Re-read before deciding.
            refreshed = await db.employees.find_one({"id": employee_id})
            trusted_device_id = (refreshed or {}).get("trusted_device_id") or ""
            if trusted_device_id == device_id:
                return
            employee = refreshed or employee

    pending_query = {"pending_employee_id": employee_id}
    pending = await db.device_change_requests.find_one(pending_query)
    if pending:
        if pending.get("device_id") == device_id:
            raise HTTPException(
                status_code=403,
                detail="طلب تسجيل الدخول من هذا الجهاز قيد انتظار موافقة المدير",
            )
        raise HTTPException(
            status_code=403,
            detail="يوجد طلب دخول من جهاز آخر قيد مراجعة المدير",
        )

    request_id = str(uuid.uuid4())
    request = {
        "id": request_id,
        "employee_id": employee_id,
        "employee_name": employee.get("name", ""),
        "device_id": device_id,
        "previous_device_id": trusted_device_id,
        "status": "pending",
        # The sparse unique index permits one unresolved request per employee.
        "pending_employee_id": employee_id,
        "created_at": datetime.now(timezone.utc),
    }
    try:
        await db.device_change_requests.insert_one(request)
    except DuplicateKeyError:
        # A simultaneous attempt may have reserved the employee's single pending slot.
        pending = await db.device_change_requests.find_one(pending_query)
        if pending and pending.get("device_id") == device_id:
            raise HTTPException(
                status_code=403,
                detail="طلب تسجيل الدخول من هذا الجهاز قيد انتظار موافقة المدير",
            )
        raise HTTPException(
            status_code=403,
            detail="يوجد طلب دخول من جهاز آخر قيد مراجعة المدير",
        )

    from lib.notify import notify_manager_event

    await notify_manager_event(
        kind="device_change",
        employee=employee,
        message=f"طلب {employee.get('name', 'الموظف')} تسجيل الدخول من جهاز جديد. يلزم اعتماد المدير.",
        device_request_id=request_id,
    )
    raise HTTPException(
        status_code=403,
        detail="هذا الجهاز غير معتمد. أُرسل طلب الدخول إلى المدير؛ أعد المحاولة بعد الموافقة.",
    )


async def destroy_session(token: str | None) -> None:
    if token:
        await db.sessions.delete_one({"token": token})


async def _principal_from_token(token: str | None) -> Principal | None:
    """Re-derive the principal from the source of truth on every request, so a deleted
    employee or a revoked login code stops working immediately — not at session expiry."""
    if not token:
        return None
    session = await db.sessions.find_one({"token": token})
    if not session:
        return None

    expires = session.get("expires_at")
    if isinstance(expires, datetime):
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if expires < datetime.now(timezone.utc):
            await db.sessions.delete_one({"token": token})
            return None

    if session["role"] == "manager":
        account_query = (
            {"id": session["user_id"]}
            if session.get("user_id")
            else {"email": (session.get("email") or "").lower()}
        )
        account = await db.users.find_one({**account_query, "role": "manager"})
        if not account or not manager_account_is_active(account):
            await db.sessions.delete_one({"token": token})
            return None
        if account.get("is_super_admin") and account.get("email") != manager_email():
            await db.sessions.delete_one({"token": token})
            return None
        tenant_id = account.get("tenant_id") or (
            MAIN_TENANT_ID if account.get("is_super_admin") else account.get("id", "")
        )
        session_tenant = session.get("tenant_id")
        if session_tenant and session_tenant != tenant_id:
            await db.sessions.delete_one({"token": token})
            return None
        if not session_tenant:
            await db.sessions.update_one(
                {"token": token}, {"$set": {"tenant_id": tenant_id}}
            )
        return Principal(
            role="manager",
            email=account.get("email", ""),
            name=account.get("name") or (
                "مدير النظام" if account.get("is_super_admin") else "مدير"
            ),
            user_id=account.get("id", ""),
            tenant_id=tenant_id,
            is_super_admin=bool(account.get("is_super_admin")),
        )

    employee = await db.employees.find_one({"id": session.get("employee_id")})
    if not employee or not employee.get("can_login", True) or employee.get("status") != "active":
        await db.sessions.delete_one({"token": token})
        return None
    tenant_id = employee.get("tenant_id", "")
    if not tenant_id or (session.get("tenant_id") and session["tenant_id"] != tenant_id):
        await db.sessions.delete_one({"token": token})
        return None
    if not await tenant_manager_is_active(tenant_id):
        await db.sessions.delete_one({"token": token})
        return None
    if (
        not employee.get("allow_multi_device", False)
        and employee.get("trusted_device_id")
        and session.get("device_id") != employee["trusted_device_id"]
    ):
        await db.sessions.delete_one({"token": token})
        return None
    return Principal(
        role="employee",
        employee_id=employee["id"],
        email=employee.get("email", ""),
        name=employee.get("name", ""),
        tenant_id=tenant_id,
    )


async def tenant_manager_is_active(tenant_id: str) -> bool:
    """Return whether the workspace manager for `tenant_id` is currently active."""
    if not tenant_id:
        return False
    managers = await db.users.find(
        {"role": "manager", "tenant_id": tenant_id}
    ).to_list(20)
    if not managers and tenant_id == MAIN_TENANT_ID:
        managers = await db.users.find(
            {"role": "manager", "is_super_admin": True}
        ).to_list(5)
    if not managers:
        return False
    return any(manager_account_is_active(account) for account in managers)


def manager_account_is_active(account: dict, now: datetime | None = None) -> bool:
    """Return whether a manager is enabled and within their activation window."""
    if account.get("is_active") is False:
        return False
    current = now or datetime.now(timezone.utc)
    for key, is_expired in (
        ("valid_from", lambda value: current < value),
        ("valid_until", lambda value: current >= value),
    ):
        value = account.get(key)
        if not isinstance(value, datetime):
            continue
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        if is_expired(value):
            return False
    return True


async def current_principal(hr_session: str | None = Cookie(default=None)) -> Principal:
    """Any authenticated principal. Fail-closed: no valid session → 401."""
    principal = await _principal_from_token(hr_session)
    if not principal:
        raise HTTPException(status_code=401, detail="الجلسة غير صالحة — يرجى تسجيل الدخول")
    return principal


async def optional_principal(hr_session: str | None = Cookie(default=None)) -> Principal | None:
    return await _principal_from_token(hr_session)


async def require_manager(hr_session: str | None = Cookie(default=None)) -> Principal:
    """Manager-only surface: the whole management console."""
    principal = await _principal_from_token(hr_session)
    if not principal:
        raise HTTPException(status_code=401, detail="الجلسة غير صالحة — يرجى تسجيل الدخول")
    if principal.role != "manager":
        raise HTTPException(status_code=403, detail="هذه الصفحة مخصصة لمدير النظام فقط")
    return principal


async def require_super_admin(hr_session: str | None = Cookie(default=None)) -> Principal:
    principal = await _principal_from_token(hr_session)
    if not principal:
        raise HTTPException(status_code=401, detail="الجلسة غير صالحة — يرجى تسجيل الدخول")
    if principal.role != "manager" or not principal.is_super_admin:
        raise HTTPException(status_code=403, detail="هذه الخدمة مخصصة للمدير الرئيسي")
    return principal


async def require_employee(hr_session: str | None = Cookie(default=None)) -> Principal:
    """Employee self-service surface. The employee_id comes from the session, never the client."""
    principal = await _principal_from_token(hr_session)
    if not principal:
        raise HTTPException(status_code=401, detail="الجلسة غير صالحة — يرجى تسجيل الدخول")
    if principal.role != "employee":
        raise HTTPException(status_code=403, detail="هذه الخدمة مخصصة لحسابات الموظفين")
    return principal