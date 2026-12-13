"""Manager review and automatic payroll application for employee salary deduction requests."""

from fastapi import APIRouter, Depends, HTTPException

from lib.auth import require_manager
from lib.dates import now_utc, today_iso
from lib.db import db
from lib.notify import notify_employee_event
from lib.salary_deductions import (
    compute_salary_deduction_summary,
    sync_draft_payroll_cycle,
    to_deduction_model,
)
from models.hr import (
    Adjustment,
    DeleteResult,
    SalaryDeductionRequest,
    SalaryDeductionReview,
)

router = APIRouter(
    prefix="/salary-deductions",
    tags=["salary-deductions"],
    dependencies=[Depends(require_manager)],
)


@router.get("", response_model=list[SalaryDeductionRequest])
async def list_salary_deductions(
    status: str | None = None,
    employee_id: str | None = None,
):
    query: dict = {}
    if status:
        query["status"] = status
    if employee_id:
        query["employee_id"] = employee_id
    docs = await db.salary_deduction_requests.find(query).sort("created_at", -1).to_list(1000)
    emp_ids = sorted({str(d.get("employee_id") or "") for d in docs if d.get("employee_id")})
    employees_by_id: dict[str, dict] = {}
    if emp_ids:
        emp_docs = await db.employees.find({"id": {"$in": emp_ids}}).to_list(1000)
        employees_by_id = {e["id"]: e for e in emp_docs}

    net_cache: dict[tuple[str, str], float] = {}
    items: list[SalaryDeductionRequest] = []
    for doc in docs:
        emp = employees_by_id.get(doc.get("employee_id", ""))
        if emp and not doc.get("employee_name"):
            doc["employee_name"] = emp.get("name", "")
        if emp and doc.get("status") == "pending":
            cache_key = (emp["id"], doc.get("cycle_start") or "")
            if cache_key not in net_cache:
                summary = await compute_salary_deduction_summary(
                    emp,
                    cycle_on=doc.get("cycle_start") or None,
                    exclude_request_id=doc["id"],
                )
                net_cache[cache_key] = summary.current_net
            doc["available_net"] = net_cache[cache_key]
        items.append(to_deduction_model(doc))
    return items


@router.patch("/{request_id}", response_model=SalaryDeductionRequest)
async def review_salary_deduction(
    request_id: str,
    payload: SalaryDeductionReview,
):
    doc = await db.salary_deduction_requests.find_one({"id": request_id})
    if not doc:
        raise HTTPException(status_code=404, detail="طلب الاستقطاع غير موجود")

    employee = await db.employees.find_one({"id": doc["employee_id"]})
    updates: dict = {}
    if payload.manager_note is not None:
        updates["manager_note"] = payload.manager_note.strip()

    status_changed = payload.status is not None and payload.status != doc.get("status")
    note_changed = (
        payload.manager_note is not None
        and updates["manager_note"] != doc.get("manager_note", "")
    )

    if status_changed:
        if doc.get("status") != "pending":
            raise HTTPException(status_code=409, detail="تمت مراجعة هذا الطلب مسبقاً")

        new_status = payload.status
        reviewed_at = now_utc()

        if new_status == "approved":
            if not employee:
                raise HTTPException(status_code=404, detail="الموظف غير موجود")
            summary = await compute_salary_deduction_summary(
                employee,
                cycle_on=doc.get("cycle_start") or None,
                exclude_request_id=request_id,
            )
            if summary.cycle_status in ("pending_receipt", "paid"):
                raise HTTPException(
                    status_code=409,
                    detail="لا يمكن اعتماد الاستقطاع لأن راتب هذه الدورة تم اعتماده أو صرفه بالفعل",
                )
            amount = float(doc.get("amount", 0))
            if amount > summary.current_net + 1e-6:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"المبلغ المطلوب ({amount:,.0f} د.ع) يتجاوز صافي الراتب المتاح للموظف "
                        f"في هذه الدورة حالياً ({summary.current_net:,.0f} د.ع)"
                    ),
                )

            reason_suffix = str(doc.get("reason") or "").strip()
            adj_reason = (
                f"استقطاع من الراتب بطلب مسبق: {reason_suffix}"
                if reason_suffix
                else "استقطاع من الراتب بطلب مسبق من الموظف"
            )
            adjustment = Adjustment(
                employee_id=employee["id"],
                employee_name=employee.get("name", ""),
                kind="deduction",
                amount=amount,
                reason=adj_reason[:300],
                date=today_iso(),
                cycle_start=summary.cycle_start,
                cycle_end=summary.cycle_end,
                settled=False,
            )
            await db.adjustments.insert_one(adjustment.model_dump())

            result = await db.salary_deduction_requests.update_one(
                {"id": request_id, "status": "pending"},
                {
                    "$set": {
                        **updates,
                        "status": "approved",
                        "adjustment_id": adjustment.id,
                        "available_net": round(max(0.0, summary.current_net - amount), 2),
                        "reviewed_at": reviewed_at,
                    }
                },
            )
            if not result.matched_count:
                await db.adjustments.delete_one({"id": adjustment.id})
                raise HTTPException(status_code=409, detail="تمت مراجعة هذا الطلب مسبقاً")

            await sync_draft_payroll_cycle(employee, summary.cycle_start)
        else:
            result = await db.salary_deduction_requests.update_one(
                {"id": request_id, "status": "pending"},
                {
                    "$set": {
                        **updates,
                        "status": "rejected",
                        "reviewed_at": reviewed_at,
                    }
                },
            )
            if not result.matched_count:
                raise HTTPException(status_code=409, detail="تمت مراجعة هذا الطلب مسبقاً")
    elif updates:
        await db.salary_deduction_requests.update_one({"id": request_id}, {"$set": updates})

    fresh = await db.salary_deduction_requests.find_one({"id": request_id})
    if employee and (status_changed or note_changed):
        amount = float(fresh.get("amount", 0))
        if status_changed:
            if fresh.get("status") == "approved":
                msg = (
                    f"تمت الموافقة على طلب استقطاع مبلغ {amount:,.0f} د.ع من راتبك، "
                    f"وسيُخصم تلقائياً ضمن دورة {fresh.get('cycle_start', '')} إلى {fresh.get('cycle_end', '')}."
                )
            else:
                msg = f"تم رفض طلب استقطاع مبلغ {amount:,.0f} د.ع من راتبك."
            if fresh.get("manager_note"):
                msg += f" ملاحظة الإدارة: {fresh['manager_note']}"
        else:
            msg = f"أضافت الإدارة ملاحظة على طلب استقطاع الراتب: {fresh.get('manager_note', '')}"

        await notify_employee_event(
            kind="deduction_status",
            employee=employee,
            date=fresh.get("date") or today_iso(),
            message=msg,
        )

    return to_deduction_model(fresh)


@router.delete("/{request_id}", response_model=DeleteResult)
async def delete_salary_deduction(request_id: str):
    doc = await db.salary_deduction_requests.find_one({"id": request_id})
    if not doc:
        raise HTTPException(status_code=404, detail="طلب الاستقطاع غير موجود")
    if doc.get("status") == "approved":
        raise HTTPException(
            status_code=409,
            detail="لا يمكن حذف طلب استقطاع معتمد مرتبط بكشف الراتب",
        )
    await db.salary_deduction_requests.delete_one({"id": request_id})
    return DeleteResult(id=request_id, deleted=True)
