"""Automatic live payroll synchronization for open (non-frozen) employee cycles.

Open cycles (uncreated or `draft`) always reflect live attendance, lateness, away time,
absence, manual bonuses/deductions, salary deduction requests, and employee salary/allowance
changes without waiting for an administrator to click "Generate payroll".

Cycles in `pending_receipt` or `paid` status are treated as frozen snapshots and are never
mutated automatically.
"""

from lib import db as db_mod
from lib.cycle import cycle_label, pay_cycle
from lib.dates import today_iso
from lib.payroll_rules import cycle_figures, net_of
from models.hr import PayrollItem

FROZEN_PAYROLL_STATUSES = {"pending_receipt", "paid"}


def has_live_payroll_collections(database) -> bool:
    """True when all collections needed for live cycle calculation are attached."""
    return all(
        getattr(database, name, None) is not None
        for name in ("employees", "payroll", "attendance", "leaves", "adjustments")
    )


async def live_payroll_doc_for_cycle(
    employee: dict,
    reference_date: str,
    existing_doc: dict | None = None,
    *,
    persist: bool = True,
    sync_profile: bool = False,
    database=None,
) -> dict | None:
    """Return an up-to-date payroll doc for `employee`'s cycle containing `reference_date`.

    - Frozen (`pending_receipt` / `paid`) docs are returned untouched.
    - Open `draft` docs are refreshed with live figures (and employee salary/allowances).
    - Missing open cycles for active, already-started cycles are created as `draft`.
    """
    active_db = database if database is not None else db_mod.db
    start, end = pay_cycle(employee, reference_date)
    if existing_doc is None and getattr(active_db, "payroll", None) is not None:
        existing_doc = await active_db.payroll.find_one(
            {"employee_id": employee["id"], "cycle_start": start}
        )

    if existing_doc is not None and existing_doc.get("status") in FROZEN_PAYROLL_STATUSES:
        return existing_doc

    today = today_iso()
    if existing_doc is None:
        if employee.get("status", "active") != "active":
            return None
        hire_raw = (employee.get("hire_date") or "").strip()
        if hire_raw and hire_raw > end:
            return None
        if start > today:
            return None

    if not has_live_payroll_collections(active_db):
        return existing_doc

    figures = await cycle_figures(employee, start)
    emp_base = float(employee.get("base_salary", 0))
    emp_allowances = float(employee.get("allowances", 0))

    if existing_doc is not None:
        if sync_profile or not existing_doc.get("manual_allowances"):
            allowances = emp_allowances
            manual_allowances = False
        else:
            allowances = float(existing_doc.get("allowances", emp_allowances))
            manual_allowances = True

        updates = {
            **figures,
            "base_salary": emp_base,
            "allowances": allowances,
            "manual_allowances": manual_allowances,
        }
        merged = {**existing_doc, **updates}
        updates["net"] = net_of(merged)

        if persist and any(existing_doc.get(k) != v for k, v in updates.items()):
            await active_db.payroll.update_one({"id": existing_doc["id"]}, {"$set": updates})
        return {**existing_doc, **updates}

    item = PayrollItem(
        employee_id=employee["id"],
        month=cycle_label(start),
        base_salary=emp_base,
        allowances=emp_allowances,
        deductions=0.0,
        **figures,
    )
    fresh = item.model_dump()
    fresh["manual_allowances"] = False
    fresh["net"] = net_of(fresh)
    if persist:
        await active_db.payroll.insert_one(fresh)
    return fresh


async def sync_employee_open_payroll(
    employee_or_id: dict | str,
    *,
    cycle_on: str | None = None,
    sync_profile: bool = False,
    database=None,
) -> dict | None:
    """Sync the employee's open cycle (and all open drafts if profile changed)."""
    active_db = database if database is not None else db_mod.db
    if not has_live_payroll_collections(active_db):
        return None

    if isinstance(employee_or_id, dict):
        employee = employee_or_id
    else:
        employee = await active_db.employees.find_one({"id": employee_or_id})
    if not employee:
        return None

    ref_date = cycle_on or today_iso()
    target_start, _ = pay_cycle(employee, ref_date)

    if sync_profile:
        draft_docs = await active_db.payroll.find(
            {"employee_id": employee["id"], "status": "draft"}
        ).to_list(200)
        for doc in draft_docs:
            doc_start = doc.get("cycle_start")
            if doc_start and doc_start != target_start:
                await live_payroll_doc_for_cycle(
                    employee,
                    doc_start,
                    existing_doc=doc,
                    persist=True,
                    sync_profile=True,
                    database=active_db,
                )

    return await live_payroll_doc_for_cycle(
        employee,
        ref_date,
        persist=True,
        sync_profile=sync_profile,
        database=active_db,
    )


async def sync_employee_cycle_range(
    employee_or_id: dict | str,
    start_date: str | None,
    end_date: str | None = None,
    *,
    database=None,
) -> dict | None:
    """Sync open payroll cycle(s) spanned by `start_date..end_date` (e.g. leaves)."""
    active_db = database if database is not None else db_mod.db
    if not has_live_payroll_collections(active_db) or not start_date:
        return None

    if isinstance(employee_or_id, dict):
        employee = employee_or_id
    else:
        employee = await active_db.employees.find_one({"id": employee_or_id})
    if not employee:
        return None

    first = await live_payroll_doc_for_cycle(
        employee,
        start_date,
        persist=True,
        database=active_db,
    )
    if end_date and end_date != start_date:
        end_cycle_start, _ = pay_cycle(employee, end_date)
        start_cycle_start, _ = pay_cycle(employee, start_date)
        if end_cycle_start != start_cycle_start:
            await live_payroll_doc_for_cycle(
                employee,
                end_date,
                persist=True,
                database=active_db,
            )
    return first
