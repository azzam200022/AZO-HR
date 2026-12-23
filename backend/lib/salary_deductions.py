"""Available net salary calculation and payroll sync for advance salary deductions."""

from datetime import date

from lib.attendance_calendar import _shift_ended_on_date
from lib.cycle import cycle_label, pay_cycle
from lib.dates import aware, now_time, today_iso
from lib.db import db
from lib.payroll_rules import PAID_DAYS_PER_MONTH, cycle_attendance, cycle_figures, net_of
from lib.shift import employee_shift
from models.hr import PayrollItem, SalaryDeductionRequest, SalaryDeductionSummary


def to_deduction_model(doc: dict) -> SalaryDeductionRequest:
    doc["created_at"] = aware(doc.get("created_at"))
    if doc.get("reviewed_at") is not None:
        doc["reviewed_at"] = aware(doc.get("reviewed_at"))
    return SalaryDeductionRequest(**doc)


def completed_days_in_cycle(
    employee: dict,
    cycle_start: str,
    cycle_end: str,
    attendance_docs: list[dict],
    *,
    today: str,
    now: str,
) -> int:
    """Count days completed in the cycle up to `today` (today counts after checkout or shift end)."""
    try:
        start_d = date.fromisoformat(cycle_start)
        end_d = date.fromisoformat(cycle_end)
        today_d = date.fromisoformat(today)
        hire_raw = (employee.get("hire_date") or "").strip()
        effective_start = max(start_d, date.fromisoformat(hire_raw)) if hire_raw else start_d
    except (TypeError, ValueError):
        return 0

    if today_d < effective_start or end_d < effective_start:
        return 0
    if today_d > end_d:
        return (end_d - effective_start).days + 1

    completed = (today_d - effective_start).days
    shift_start, shift_end, _ = employee_shift(employee)
    checked_out_today = any(
        (d.get("date") == today) and bool((d.get("check_out") or "").strip())
        for d in attendance_docs
    )
    if checked_out_today or _shift_ended_on_date(today, today, now, shift_start, shift_end):
        completed += 1
    return max(0, completed)


def earned_salary_for_cycle(
    monthly_salary: float,
    cycle_start: str,
    cycle_end: str,
    completed_days: int,
    *,
    hire_date: str | None = None,
) -> float:
    """Prorate monthly salary (30-day standard) across completed days, capped at 100% of full cycle."""
    if monthly_salary <= 0 or completed_days <= 0:
        return 0.0
    try:
        start_d = date.fromisoformat(cycle_start)
        end_d = date.fromisoformat(cycle_end)
        hire_raw = (hire_date or "").strip()
        effective_start = max(start_d, date.fromisoformat(hire_raw)) if hire_raw else start_d
    except (TypeError, ValueError):
        return 0.0

    cycle_total_days = (end_d - start_d).days + 1
    if effective_start == start_d and completed_days >= cycle_total_days:
        return round(monthly_salary, 2)
    ratio = min(1.0, completed_days / PAID_DAYS_PER_MONTH)
    return round(monthly_salary * ratio, 2)


async def compute_salary_deduction_summary(
    employee: dict,
    *,
    cycle_on: str | None = None,
    exclude_request_id: str | None = None,
) -> SalaryDeductionSummary:
    """Compute the employee's available net earned salary for completed days in the cycle."""
    today = today_iso()
    now = now_time()
    ref_date = cycle_on or today
    cycle_start, cycle_end = pay_cycle(employee, ref_date)

    payroll_doc = await db.payroll.find_one(
        {"employee_id": employee["id"], "cycle_start": cycle_start}
    )
    cycle_status = payroll_doc.get("status", "draft") if payroll_doc else "unpaid"

    figures = await cycle_figures(employee, cycle_start)
    docs = await cycle_attendance(employee["id"], cycle_start, cycle_end)

    base_salary = (
        float(payroll_doc.get("base_salary", employee.get("base_salary", 0)))
        if payroll_doc
        else float(employee.get("base_salary", 0))
    )
    allowances = (
        float(payroll_doc.get("allowances", employee.get("allowances", 0)))
        if payroll_doc
        else float(employee.get("allowances", 0))
    )
    manual_deductions = float(payroll_doc.get("deductions", 0)) if payroll_doc else 0.0
    bonus_total = round(float(figures.get("bonus_total", 0)), 2)
    overtime_bonus = round(float(figures.get("overtime_bonus", 0)), 2)
    late_deduction = round(float(figures.get("late_deduction", 0)), 2)
    absence_deduction = round(float(figures.get("absence_deduction", 0)), 2)
    adjustment_deductions = round(float(figures.get("adjustment_deductions", 0)), 2)

    completed_days = completed_days_in_cycle(
        employee,
        cycle_start,
        cycle_end,
        docs,
        today=today,
        now=now,
    )
    earned_salary = earned_salary_for_cycle(
        base_salary + allowances,
        cycle_start,
        cycle_end,
        completed_days,
        hire_date=employee.get("hire_date"),
    )

    current_net = round(
        max(
            0.0,
            earned_salary
            + bonus_total
            + overtime_bonus
            - manual_deductions
            - adjustment_deductions
            - late_deduction
            - absence_deduction,
        ),
        2,
    )

    pending_docs = await db.salary_deduction_requests.find(
        {
            "employee_id": employee["id"],
            "cycle_start": cycle_start,
            "status": "pending",
        }
    ).to_list(200)
    pending_total = round(
        sum(
            float(d.get("amount", 0))
            for d in pending_docs
            if not exclude_request_id or d.get("id") != exclude_request_id
        ),
        2,
    )
    available_net = round(max(0.0, current_net - pending_total), 2)

    can_request = True
    blocked_reason = ""
    if employee.get("status", "active") != "active":
        can_request = False
        blocked_reason = "حساب الموظف غير نشط حالياً."
    elif cycle_status in ("pending_receipt", "paid"):
        can_request = False
        blocked_reason = "تم اعتماد أو صرف راتب هذه الدورة بالفعل — يمكنك التقديم مع بداية الدورة الجديدة."
    elif completed_days <= 0:
        can_request = False
        blocked_reason = "لم يكتمل أي يوم عمل في دورتك الحالية بعد — سيتاح التقديم بعد إكمال يومك الأول."
    elif available_net <= 0:
        can_request = False
        blocked_reason = (
            "لا يوجد رصيد متبقٍ من مستحقات الأيام المكتملة بعد خصم التأخيرات والغياب والاستقطاعات."
        )

    return SalaryDeductionSummary(
        cycle_start=cycle_start,
        cycle_end=cycle_end,
        cycle_status=cycle_status,
        can_request=can_request,
        blocked_reason=blocked_reason,
        completed_days=completed_days,
        earned_salary=earned_salary,
        base_salary=round(base_salary, 2),
        allowances=round(allowances, 2),
        bonus_total=bonus_total,
        overtime_bonus=overtime_bonus,
        late_deduction=late_deduction,
        absence_deduction=absence_deduction,
        manual_deductions=round(manual_deductions, 2),
        adjustment_deductions=adjustment_deductions,
        pending_requests_total=pending_total,
        current_net=current_net,
        available_net=available_net,
    )


async def sync_draft_payroll_cycle(employee: dict, cycle_start: str) -> None:
    """Keep open payroll cycle aligned (updating draft or creating if ungenerated) after approval."""
    existing = await db.payroll.find_one(
        {"employee_id": employee["id"], "cycle_start": cycle_start}
    )
    if existing and existing.get("status") in ("pending_receipt", "paid"):
        return
    figures = await cycle_figures(employee, cycle_start)
    emp_base = float(employee.get("base_salary", 0))
    emp_allowances = float(employee.get("allowances", 0))
    if existing:
        allowances = (
            float(existing.get("allowances", emp_allowances))
            if existing.get("manual_allowances")
            else emp_allowances
        )
        updates = {**figures, "base_salary": emp_base, "allowances": allowances}
        merged = {**existing, **updates}
        updates["net"] = net_of(merged)
        await db.payroll.update_one({"id": existing["id"]}, {"$set": updates})
        return
    if employee.get("status", "active") != "active":
        return
    item = PayrollItem(
        employee_id=employee["id"],
        month=cycle_label(cycle_start),
        base_salary=emp_base,
        allowances=emp_allowances,
        deductions=0.0,
        **figures,
    )
    fresh = item.model_dump()
    fresh["manual_allowances"] = False
    fresh["net"] = net_of(fresh)
    await db.payroll.insert_one(fresh)
