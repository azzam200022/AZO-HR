"""Salary due-date calculation, overdue prioritization, and manager reminders."""

import asyncio
import logging
from datetime import date, timedelta

from lib.cycle import cycle_anchor, employee_pay_cycles, pay_cycle
from lib.dates import now_local, today_iso

logger = logging.getLogger(__name__)

SCHEDULER_INTERVAL_SECONDS = 60

DUE_STATUS_PRIORITY: dict[str, int] = {
    "overdue": 0,
    "due_today": 1,
    "due_tomorrow": 2,
    "upcoming": 3,
    "pending_receipt": 4,
    "paid": 5,
}


def cycle_due_date(cycle_end: str) -> str:
    """Payday is the calendar day immediately after `cycle_end` (the next cycle anchor)."""
    return (date.fromisoformat(cycle_end) + timedelta(days=1)).isoformat()


def due_tomorrow_cycle(
    employee: dict,
    payroll_docs: list[dict],
    today: str | None = None,
) -> dict | None:
    """Return the active employee's cycle due tomorrow unless already paid or pending receipt."""
    if employee.get("status") != "active":
        return None
    today_str = today or today_iso()
    try:
        today_date = date.fromisoformat(today_str)
        anchor = cycle_anchor(employee)
        if today_str < anchor:
            return None
        start, end = pay_cycle(employee, today_str)
        due_date = cycle_due_date(end)
    except (KeyError, TypeError, ValueError):
        return None

    tomorrow_str = (today_date + timedelta(days=1)).isoformat()
    if start > today_str or due_date != tomorrow_str:
        return None

    for doc in payroll_docs:
        if doc.get("cycle_start") == start and doc.get("status") in {"paid", "pending_receipt"}:
            return None

    return {
        "cycle_start": start,
        "cycle_end": end,
        "due_date": due_date,
    }


def employee_due_status(
    employee: dict,
    payroll_docs: list[dict],
    today: str | None = None,
) -> dict:
    """Compute an employee's highest-priority salary due/overdue state across pay cycles."""
    today_str = today or today_iso()
    today_date = date.fromisoformat(today_str)
    tomorrow_str = (today_date + timedelta(days=1)).isoformat()

    anchor = cycle_anchor(employee)
    cur_start, cur_end = pay_cycle(employee, today_str)
    cur_due = cycle_due_date(cur_end)

    by_start: dict[str, dict] = {
        doc["cycle_start"]: doc for doc in payroll_docs if doc.get("cycle_start")
    }

    if today_str < anchor:
        cur_doc = by_start.get(cur_start)
        cur_status = cur_doc.get("status", "draft") if cur_doc else "unpaid"
        due_status = cur_status if cur_status in {"paid", "pending_receipt"} else "upcoming"
        return {
            "due_status": due_status,
            "overdue_days": 0,
            "due_date": cur_due,
            "cycle_start": cur_start,
            "cycle_end": cur_end,
            "cycle_status": cur_status,
        }

    settled_starts = {
        start
        for start, doc in by_start.items()
        if doc.get("status") in {"paid", "pending_receipt"}
    }
    latest_settled_start = max(settled_starts) if settled_starts else None

    cycle_pairs: list[tuple[str, str]] = list(
        employee_pay_cycles(employee, today_str, limit=12)
    )
    seen_starts = {start for start, _ in cycle_pairs}
    for start, doc in by_start.items():
        if doc.get("status") == "draft" and start not in seen_starts:
            end = doc.get("cycle_end") or pay_cycle(employee, start)[1]
            cycle_pairs.append((start, end))
            seen_starts.add(start)

    # Newest completed cycle (immediately before the current open cycle)
    previous_completed_start = next(
        (start for start, end in cycle_pairs if end < today_str and start >= anchor),
        None,
    )

    eligible_unpaid: list[tuple[int, str, str, str, str]] = []
    for start, end in cycle_pairs:
        if start in settled_starts:
            continue
        doc = by_start.get(start)
        status = doc.get("status", "draft") if doc else "unpaid"
        is_explicit_draft = doc is not None and status == "draft"
        is_after_settled = latest_settled_start is not None and start > latest_settled_start
        is_recent_unsettled = latest_settled_start is None and start in {
            cur_start,
            previous_completed_start,
        }
        if not (is_explicit_draft or is_after_settled or is_recent_unsettled):
            continue

        due_date_str = cycle_due_date(end)
        days_overdue = (today_date - date.fromisoformat(due_date_str)).days
        eligible_unpaid.append((days_overdue, start, end, due_date_str, status))

    overdue_candidates = [c for c in eligible_unpaid if c[0] >= 1]
    if overdue_candidates:
        # Most overdue first; on ties, older cycle start first.
        days_overdue, start, end, due_date_str, status = max(
            overdue_candidates,
            key=lambda item: (item[0], -date.fromisoformat(item[1]).toordinal()),
        )
        return {
            "due_status": "overdue",
            "overdue_days": days_overdue,
            "due_date": due_date_str,
            "cycle_start": start,
            "cycle_end": end,
            "cycle_status": status,
        }

    due_today_candidates = [c for c in eligible_unpaid if c[3] == today_str]
    if due_today_candidates:
        _days, start, end, due_date_str, status = due_today_candidates[0]
        return {
            "due_status": "due_today",
            "overdue_days": 0,
            "due_date": due_date_str,
            "cycle_start": start,
            "cycle_end": end,
            "cycle_status": status,
        }

    due_tomorrow_candidates = [c for c in eligible_unpaid if c[3] == tomorrow_str]
    if due_tomorrow_candidates:
        _days, start, end, due_date_str, status = due_tomorrow_candidates[0]
        return {
            "due_status": "due_tomorrow",
            "overdue_days": 0,
            "due_date": due_date_str,
            "cycle_start": start,
            "cycle_end": end,
            "cycle_status": status,
        }

    cur_doc = by_start.get(cur_start)
    cur_status = cur_doc.get("status", "draft") if cur_doc else "unpaid"
    due_status = cur_status if cur_status in {"paid", "pending_receipt"} else "upcoming"
    return {
        "due_status": due_status,
        "overdue_days": 0,
        "due_date": cur_due,
        "cycle_start": cur_start,
        "cycle_end": cur_end,
        "cycle_status": cur_status,
    }


def payroll_item_due_fields(
    doc: dict,
    employee: dict | None,
    emp_payroll_docs: list[dict],
    today: str | None = None,
) -> dict:
    """Compute priority & overdue badge fields for one PayrollItem row."""
    today_str = today or today_iso()
    today_date = date.fromisoformat(today_str)
    tomorrow_str = (today_date + timedelta(days=1)).isoformat()

    status = doc.get("status", "draft")
    row_start = doc.get("cycle_start") or ""
    row_end = doc.get("cycle_end") or ""
    if not row_end and row_start and employee:
        row_end = pay_cycle(employee, row_start)[1]

    row_due_date = cycle_due_date(row_end) if row_end else ""
    if status in {"paid", "pending_receipt"}:
        return {
            "due_status": status,
            "overdue_days": 0,
            "due_date": row_due_date,
            "due_cycle_start": row_start,
            "due_cycle_end": row_end,
        }

    row_overdue_days = (
        max(0, (today_date - date.fromisoformat(row_due_date)).days)
        if row_due_date
        else 0
    )

    emp_due = (
        employee_due_status(employee, emp_payroll_docs, today_str)
        if employee and employee.get("status") == "active"
        else None
    )

    if emp_due and emp_due["overdue_days"] > row_overdue_days:
        return {
            "due_status": "overdue",
            "overdue_days": emp_due["overdue_days"],
            "due_date": emp_due["due_date"],
            "due_cycle_start": emp_due["cycle_start"],
            "due_cycle_end": emp_due["cycle_end"],
        }

    if row_overdue_days > 0:
        return {
            "due_status": "overdue",
            "overdue_days": row_overdue_days,
            "due_date": row_due_date,
            "due_cycle_start": row_start,
            "due_cycle_end": row_end,
        }

    if row_due_date == today_str:
        return {
            "due_status": "due_today",
            "overdue_days": 0,
            "due_date": row_due_date,
            "due_cycle_start": row_start,
            "due_cycle_end": row_end,
        }

    if emp_due and emp_due["due_status"] == "due_today":
        return {
            "due_status": "due_today",
            "overdue_days": 0,
            "due_date": emp_due["due_date"],
            "due_cycle_start": emp_due["cycle_start"],
            "due_cycle_end": emp_due["cycle_end"],
        }

    if row_due_date == tomorrow_str:
        return {
            "due_status": "due_tomorrow",
            "overdue_days": 0,
            "due_date": row_due_date,
            "due_cycle_start": row_start,
            "due_cycle_end": row_end,
        }

    if emp_due and emp_due["due_status"] == "due_tomorrow":
        return {
            "due_status": "due_tomorrow",
            "overdue_days": 0,
            "due_date": emp_due["due_date"],
            "due_cycle_start": emp_due["cycle_start"],
            "due_cycle_end": emp_due["cycle_end"],
        }

    return {
        "due_status": "upcoming",
        "overdue_days": 0,
        "due_date": row_due_date,
        "due_cycle_start": row_start,
        "due_cycle_end": row_end,
    }


async def run_payroll_due_reminder_cycle(
    today: str | None = None,
    *,
    database=None,
    reminder_sender=None,
) -> int:
    """Notify managers about active employees whose salary cycle is due tomorrow."""
    if database is None:
        from lib.db import db as database
    if reminder_sender is None:
        async def send_reminder(**kwargs):
            from lib.notify import notify_manager_payroll_due_tomorrow

            return await notify_manager_payroll_due_tomorrow(**kwargs)

        reminder_sender = send_reminder

    today_str = today or today_iso()
    employees = await database.employees.find({"status": "active"}).to_list(1000)
    if not employees:
        return 0

    payroll_docs = await database.payroll.find({}).to_list(5000)
    by_employee: dict[str, list[dict]] = {}
    for doc in payroll_docs:
        emp_id = doc.get("employee_id")
        if emp_id:
            by_employee.setdefault(emp_id, []).append(doc)

    attempted = 0
    for employee in employees:
        employee_id = employee.get("id")
        if not employee_id:
            continue
        due_info = due_tomorrow_cycle(
            employee,
            by_employee.get(employee_id, []),
            today_str,
        )
        if not due_info:
            continue
        await reminder_sender(
            employee=employee,
            cycle_start=due_info["cycle_start"],
            cycle_end=due_info["cycle_end"],
            due_date=due_info["due_date"],
        )
        attempted += 1
    return attempted


async def run_payroll_due_reminder_scheduler(index_task=None) -> None:
    """Poll local dates; stable notification IDs prevent duplicate alerts across restarts."""
    if index_task is not None:
        try:
            await index_task
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Payroll reminder indexes were not ready (%s)", type(exc).__name__)

    from lib.auth import manager_account_is_active
    from lib.db import db
    from lib.tenancy import tenant_scope

    while True:
        try:
            accounts = await db.users.find({"role": "manager"}).to_list(1000)
            now = now_local()
            today_str = now.date().isoformat()
            for account in accounts:
                tenant_id = account.get("tenant_id") or (
                    account.get("id") if account.get("is_super_admin") else ""
                )
                if not tenant_id or not manager_account_is_active(account, now):
                    continue
                with tenant_scope(tenant_id):
                    await run_payroll_due_reminder_cycle(today_str)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Payroll due reminder cycle failed (%s)", type(exc).__name__)
        await asyncio.sleep(SCHEDULER_INTERVAL_SECONDS)
