"""Schedule and execute employee-requested account deletion."""

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from lib.tenancy import tenant_scope

logger = logging.getLogger(__name__)
DELETION_GRACE_PERIOD = timedelta(days=30)
SCHEDULER_INTERVAL_SECONDS = 60
PROCESSING_RECOVERY_AFTER = timedelta(minutes=30)


def _as_utc_datetime(value) -> datetime | None:
    if isinstance(value, datetime):
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
    return None


def _message_preview(message: dict) -> str:
    body = (message.get("body") or "").strip()
    if body:
        return body
    kind = (message.get("attachment") or {}).get("kind")
    if kind == "image":
        return "صورة"
    if kind == "audio":
        return "رسالة صوتية"
    return ""


async def _legacy_group_message_ids(employee: dict, database) -> list[str]:
    """Match old group messages to the sender's manager notifications.

    New group messages carry sender_employee_id. Legacy messages only saved a display name,
    so use the manager notification (which did save employee_id) and its timestamp/content;
    ambiguous matches are deliberately left untouched rather than deleting a coworker's post.
    """
    employee_id = employee.get("id", "")
    name = employee.get("name", "")
    if not employee_id or not name:
        return []

    candidates = await database.messages.find(
        {
            "thread": "group",
            "sender": "employee",
            "sender_name": name,
            "sender_employee_id": {"$exists": False},
        }
    ).to_list(1000)
    if not candidates:
        return []

    notes = await database.notifications.find(
        {"employee_id": employee_id, "audience": "manager", "kind": "message"}
    ).to_list(1000)
    prefix = f"{name} كتب في مجموعة الفريق: "
    notes_by_preview: dict[str, list[dict]] = {}
    for note in notes:
        text = note.get("message") or ""
        if text.startswith(prefix):
            notes_by_preview.setdefault(text[len(prefix):], []).append(note)

    candidates_by_preview: dict[str, list[dict]] = {}
    for message in candidates:
        preview = _message_preview(message)
        preview = preview[:200] + ("…" if len(preview) > 200 else "")
        candidates_by_preview.setdefault(preview, []).append(message)

    matched_ids: list[str] = []
    for preview, preview_notes in notes_by_preview.items():
        available = list(candidates_by_preview.get(preview, []))
        sort_floor = datetime.min.replace(tzinfo=timezone.utc)
        for note in sorted(preview_notes, key=lambda item: _as_utc_datetime(item.get("created_at")) or sort_floor):
            if not available:
                break
            note_at = _as_utc_datetime(note.get("created_at"))
            ranked = []
            if note_at is not None:
                for message in available:
                    message_at = _as_utc_datetime(message.get("created_at"))
                    if message_at is not None:
                        ranked.append((abs((message_at - note_at).total_seconds()), message))
            ranked.sort(key=lambda pair: pair[0])
            if ranked and ranked[0][0] <= 300 and (len(ranked) == 1 or ranked[1][0] - ranked[0][0] > 1):
                selected = ranked[0][1]
            elif len(available) == 1 and len(preview_notes) == 1:
                selected = available[0]
            else:
                continue
            message_id = selected.get("id")
            if message_id:
                matched_ids.append(message_id)
                available.remove(selected)
    return matched_ids


async def cancel_pending_account_deletion(employee: dict, *, database=None, notify: bool = True) -> bool:
    """Cancel the grace-period request after a successful employee login or explicit action."""
    if database is None:
        from lib.db import db as database
    employee_id = employee.get("id", "")
    if not employee_id:
        return False
    now = datetime.now(timezone.utc)
    result = await database.account_deletion_requests.update_many(
        {"employee_id": employee_id, "status": "pending"},
        {"$set": {"status": "cancelled", "cancelled_at": now, "employee_id": "", "name": "", "contact": "", "reason": ""}},
    )
    if not result.modified_count:
        return False
    if notify:
        try:
            from lib.notify import notify_manager_event

            await notify_manager_event(
                kind="account_deletion",
                employee=employee,
                message=f"ألغى {employee.get('name') or 'الموظف'} طلب حذف حسابه بعد تسجيل الدخول أو إلغاء الطلب.",
            )
        except Exception as exc:
            logger.warning("Could not notify manager about deletion cancellation (%s)", type(exc).__name__)
    return True


async def delete_employee_data(employee: dict, *, database=None) -> None:
    """Remove all records tied to an employee and anonymize deletion-request audit rows."""
    if database is None:
        from lib.db import db as database
    employee_id = employee.get("id", "")
    if not employee_id:
        return

    legacy_group_ids = await _legacy_group_message_ids(employee, database)
    if legacy_group_ids:
        await database.messages.delete_many({"id": {"$in": legacy_group_ids}})
    await database.messages.delete_many(
        {"$or": [{"employee_id": employee_id}, {"sender_employee_id": employee_id}]}
    )

    for collection in (
        "attendance",
        "attendance_archive",
        "leaves",
        "salary_deduction_requests",
        "payroll",
        "adjustments",
        "employee_products",
        "sessions",
        "device_change_requests",
        "push_tokens",
        "web_push_subscriptions",
        "notifications",
    ):
        try:
            target_col = database[collection]
        except KeyError:
            continue
        await target_col.delete_many({"employee_id": employee_id})

    await database.employees.delete_one({"id": employee_id})
    await database.account_deletion_requests.update_many(
        {"employee_id": employee_id},
        {
            "$set": {
                "status": "completed",
                "employee_id": "",
                "name": "",
                "contact": "",
                "reason": "",
                "completed_at": datetime.now(timezone.utc),
            },
            "$unset": {"processing_started_at": ""},
        },
    )


async def schedule_legacy_deletion_requests(*, now: datetime | None = None, database=None) -> int:
    """Give pre-feature pending requests a fresh, disclosed 30-day grace period."""
    if database is None:
        from lib.db import db as database
    current = _as_utc_datetime(now or datetime.now(timezone.utc)) or datetime.now(timezone.utc)
    docs = await database.account_deletion_requests.find(
        {"status": "pending", "scheduled_for": {"$exists": False}}
    ).to_list(1000)
    updated = 0
    for doc in docs:
        request_id = doc.get("id")
        if not request_id:
            continue
        tenant_id = doc.get("tenant_id") or ""
        if not doc.get("employee_id"):
            result = await database.account_deletion_requests.update_one(
                {"id": request_id, "status": "pending", "scheduled_for": {"$exists": False}},
                {
                    "$set": {
                        "status": "cancelled", "employee_id": "", "name": "",
                        "contact": "", "reason": "", "cancelled_at": current,
                    }
                },
            )
            updated += int(bool(result.modified_count))
            continue
        if not tenant_id:
            employee = await database.employees.find_one({"id": doc["employee_id"]})
            tenant_id = (employee or {}).get("tenant_id") or ""
        if not tenant_id:
            logger.error("Cannot schedule a legacy deletion request without a tenant ID")
            continue
        if not doc.get("tenant_id"):
            await database.account_deletion_requests.update_one(
                {"id": request_id, "status": "pending", "scheduled_for": {"$exists": False}},
                {"$set": {"tenant_id": tenant_id}},
            )
        with tenant_scope(tenant_id):
            if not doc.get("employee_id"):
                result = await database.account_deletion_requests.update_one(
                    {"id": request_id, "status": "pending", "scheduled_for": {"$exists": False}},
                    {
                        "$set": {
                            "status": "cancelled",
                            "employee_id": "",
                            "name": "",
                            "contact": "",
                            "reason": "",
                            "cancelled_at": current,
                        }
                    },
                )
            else:
                result = await database.account_deletion_requests.update_one(
                    {"id": request_id, "status": "pending", "scheduled_for": {"$exists": False}},
                    {"$set": {"scheduled_for": current + DELETION_GRACE_PERIOD, "tenant_id": tenant_id}},
                )
        updated += int(bool(result.modified_count))
    return updated


async def process_due_account_deletions(*, now: datetime | None = None, database=None) -> int:
    """Claim and execute due deletions. The cascade is idempotent and safe to retry."""
    if database is None:
        from lib.db import db as database
    current = _as_utc_datetime(now or datetime.now(timezone.utc)) or datetime.now(timezone.utc)
    await database.account_deletion_requests.update_many(
        {
            "status": "processing",
            "processing_started_at": {"$lt": current - PROCESSING_RECOVERY_AFTER},
        },
        {"$set": {"status": "pending"}, "$unset": {"processing_started_at": ""}},
    )
    due = await database.account_deletion_requests.find(
        {"status": "pending", "scheduled_for": {"$lte": current}}
    ).to_list(1000)
    completed = 0
    for request in due:
        request_id = request.get("id")
        employee_id = request.get("employee_id")
        tenant_id = request.get("tenant_id") or ""
        if not request_id:
            continue
        if not tenant_id and employee_id:
            legacy_employee = await database.employees.find_one({"id": employee_id})
            tenant_id = (legacy_employee or {}).get("tenant_id") or ""
            if not legacy_employee:
                await database.account_deletion_requests.update_one(
                    {"id": request_id, "status": "pending"},
                    {
                        "$set": {
                            "status": "completed",
                            "employee_id": "",
                            "name": "",
                            "contact": "",
                            "reason": "",
                            "completed_at": current,
                        }
                    },
                )
                completed += 1
                continue
        if not tenant_id:
            logger.error("Cannot process an account deletion without a tenant ID")
            continue
        if not request.get("tenant_id"):
            await database.account_deletion_requests.update_one(
                {"id": request_id, "status": "pending"},
                {"$set": {"tenant_id": tenant_id}},
            )
        with tenant_scope(tenant_id):
            if not employee_id:
                await database.account_deletion_requests.update_one(
                    {"id": request_id, "status": "pending"},
                    {
                        "$set": {
                            "status": "cancelled",
                            "name": "",
                            "contact": "",
                            "reason": "",
                            "cancelled_at": current,
                        }
                    },
                )
                continue
            claim = await database.account_deletion_requests.update_one(
                {
                    "id": request_id,
                    "status": "pending",
                    "scheduled_for": {"$lte": current},
                },
                {"$set": {"status": "processing", "processing_started_at": current}},
            )
        if not claim.modified_count:
            continue
        try:
            with tenant_scope(tenant_id):
                employee = await database.employees.find_one({"id": employee_id}) or {
                    "id": employee_id,
                    "name": request.get("name", ""),
                    "tenant_id": tenant_id,
                }
                await delete_employee_data(employee, database=database)
            completed += 1
        except Exception as exc:
            logger.error("Account deletion job failed (%s)", type(exc).__name__)
            with tenant_scope(tenant_id):
                await database.account_deletion_requests.update_one(
                    {"id": request_id, "status": "processing"},
                    {"$set": {"status": "pending"}, "$unset": {"processing_started_at": ""}},
                )
    return completed


async def run_account_deletion_scheduler(index_task=None) -> None:
    """Process due requests every minute, retrying safely after service restarts."""
    if index_task is not None:
        try:
            await index_task
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Account-deletion indexes were not ready (%s)", type(exc).__name__)

    while True:
        try:
            await schedule_legacy_deletion_requests()
            await process_due_account_deletions()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Account-deletion cycle failed (%s)", type(exc).__name__)
        await asyncio.sleep(SCHEDULER_INTERVAL_SECONDS)
