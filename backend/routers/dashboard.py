from fastapi import APIRouter, Depends

from lib.attendance_calendar import daily_attendance_records
from lib.auth import require_manager
from lib.dates import aware, current_month, now_time, now_utc, past_days, today_iso
from lib.db import db
from lib.discipline import build_discipline_report
from lib.payroll_sync import has_live_payroll_collections, live_payroll_doc_for_cycle
from models.hr import (
    AbsentEmployeeSummary,
    DashboardStats,
    LeaveWithEmployee,
    TodayResponse,
    TrendPoint,
)

router = APIRouter(tags=["dashboard"])


@router.get("/dashboard", response_model=DashboardStats, dependencies=[Depends(require_manager)])
async def dashboard():
    today = today_iso()
    now = now_time()
    month = current_month()

    total_employees = await db.employees.count_documents({})
    active_employees = await db.employees.count_documents({"status": "active"})
    present_today = await db.attendance.count_documents({"date": today})
    pending_leaves = await db.leaves.count_documents({"status": "pending"})
    deduction_requests_col = getattr(db, "salary_deduction_requests", None)
    pending_deductions = (
        await deduction_requests_col.count_documents({"status": "pending"})
        if deduction_requests_col is not None
        else 0
    )

    active_employee_docs = await db.employees.find({"status": "active"}).to_list(1000)
    today_attendance_docs = await db.attendance.find({"date": today}).to_list(1000)
    today_leave_docs = await db.leaves.find(
        {
            "status": "approved",
            "start_date": {"$lte": today},
            "end_date": {"$gte": today},
        }
    ).to_list(1000)

    att_by_emp: dict[str, list[dict]] = {}
    for doc in today_attendance_docs:
        att_by_emp.setdefault(doc.get("employee_id", ""), []).append(doc)
    leaves_by_emp: dict[str, list[dict]] = {}
    for doc in today_leave_docs:
        leaves_by_emp.setdefault(doc.get("employee_id", ""), []).append(doc)

    absent_today = 0
    for emp in active_employee_docs:
        records = daily_attendance_records(
            emp,
            today,
            today,
            att_by_emp.get(emp["id"], []),
            leaves_by_emp.get(emp["id"], []),
            today=today,
            now=now,
        )
        absent_today += sum(1 for record in records if record.status == "absent")

    discipline_report = await build_discipline_report(month)
    absent_rows = [row for row in discipline_report.rows if row.absent_days > 0]
    absent_rows.sort(key=lambda row: (-row.absent_days, -row.absence_deduction, row.name))
    top_absent_employees = [
        AbsentEmployeeSummary(
            employee_id=row.employee_id,
            name=row.name,
            job_title=row.job_title,
            absent_days=row.absent_days,
            absence_deduction=row.absence_deduction,
        )
        for row in absent_rows[:5]
    ]

    if has_live_payroll_collections(db):
        for emp in active_employee_docs:
            await live_payroll_doc_for_cycle(emp, today, persist=True, database=db)
    items = await db.payroll.find({"month": month}).to_list(1000)
    payroll_total = sum(i.get("net", 0) for i in items)

    trend_dates = past_days(7)
    trend_docs = await db.attendance.find({"date": {"$in": trend_dates}}).to_list(1000)
    counts: dict[str, int] = {d: 0 for d in trend_dates}
    for doc in trend_docs:
        counts[doc["date"]] = counts.get(doc["date"], 0) + 1
    trend = [TrendPoint(date=d, present=counts[d]) for d in trend_dates]

    leave_docs = await db.leaves.find({}, {"status": 1}).to_list(1000)
    breakdown = {"pending": 0, "approved": 0, "rejected": 0}
    for doc in leave_docs:
        status = doc.get("status")
        if status in breakdown:
            breakdown[status] += 1

    recent_docs = await db.leaves.find().sort("created_at", -1).to_list(5)
    employees = await db.employees.find({}, {"id": 1, "name": 1}).to_list(1000)
    names = {e["id"]: e["name"] for e in employees}
    recent = []
    for doc in recent_docs:
        doc["created_at"] = aware(doc.get("created_at"))
        recent.append(LeaveWithEmployee(**doc, employee_name=names.get(doc["employee_id"], "—")))

    return DashboardStats(
        total_employees=total_employees,
        active_employees=active_employees,
        present_today=present_today,
        absent_today=absent_today,
        absent_days_month=discipline_report.total_absent_days,
        absent_employees_month=len(absent_rows),
        absence_deduction_month=discipline_report.total_absence_deduction,
        pending_leaves=pending_leaves,
        pending_deductions=pending_deductions,
        payroll_month=month,
        payroll_total=payroll_total,
        attendance_trend=trend,
        leave_breakdown=breakdown,
        recent_leaves=recent,
        top_absent_employees=top_absent_employees,
    )


@router.get("/today", response_model=TodayResponse)
async def today():
    return TodayResponse(today=today_iso(), now_hhmm=now_time(), now_utc=now_utc())
