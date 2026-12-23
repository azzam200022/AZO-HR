from datetime import datetime, timezone
import os
from urllib.parse import urlsplit

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

from lib.account_deletion import cancel_pending_account_deletion
from lib.auth import (
    MAIN_TENANT_ID,
    SESSION_COOKIE,
    SESSION_TTL_DAYS,
    Principal,
    create_session,
    current_principal,
    destroy_session,
    manager_account_is_active,
    manager_email,
    optional_principal,
    require_trusted_employee_device,
    tenant_manager_is_active,
    verify_password,
)
from lib.db import db
from lib.web_push_config import get_web_push_config
from lib.tenancy import tenant_scope
from models.auth import EmployeeLogin, LogoutResult, ManagerLogin, SessionInfo

router = APIRouter(prefix="/auth", tags=["auth"])

INVALID_MANAGER = "البريد الإلكتروني أو كلمة المرور غير صحيحة"
INVALID_EMPLOYEE = "رمز الدخول غير صحيح أو تم تعطيله"


class PushTokenRequest(BaseModel):
    token: str = Field(min_length=20, max_length=4096)


class WebPushKeys(BaseModel):
    p256dh: str = Field(min_length=1, max_length=256)
    auth: str = Field(min_length=1, max_length=256)


class WebPushEndpointRequest(BaseModel):
    endpoint: str = Field(min_length=1, max_length=2048)

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
        parsed = urlsplit(value)
        if (
            parsed.scheme != "https"
            or parsed.hostname != "fcm.googleapis.com"
            or parsed.port not in (None, 443)
            or parsed.username
            or parsed.password
            or not parsed.path.startswith("/fcm/send/")
        ):
            raise ValueError("Unsupported browser push endpoint")
        return value


class WebPushSubscriptionRequest(WebPushEndpointRequest):
    keys: WebPushKeys


def _set_cookie(response: Response, token: str, origin: str | None) -> None:
    # Capacitor and the GitHub Pages web app call the API cross-site, so those
    # exact trusted origins need SameSite=None for credentialed browser requests.
    # The cookie remains Secure and HttpOnly; all other browser clients keep Lax.
    cross_site_origins = {
        "https://localhost",
        "https://azzam200022.github.io",
    }
    same_site = "none" if origin in cross_site_origins else "lax"
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        httponly=True,
        samesite=same_site,
        secure=True,
        max_age=SESSION_TTL_DAYS * 24 * 3600,
        path="/",
    )


@router.get("/web-push-config")
async def web_push_config(response: Response):
    response.headers["Cache-Control"] = "no-store"
    config = get_web_push_config()
    return {"public_key": config[0] if config else None}


@router.post("/push-token")
async def register_push_token(
    payload: PushTokenRequest,
    principal: Principal = Depends(current_principal),
):
    """Bind this device's FCM token to the identity in its authenticated session."""
    now = datetime.now(timezone.utc)
    await db.push_tokens.update_one(
        {"token": payload.token},
        {
            "$set": {
                "role": principal.role,
                "email": principal.email,
                "employee_id": principal.employee_id if principal.role == "employee" else "",
                "updated_at": now,
            },
            "$setOnInsert": {"created_at": now},
        },
        upsert=True,
    )
    return {"ok": True}


@router.post("/web-push-subscription")
async def register_web_push_subscription(
    payload: WebPushSubscriptionRequest,
    principal: Principal = Depends(current_principal),
):
    """Bind a Chrome Web Push subscription to the signed-in identity."""
    now = datetime.now(timezone.utc)
    identity = {
        "role": principal.role,
        "email": principal.email,
        "employee_id": principal.employee_id if principal.role == "employee" else "",
    }
    await db.web_push_subscriptions.update_one(
        {"endpoint": payload.endpoint},
        {
            "$set": {
                **identity,
                "subscription": payload.model_dump(exclude_none=True),
                "updated_at": now,
            },
            "$setOnInsert": {"created_at": now},
        },
        upsert=True,
    )
    return {"ok": True}


@router.post("/web-push-subscription/unregister")
async def unregister_web_push_subscription(
    payload: WebPushEndpointRequest,
    principal: Principal = Depends(current_principal),
):
    """Remove only this signed-in identity's browser subscription."""
    query: dict = {"endpoint": payload.endpoint, "role": principal.role}
    if principal.role == "employee":
        query["employee_id"] = principal.employee_id
    else:
        query["email"] = principal.email
    result = await db.web_push_subscriptions.delete_one(query)
    return {"ok": True, "removed": result.deleted_count > 0}


@router.post("/push-token/unregister")
async def unregister_push_token(
    payload: PushTokenRequest,
    principal: Principal = Depends(current_principal),
):
    """Remove only this signed-in identity's device token."""
    query: dict = {"token": payload.token, "role": principal.role}
    if principal.role == "employee":
        query["employee_id"] = principal.employee_id
    else:
        query["email"] = principal.email
    result = await db.push_tokens.delete_one(query)
    return {"ok": True, "removed": result.deleted_count > 0}


@router.post("/manager-login", response_model=SessionInfo)
async def manager_login(payload: ManagerLogin, response: Response, request: Request):
    email = payload.email.strip().lower()
    account = await db.users.find_one({"email": email, "role": "manager"})
    if not account or not verify_password(payload.password, account.get("password_hash", "")):
        raise HTTPException(status_code=401, detail=INVALID_MANAGER)
    if not manager_account_is_active(account):
        raise HTTPException(status_code=403, detail="حساب المدير موقوف أو خارج فترة التفعيل")
    if account.get("is_super_admin") and email != manager_email():
        raise HTTPException(status_code=401, detail=INVALID_MANAGER)
    tenant_id = account.get("tenant_id") or (
        MAIN_TENANT_ID if account.get("is_super_admin") else account.get("id", "")
    )
    token = await create_session(
        "manager",
        email=email,
        user_id=account.get("id", ""),
        tenant_id=tenant_id,
    )
    _set_cookie(response, token, request.headers.get("origin"))
    return SessionInfo(
        authenticated=True,
        role="manager",
        email=email,
        name=account.get("name") or ("مدير النظام" if account.get("is_super_admin") else "مدير"),
        is_super_admin=bool(account.get("is_super_admin")),
    )


@router.post("/employee-login", response_model=SessionInfo)
async def employee_login(payload: EmployeeLogin, response: Response, request: Request):
    """Employees sign in with the access code the manager issued, or with their email +
    password when the manager has set one."""
    employee = None
    if payload.access_code:
        code = payload.access_code.strip().upper()
        employee = await db.employees.find_one({"access_code": code})
    elif payload.email and payload.password:
        matches = await db.employees.find(
            {"email": payload.email.strip().lower()}
        ).to_list(1000)
        employee = next(
            (
                found
                for found in matches
                if verify_password(payload.password, found.get("password_hash", ""))
            ),
            None,
        )
    else:
        raise HTTPException(status_code=400, detail="أدخل رمز الدخول أو البريد وكلمة المرور")

    if not employee:
        raise HTTPException(status_code=401, detail=INVALID_EMPLOYEE)
    if not employee.get("can_login", True):
        raise HTTPException(status_code=403, detail="تم تعطيل دخول هذا الحساب — راجع مدير النظام")
    if employee.get("status") != "active":
        raise HTTPException(status_code=403, detail="حساب الموظف موقوف — راجع مدير النظام")

    if not await tenant_manager_is_active(employee.get("tenant_id", "")):
        raise HTTPException(
            status_code=403,
            detail="تم إيقاف حساب المدير المسؤول عن هذا الحساب — يرجى مراجعة الإدارة",
        )
    await require_trusted_employee_device(employee, payload.device_id)
    token = await create_session(
        "employee",
        email=employee.get("email", ""),
        employee_id=employee["id"],
        device_id=payload.device_id,
        tenant_id=employee.get("tenant_id", ""),
        allow_multi_device=bool(employee.get("allow_multi_device", False)),
    )
    with tenant_scope(employee.get("tenant_id")):
        deletion_cancelled = await cancel_pending_account_deletion(employee)
    _set_cookie(response, token, request.headers.get("origin"))
    return SessionInfo(
        authenticated=True,
        role="employee",
        email=employee.get("email", ""),
        name=employee.get("name", ""),
        employee_id=employee["id"],
        account_deletion_cancelled=deletion_cancelled,
    )


@router.get("/me", response_model=SessionInfo)
async def whoami(principal: Principal | None = Depends(optional_principal)):
    """Unauthenticated callers get authenticated=false (200) — the frontend uses this to
    decide between the login screen and the app shell."""
    if not principal:
        return SessionInfo(authenticated=False, role=None)
    return SessionInfo(
        authenticated=True,
        role=principal.role,
        email=principal.email,
        name=principal.name or ("مدير النظام" if principal.role == "manager" else ""),
        employee_id=principal.employee_id,
        is_super_admin=principal.is_super_admin,
    )


@router.post("/logout", response_model=LogoutResult)
async def logout(response: Response, hr_session: str | None = Cookie(default=None)):
    await destroy_session(hr_session)
    response.delete_cookie(SESSION_COOKIE, path="/")
    return LogoutResult(ok=True)