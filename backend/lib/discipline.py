"""Monthly discipline ranking: fewest absences first, then least lateness."""

from lib.cycle import pay_cycle
from lib.dates import today_iso
from lib.db import db
from lib.payroll_rules import absence_summary, cycle_attendance, late_summary
from lib.shift import employee_shift, is_working_day, late_minutes
from models.hr import DisciplineReport, DisciplineRow


def _score(days: int, absent_days: int, late_days: int, late_total: int) -> int:
    """0-100 discipline score reflecting attendance regularity and punctuality."""
    if days == 0:
        return 0  # no attendance at all: reported as "—" and ranked last
    expected_days = days + max(0, absent_days)
    attendance_ratio = days / expected_days
    on_time_ratio = max(0, days - late_days) / expected_days
    avg_late = late_total / days
    severity = max(0.0, 1 - avg_late / 60)
    return max(0, round(70 * on_time_ratio + 30 * severity * attendance_ratio))


async def build_discipline_report(month: str) -> DisciplineReport:
    employees = await db.employees.find({"status": "active"}).sort("name", 1).to_list(1000)
    rows: list[DisciplineRow] = []
    today = today_iso()
    reference = today if today.startswith(month) else f"{month}-15"

    for emp in employees:
        shift_start, shift_end, grace = employee_shift(emp)
        cycle_start, cycle_end = pay_cycle(emp, reference)
        all_docs = await cycle_attendance(emp["id"], cycle_start, cycle_end)
        docs = [d for d in all_docs if is_working_day(d.get("date", ""), emp.get("work_days"))]
        days = len(docs)
        per_day_late = [
            late_minutes(
                d.get("check_in", ""),
                shift_start,
                grace,
                work_date=d.get("date"),
                work_days=emp.get("work_days"),
            )
            for d in docs
        ]
        late_days = sum(1 for m in per_day_late if m > 0)
        total_late = sum(per_day_late)
        absent_days, absent_deduction = await absence_summary(
            emp,
            reference,
            attendance_docs=all_docs,
            today=today,
        )
        _l, total_away, deduction = await late_summary(
            emp,
            reference,
            attendance_docs=all_docs,
            today=today,
        )
        total_late_minutes = total_late + total_away
        rows.append(
            DisciplineRow(
                employee_id=emp["id"],
                name=emp.get("name", ""),
                job_title=emp.get("job_title", ""),
                shift_start=shift_start,
                shift_end=shift_end,
                cycle_start=cycle_start,
                cycle_end=cycle_end,
                days_present=days,
                absent_days=absent_days,
                late_days=late_days,
                on_time_days=days - late_days,
                late_minutes=total_late,
                away_minutes=total_away,
                total_late_minutes=total_late_minutes,
                avg_late_minutes=round(total_late / days) if days else 0,
                deduction=deduction,
                absence_deduction=absent_deduction,
                score=_score(days, absent_days, late_days, total_late_minutes),
                rank=0,
            )
        )

    # Most disciplined first: active attendance, then fewest absences, then least lateness.
    rows.sort(
        key=lambda r: (
            r.days_present == 0,
            r.absent_days,
            r.total_late_minutes,
            r.late_days,
            -r.score,
            -r.days_present,
            r.name,
        )
    )
    for index, row in enumerate(rows, start=1):
        row.rank = index

    return DisciplineReport(
        month=month,
        rows=rows,
        employees=len(rows),
        total_absent_days=sum(r.absent_days for r in rows),
        total_late_minutes=sum(r.total_late_minutes for r in rows),
        total_deduction=round(sum(r.deduction for r in rows), 2),
        total_absence_deduction=round(sum(r.absence_deduction for r in rows), 2),
    )
