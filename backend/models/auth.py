"""Auth DTOs. Mirrored by hand in frontend/src/lib/types.ts."""

from datetime import datetime, timezone
import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator


class ManagerLogin(BaseModel):
    email: str
    password: str


class EmployeeLogin(BaseModel):
    access_code: str = ""
    email: str = ""
    password: str = ""
    device_id: str = Field(
        min_length=36,
        max_length=36,
        pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
    )


class SessionInfo(BaseModel):
    authenticated: bool
    role: Literal["manager", "employee"] | None = None
    email: str = ""
    name: str = ""
    employee_id: str = ""
    is_super_admin: bool = False
    account_deletion_cancelled: bool = False


class ManagerAccountCreate(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(min_length=2, max_length=120)
    phone: str = Field(default="", max_length=40)
    organization: str = Field(default="", max_length=120)
    valid_from: datetime | None = None
    valid_until: datetime | None = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("أدخل بريداً إلكترونياً صحيحاً")
        return value

    @field_validator("password")
    @classmethod
    def validate_bcrypt_password_size(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("كلمة المرور طويلة جداً")
        return value

    @field_validator("name", "phone", "organization")
    @classmethod
    def clean_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("valid_from", "valid_until")
    @classmethod
    def normalize_datetime(cls, value: datetime | None) -> datetime | None:
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value

    @model_validator(mode="after")
    def validate_activation_window(self):
        if self.valid_from and self.valid_until and self.valid_until <= self.valid_from:
            raise ValueError("تاريخ الانتهاء يجب أن يكون بعد تاريخ بدء التفعيل")
        return self


class ManagerAccountUpdate(BaseModel):
    email: str | None = Field(default=None, min_length=3, max_length=254)
    password: str | None = Field(default=None, min_length=8, max_length=128)
    name: str | None = Field(default=None, min_length=2, max_length=120)
    phone: str | None = Field(default=None, max_length=40)
    organization: str | None = Field(default=None, max_length=120)
    valid_from: datetime | None = None
    valid_until: datetime | None = None
    is_active: bool | None = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", value):
            raise ValueError("أدخل بريداً إلكترونياً صحيحاً")
        return value

    @field_validator("password")
    @classmethod
    def validate_bcrypt_password_size(cls, value: str | None) -> str | None:
        if value is not None and len(value.encode("utf-8")) > 72:
            raise ValueError("كلمة المرور طويلة جداً")
        return value

    @field_validator("name", "phone", "organization")
    @classmethod
    def clean_optional_text(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None

    @field_validator("valid_from", "valid_until")
    @classmethod
    def normalize_datetime(cls, value: datetime | None) -> datetime | None:
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


class ManagerAccountView(BaseModel):
    id: str
    email: str
    name: str
    phone: str = ""
    organization: str = ""
    is_active: bool
    status: Literal["active", "scheduled", "expired", "disabled"]
    valid_from: datetime | None = None
    valid_until: datetime | None = None
    employee_count: int = 0
    created_at: datetime


class LogoutResult(BaseModel):
    ok: bool


class AccessCodeResult(BaseModel):
    employee_id: str
    access_code: str


class SetPasswordPayload(BaseModel):
    password: str = Field(min_length=6)


class DeviceChangeRequestView(BaseModel):
    id: str
    employee_id: str
    employee_name: str
    device_hint: str
    created_at: datetime


class DeviceChangeDecision(BaseModel):
    id: str
    status: Literal["approved", "rejected"]