"""Available net salary calculation and payroll sync for advance salary deductions."""

from lib.cycle import pay_cycle
from lib.dates import aware, today_iso
from lib.db import db
from lib.payroll_rules import cycle_figures, net_of
from models.hr import SalaryDeductionRequest, SalaryDeductionSummary


def to_deduction_model(doc: dict) -> SalaryDeductionRequest:
    doc["created_at"] = aware(doc.get("created_at"))
    if doc.get("reviewed_at") is not None:
        doc["reviewed_at"] = aware(doc.get("reviewed_at"))
    return SalaryDeductionRequest(**doc)


async def compute_salary_deduction_summary(
    employee: dict,
    *,
    cycle_on: str | None = None,
    exclude_request_id: str | None = None,
) -> SalaryDeductionSummary:
    """Compute the employee's available net salary for the specified (or current) cycle."""
    ref_date = cycle_on or today_iso()
    cycle_start, cycle_end = pay_cycle(employee, ref_date)

    payroll_doc = await db.payroll.find_one(
        {"employee_id": employee["id"], "cycle_start": cycle_start}
    )
    cycle_status = payroll_doc.get("status", "draft") if payroll_doc else "unpaid"

    figures = await cycle_figures(employee, cycle_start)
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

    current_net = round(
        net_of(
            {
                "base_salary": base_salary,
                "allowances": allowances,
                "deductions": manual_deductions,
                **figures,
            }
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
    elif available_net <= 0:
        can_request = False
        blocked_reason = "لا يوجد رصيد متبقٍ من صافي الراتب المتاح في هذه الدورة."

    return SalaryDeductionSummary(
        cycle_start=cycle_start,
        cycle_end=cycle_end,
        cycle_status=cycle_status,
        can_request=can_request,
        blocked_reason=blocked_reason,
        base_salary=round(base_salary, 2),
        allowances=round(allowances, 2),
        bonus_total=round(float(figures.get("bonus_total", 0)), 2),
        late_deduction=round(float(figures.get("late_deduction", 0)), 2),
        absence_deduction=round(float(figures.get("absence_deduction", 0)), 2),
        manual_deductions=round(manual_deductions, 2),
        adjustment_deductions=round(float(figures.get("adjustment_deductions", 0)), 2),
        pending_requests_total=pending_total,
        current_net=current_net,
        available_net=available_net,
    )


async def sync_draft_payroll_cycle(employee: dict, cycle_start: str) -> None:
    """Keep any existing draft payroll item aligned immediately after approving an advance deduction."""
    draft = await db.payroll.find_one(
        {"employee_id": employee["id"], "cycle_start": cycle_start, "status": "draft"}
    )
    if not draft:
        return
    figures = await cycle_figures(employee, cycle_start)
    merged = {**draft, **figures}
    updates = {**figures, "net": net_of(merged)}
    await db.payroll.update_one({"id": draft["id"]}, {"$set": updates})
