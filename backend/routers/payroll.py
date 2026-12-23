from fastapi import APIRouter, Depends, HTTPException

from lib.auth import require_manager
from lib.cycle import cycle_label, employee_pay_cycles, pay_cycle
from lib.dates import aware, current_month, now_utc, today_iso
from lib.db import db
from lib.notify import notify_employee_event
from lib.payroll_due import (
    DUE_STATUS_PRIORITY,
    employee_due_status,
    payroll_item_due_fields,
)
from lib.payroll_rules import cycle_figures, net_of
from lib.payroll_sync import live_payroll_doc_for_cycle
from models.hr import (
    EmployeePayrollCycle,
    EmployeePayrollDueSummary,
    GenerateResult,
    PayrollCyclePay,
    PayrollGenerate,
    PayrollItem,
    PayrollItemView,
    PayrollUpdate,
)

router = APIRouter(prefix="/payroll", tags=["payroll"], dependencies=[Depends(require_manager)])


def _to_model(doc: dict) -> PayrollItem:
    doc["created_at"] = aware(doc.get("created_at"))
    for field in ("payment_approved_at", "paid_at", "received_at"):
        if doc.get(field) is not None:
            doc[field] = aware(doc.get(field))
    return PayrollItem(**doc)


def _reference_date(month: str) -> str:
    """A date inside the requested month, used to locate each employee's own cycle."""
    today = today_iso()
    return today if today.startswith(month) else f"{month}-15"


async def _notify_payroll_pending_receipt(employee: dict, fresh: dict) -> None:
    cycle_start = fresh.get("cycle_start") or fresh.get("month", "")
    cycle_end = fresh.get("cycle_end") or cycle_start
    await notify_employee_event(
        kind="payroll",
        employee=employee,
        date=cycle_end or today_iso(),
        message=(
            f"اعتمدت الإدارة دفع راتبك للدورة {cycle_start} إلى {cycle_end} "
            f"بصافي {fresh.get('net', 0):,.0f} د.ع. — يرجى الضغط على «تم الاستلام» لإتمام الدفع."
        ),
    )


def _to_view_model(doc: dict) -> PayrollItemView:
    if doc.get("created_at") is not None:
        doc["created_at"] = aware(doc["created_at"])
    else:
        doc.pop("created_at", None)
    for field in ("payment_approved_at", "paid_at", "received_at"):
        if doc.get(field) is not None:
            doc[field] = aware(doc[field])
    return PayrollItemView(**doc)


@router.get("", response_model=list[PayrollItemView])
async def list_payroll(month: str | None = None, employee_id: str | None = None):
    """Payslips covering the cycle each employee is in during `month`, prioritized by overdue delay."""
    month = month or current_month()
    reference = _reference_date(month)
    today = today_iso()
    emp_query: dict = {"id": employee_id} if employee_id else {}
    employees = await db.employees.find(emp_query).to_list(1000)
    payroll_query: dict = {"employee_id": employee_id} if employee_id else {}
    all_payroll_docs = await db.payroll.find(payroll_query).to_list(5000)
    payroll_by_emp: dict[str, list[dict]] = {}
    for pdoc in all_payroll_docs:
        emp_id = pdoc.get("employee_id")
        if emp_id:
            payroll_by_emp.setdefault(emp_id, []).append(pdoc)

    enriched: list[tuple[tuple, dict]] = []
    for emp in employees:
        start, _end = pay_cycle(emp, reference)
        emp_docs = payroll_by_emp.get(emp["id"], [])
        doc = next((d for d in emp_docs if d.get("cycle_start") == start), None)
        doc = await live_payroll_doc_for_cycle(
            emp,
            reference,
            existing_doc=doc,
            persist=True,
            database=db,
        )
        if not doc:
            continue
        updated_emp_docs = [d for d in emp_docs if d.get("cycle_start") != start]
        updated_emp_docs.append(doc)
        due_fields = payroll_item_due_fields(doc, emp, updated_emp_docs, today)
        row = {**doc, **due_fields}
        sort_key = (
            DUE_STATUS_PRIORITY.get(due_fields["due_status"], 99),
            -int(due_fields["overdue_days"]),
            -float(doc.get("net", 0)),
            emp.get("name", ""),
        )
        enriched.append((sort_key, row))

    enriched.sort(key=lambda pair: pair[0])
    return [_to_view_model(row) for _, row in enriched]


@router.get("/due-overview", response_model=list[EmployeePayrollDueSummary])
async def payroll_due_overview():
    """Return active employees prioritized by overdue salary delay (most overdue first)."""
    today = today_iso()
    employees = await db.employees.find({"status": "active"}).to_list(1000)
    all_payroll_docs = await db.payroll.find({}).to_list(5000)
    payroll_by_emp: dict[str, list[dict]] = {}
    for pdoc in all_payroll_docs:
        emp_id = pdoc.get("employee_id")
        if emp_id:
            payroll_by_emp.setdefault(emp_id, []).append(pdoc)

    rows: list[tuple[tuple, EmployeePayrollDueSummary]] = []
    for emp in employees:
        emp_docs = payroll_by_emp.get(emp["id"], [])
        due = employee_due_status(emp, emp_docs, today)
        summary = EmployeePayrollDueSummary(
            employee_id=emp["id"],
            employee_name=emp.get("name", ""),
            job_title=emp.get("job_title", ""),
            has_photo=bool(emp.get("has_photo")),
            due_status=due["due_status"],
            overdue_days=int(due["overdue_days"]),
            due_date=due["due_date"],
            cycle_start=due["cycle_start"],
            cycle_end=due["cycle_end"],
            cycle_status=due["cycle_status"],
        )
        sort_key = (
            DUE_STATUS_PRIORITY.get(due["due_status"], 99),
            -int(due["overdue_days"]),
            emp.get("name", ""),
        )
        rows.append((sort_key, summary))

    rows.sort(key=lambda pair: pair[0])
    return [summary for _, summary in rows]


@router.get("/cycles/{employee_id}", response_model=list[EmployeePayrollCycle])
async def list_employee_cycles(employee_id: str, limit: int = 12):
    """List an employee's pay cycles (newest first) with live or settled figures and payment status."""
    emp = await db.employees.find_one({"id": employee_id})
    if not emp:
        raise HTTPException(status_code=404, detail="الموظف غير موجود")
    today = today_iso()
    current_start, _ = pay_cycle(emp, today)
    cycle_pairs = employee_pay_cycles(emp, today, limit=max(1, min(limit, 36)))
    stored_docs = await db.payroll.find({"employee_id": employee_id}).to_list(200)
    by_start: dict[str, dict] = {
        doc["cycle_start"]: doc for doc in stored_docs if doc.get("cycle_start")
    }
    seen_starts = {start for start, _ in cycle_pairs}
    for start, doc in by_start.items():
        if start not in seen_starts:
            end = doc.get("cycle_end") or pay_cycle(emp, start)[1]
            cycle_pairs.append((start, end))
            seen_starts.add(start)
    cycle_pairs.sort(key=lambda pair: pair[0], reverse=True)

    result: list[EmployeePayrollCycle] = []
    for start, end in cycle_pairs:
        doc = by_start.get(start)
        if doc and doc.get("status") in {"paid", "pending_receipt"}:
            result.append(
                EmployeePayrollCycle(
                    employee_id=emp["id"],
                    cycle_start=start,
                    cycle_end=doc.get("cycle_end") or end,
                    label=doc.get("month") or cycle_label(start),
                    is_current=(start == current_start),
                    status=doc["status"],
                    payroll_id=doc["id"],
                    base_salary=float(doc.get("base_salary", 0)),
                    allowances=float(doc.get("allowances", 0)),
                    deductions=float(doc.get("deductions", 0)),
                    late_minutes=int(doc.get("late_minutes", 0)),
                    away_minutes=int(doc.get("away_minutes", 0)),
                    late_deduction=float(doc.get("late_deduction", 0)),
                    overtime_minutes=int(doc.get("overtime_minutes", 0)),
                    overtime_bonus=float(doc.get("overtime_bonus", 0)),
                    absence_days=int(doc.get("absence_days", 0)),
                    absence_deduction=float(doc.get("absence_deduction", 0)),
                    bonus_total=float(doc.get("bonus_total", 0)),
                    adjustment_deductions=float(doc.get("adjustment_deductions", 0)),
                    archived_days=int(doc.get("archived_days", 0)),
                    net=float(doc.get("net", 0)),
                    payment_approved_at=(
                        aware(doc.get("payment_approved_at"))
                        if doc.get("payment_approved_at") is not None
                        else None
                    ),
                    paid_at=aware(doc.get("paid_at")) if doc.get("paid_at") is not None else None,
                    received_at=(
                        aware(doc.get("received_at"))
                        if doc.get("received_at") is not None
                        else None
                    ),
                )
            )
            continue

        figures = await cycle_figures(emp, start)
        if doc:
            merged = {**doc, **figures}
            result.append(
                EmployeePayrollCycle(
                    employee_id=emp["id"],
                    cycle_start=start,
                    cycle_end=figures["cycle_end"],
                    label=doc.get("month") or cycle_label(start),
                    is_current=(start == current_start),
                    status="draft",
                    payroll_id=doc["id"],
                    base_salary=float(merged.get("base_salary", 0)),
                    allowances=float(merged.get("allowances", 0)),
                    deductions=float(merged.get("deductions", 0)),
                    late_minutes=int(figures["late_minutes"]),
                    away_minutes=int(figures["away_minutes"]),
                    late_deduction=float(figures["late_deduction"]),
                    overtime_minutes=int(figures.get("overtime_minutes", 0)),
                    overtime_bonus=float(figures.get("overtime_bonus", 0)),
                    absence_days=int(figures["absence_days"]),
                    absence_deduction=float(figures["absence_deduction"]),
                    bonus_total=float(figures["bonus_total"]),
                    adjustment_deductions=float(figures["adjustment_deductions"]),
                    archived_days=int(doc.get("archived_days", 0)),
                    net=net_of(merged),
                )
            )
        else:
            preview = {
                "base_salary": float(emp.get("base_salary", 0)),
                "allowances": float(emp.get("allowances", 0)),
                "deductions": 0.0,
                **figures,
            }
            result.append(
                EmployeePayrollCycle(
                    employee_id=emp["id"],
                    cycle_start=start,
                    cycle_end=figures["cycle_end"],
                    label=cycle_label(start),
                    is_current=(start == current_start),
                    status="unpaid",
                    payroll_id=None,
                    base_salary=preview["base_salary"],
                    allowances=preview["allowances"],
                    deductions=0.0,
                    late_minutes=int(figures["late_minutes"]),
                    away_minutes=int(figures["away_minutes"]),
                    late_deduction=float(figures["late_deduction"]),
                    overtime_minutes=int(figures.get("overtime_minutes", 0)),
                    overtime_bonus=float(figures.get("overtime_bonus", 0)),
                    absence_days=int(figures["absence_days"]),
                    absence_deduction=float(figures["absence_deduction"]),
                    bonus_total=float(figures["bonus_total"]),
                    adjustment_deductions=float(figures["adjustment_deductions"]),
                    archived_days=0,
                    net=net_of(preview),
                )
            )
    return result


@router.post("/pay-cycle", response_model=PayrollItem)
async def pay_employee_cycle(payload: PayrollCyclePay):
    """Approve salary payment for an employee cycle and await employee receipt confirmation.

    The cycle is only marked `paid` and settled once the employee clicks «تم الاستلام».
    """
    emp = await db.employees.find_one({"id": payload.employee_id})
    if not emp:
        raise HTTPException(status_code=404, detail="الموظف غير موجود")
    start, _end = pay_cycle(emp, payload.cycle_start)
    if start != payload.cycle_start:
        raise HTTPException(status_code=400, detail="تاريخ بداية الدورة غير مطابق لدورة الموظف")

    current = await db.payroll.find_one(
        {"employee_id": emp["id"], "cycle_start": start}
    )
    if current and current.get("status") == "paid":
        raise HTTPException(status_code=409, detail="تم دفع هذه الدورة وتأكيد استلامها مسبقاً")
    if current and current.get("status") == "pending_receipt":
        raise HTTPException(
            status_code=409,
            detail="تم اعتماد الدفع لهذه الدورة وهو بانتظار تأكيد استلام الموظف",
        )

    figures = await cycle_figures(emp, start)
    approved_at = now_utc()

    if current is not None:
        updates: dict = {
            **figures,
            "status": "pending_receipt",
            "payment_approved_at": approved_at,
            "paid_at": None,
            "received_at": None,
        }
        if payload.allowances is not None:
            updates["allowances"] = payload.allowances
        if payload.deductions is not None:
            updates["deductions"] = payload.deductions
        merged = {**current, **updates}
        updates["net"] = net_of(merged)
        await db.payroll.update_one({"id": current["id"]}, {"$set": updates})
        fresh = await db.payroll.find_one({"id": current["id"]})
    else:
        item = PayrollItem(
            employee_id=emp["id"],
            month=cycle_label(start),
            base_salary=emp.get("base_salary", 0),
            allowances=payload.allowances if payload.allowances is not None else emp.get("allowances", 0),
            deductions=payload.deductions if payload.deductions is not None else 0,
            status="pending_receipt",
            payment_approved_at=approved_at,
            paid_at=None,
            received_at=None,
            **figures,
        )
        fresh = item.model_dump()
        fresh["net"] = net_of(fresh)
        await db.payroll.insert_one(fresh)

    await _notify_payroll_pending_receipt(emp, fresh)
    return _to_model(fresh)


@router.post("/generate", response_model=GenerateResult)
async def generate_payroll(payload: PayrollGenerate):
    """Create/refresh one payslip per employee for THEIR cycle inside the requested month.
    Figures (lateness, away time, bonuses, deductions) are always recomputed from the
    cycle's own records; approved/paid payslips are never rewritten.
    """
    reference = _reference_date(payload.month)
    employees = await db.employees.find({"status": "active"}).to_list(1000)
    created = 0
    updated = 0
    for emp in employees:
        figures = await cycle_figures(emp, reference)
        label = cycle_label(figures["cycle_start"])
        current = await db.payroll.find_one(
            {"employee_id": emp["id"], "cycle_start": figures["cycle_start"]}
        )
        if current is None:
            item = PayrollItem(
                employee_id=emp["id"],
                month=label,
                base_salary=emp["base_salary"],
                allowances=emp["allowances"],
                deductions=0,
                **figures,
            )
            fresh = item.model_dump()
            fresh["net"] = net_of(fresh)
            await db.payroll.insert_one(fresh)
            created += 1
            continue
        if current.get("status") in {"paid", "pending_receipt"}:
            continue
        merged = {**current, **figures}
        await db.payroll.update_one(
            {"id": current["id"]}, {"$set": {**figures, "net": net_of(merged)}}
        )
        updated += 1
    return GenerateResult(month=payload.month, created=created, updated=updated)


@router.patch("/{item_id}", response_model=PayrollItem)
async def update_payroll(item_id: str, payload: PayrollUpdate):
    doc = await db.payroll.find_one({"id": item_id})
    if not doc:
        raise HTTPException(status_code=404, detail="بند المسير غير موجود")
    current_status = doc.get("status", "draft")
    if current_status == "paid":
        raise HTTPException(status_code=409, detail="هذا الراتب مدفوع وتمت تسوية دورته")
    if current_status == "pending_receipt" and payload.status != "draft":
        raise HTTPException(status_code=409, detail="هذا الراتب بانتظار تأكيد استلام الموظف")
    updates = payload.model_dump(exclude_none=True)
    notify_employee = False
    if updates:
        if updates.get("status") in {"paid", "pending_receipt"}:
            # Payment can only complete when the employee confirms receipt.
            updates["status"] = "pending_receipt"
            updates["payment_approved_at"] = now_utc()
            updates["paid_at"] = None
            updates["received_at"] = None
            notify_employee = current_status == "draft"
        elif updates.get("status") == "draft":
            updates["payment_approved_at"] = None
            updates["paid_at"] = None
            updates["received_at"] = None
        emp = await db.employees.find_one({"id": doc["employee_id"]})
        if emp and updates.get("status") != "pending_receipt" and doc.get("cycle_start"):
            figures = await cycle_figures(emp, doc["cycle_start"])
            updates.update(figures)
            updates["base_salary"] = float(emp.get("base_salary", doc.get("base_salary", 0)))
        if "allowances" in updates and emp:
            updates["manual_allowances"] = (
                abs(float(updates["allowances"]) - float(emp.get("allowances", 0))) > 1e-6
            )
        merged = {**doc, **updates}
        updates["net"] = net_of(merged)
        await db.payroll.update_one({"id": item_id}, {"$set": updates})
    fresh = await db.payroll.find_one({"id": item_id})
    if notify_employee:
        employee = await db.employees.find_one({"id": doc["employee_id"]})
        if employee:
            await _notify_payroll_pending_receipt(employee, fresh)
    return _to_model(fresh)


@router.get("/cycle/{employee_id}", response_model=dict)
async def employee_cycle(employee_id: str):
    """Current open cycle of one employee — used by the manager UI."""
    emp = await db.employees.find_one({"id": employee_id})
    if not emp:
        raise HTTPException(status_code=404, detail="الموظف غير موجود")
    start, end = pay_cycle(emp, today_iso())
    return {"cycle_start": start, "cycle_end": end, "label": cycle_label(start)}
