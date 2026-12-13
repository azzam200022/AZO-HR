"""Shared Mongo handle — import `client`/`db` from here (server.py, routers, seed.py)."""

import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING, IndexModel

from lib.tenancy import TENANT_COLLECTIONS, TenantScopedDatabase

load_dotenv(Path(__file__).parent.parent / ".env")

mongo_url = os.environ["MONGO_URL"].strip()
client = AsyncIOMotorClient(mongo_url)
raw_db = client[os.environ["DB_NAME"]]
db = TenantScopedDatabase(raw_db)

logger = logging.getLogger(__name__)

# One entry per collection: every field a route filters, sorts, or dedupes on. Applied by ensure_indexes() at startup.
INDEXES: dict[str, list[IndexModel]] = {
    "status_checks": [IndexModel([("timestamp", DESCENDING)], name="timestamp_desc")],
    "employees": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("status", ASCENDING), ("created_at", DESCENDING)], name="status_created"),
        IndexModel([("status", ASCENDING), ("hire_date", ASCENDING)], name="status_hire_date"),
        IndexModel([("access_code", ASCENDING)], name="access_code"),
        IndexModel(
            [("access_code", ASCENDING)],
            name="access_code_unique",
            unique=True,
            partialFilterExpression={"access_code": {"$type": "string", "$gt": ""}},
        ),
    ],
    "attendance": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("date", DESCENDING), ("employee_id", ASCENDING)], name="date_employee"),
        IndexModel([("employee_id", ASCENDING), ("date", DESCENDING)], name="employee_date"),
    ],
    "attendance_archive": [
        IndexModel([("id", ASCENDING)], name="id"),
        IndexModel([("date", DESCENDING), ("employee_id", ASCENDING)], name="date_employee"),
        IndexModel([("employee_id", ASCENDING), ("date", DESCENDING)], name="employee_date"),
    ],
    "leaves": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("status", ASCENDING), ("created_at", DESCENDING)], name="status_created"),
        IndexModel([("employee_id", ASCENDING), ("status", ASCENDING), ("start_date", ASCENDING), ("end_date", ASCENDING)], name="employee_status_dates"),
    ],
    "salary_deduction_requests": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("status", ASCENDING), ("created_at", DESCENDING)], name="status_created"),
        IndexModel([("employee_id", ASCENDING), ("cycle_start", ASCENDING), ("status", ASCENDING)], name="employee_cycle_status"),
    ],
    "payroll": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("month", ASCENDING), ("employee_id", ASCENDING)], name="month_employee"),
        IndexModel([("employee_id", ASCENDING), ("cycle_start", ASCENDING)], name="employee_cycle_start"),
    ],
    "locations": [IndexModel([("id", ASCENDING)], name="id", unique=True)],
    "employee_products": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel(
            [("employee_id", ASCENDING), ("created_at", DESCENDING)],
            name="employee_created",
        ),
        IndexModel(
            [("employee_id", ASCENDING), ("barcode", ASCENDING)],
            name="employee_barcode_unique",
            unique=True,
            partialFilterExpression={"barcode": {"$type": "string", "$gt": ""}},
        ),
        IndexModel([("expiry_dates.expiry_date", ASCENDING)], name="expiry_date"),
    ],
    "account_deletion_attempts": [
        IndexModel([("contact_hash", ASCENDING), ("created_at", DESCENDING)], name="deletion_attempt_window"),
        IndexModel([("created_at", ASCENDING)], name="deletion_attempt_expiry", expireAfterSeconds=900),
    ],
    "account_deletion_requests": [
        IndexModel([("status", ASCENDING), ("scheduled_for", ASCENDING)], name="deletion_due"),
        IndexModel([("employee_id", ASCENDING), ("status", ASCENDING)], name="employee_deletion_status"),
    ],
    "users": [
        IndexModel([("email", ASCENDING)], name="email", unique=True),
        IndexModel([("id", ASCENDING)], name="user_id"),
    ],
    "sessions": [
        IndexModel([("token", ASCENDING)], name="token", unique=True),
        IndexModel([("employee_id", ASCENDING)], name="employee"),
    ],
    "device_change_requests": [
        IndexModel(
            [("pending_employee_id", ASCENDING)],
            name="one_pending_request_per_employee",
            unique=True,
            sparse=True,
        ),
    ],
    "push_tokens": [
        IndexModel([("token", ASCENDING)], name="token", unique=True),
        IndexModel([("role", ASCENDING), ("employee_id", ASCENDING)], name="recipient"),
    ],
    "web_push_subscriptions": [
        IndexModel([("endpoint", ASCENDING)], name="endpoint", unique=True),
        IndexModel(
            [("role", ASCENDING), ("employee_id", ASCENDING)],
            name="employee_recipient",
        ),
        IndexModel([("role", ASCENDING), ("email", ASCENDING)], name="manager_recipient"),
    ],
    "notifications": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
    ],
}


async def ensure_indexes() -> None:
    for collection, models in INDEXES.items():
        for model in models:  # one at a time so a bad spec skips only itself
            try:
                await db[collection].create_indexes([model])
            except Exception as exc:  # never block boot on an index; the log line names what to fix
                logger.error("ensure_indexes(%s.%s): %s", collection, model.document["name"], exc)
    for collection in TENANT_COLLECTIONS:
        try:
            await raw_db[collection].create_index(
                [("tenant_id", ASCENDING)], name="tenant_id"
            )
        except Exception as exc:
            logger.error("ensure_indexes(%s.tenant_id): %s", collection, type(exc).__name__)


async def migrate_legacy_tenant(tenant_id: str) -> int:
    """Attach records created before workspace support to the configured main manager."""
    migrated = 0
    legacy_filter = {
        "$or": [
            {"tenant_id": {"$exists": False}},
            {"tenant_id": None},
            {"tenant_id": ""},
        ]
    }
    for collection in TENANT_COLLECTIONS:
        try:
            result = await raw_db[collection].update_many(
                legacy_filter, {"$set": {"tenant_id": tenant_id}}
            )
            migrated += result.modified_count
        except Exception as exc:
            logger.error("tenant migration failed for %s (%s)", collection, type(exc).__name__)
            raise
    logger.info("Attached %s legacy HR records to the main manager workspace", migrated)
    return migrated
