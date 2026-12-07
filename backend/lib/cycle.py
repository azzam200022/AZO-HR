"""Pay cycles anchored to each employee's own start date.

A payroll/attendance "month" is NOT the calendar month: it runs from the employee's cycle
anchor day (their custom `payroll_cycle_start`, else their hire date) to the day before the
same day next month. This is what makes a new month's lateness land on the new cycle and
never on the one already settled.
"""

from datetime import date, timedelta
from typing import Literal

from lib.dates import today_iso
from lib.leave_cycle import cycle_bounds

CyclePeriod = Literal["current", "previous"]


def cycle_anchor(employee: dict) -> str:
    """The date the employee's cycles count from."""
    return (employee.get("payroll_cycle_start") or "").strip() or employee["hire_date"]


def pay_cycle(employee: dict, on: str | None = None) -> tuple[str, str]:
    """(start_iso, end_iso) of the cycle containing `on` — today when omitted."""
    return cycle_bounds(cycle_anchor(employee), on)


def report_cycle_bounds(
    employee: dict,
    period: CyclePeriod,
    on: str | None = None,
) -> tuple[str, str]:
    """Return the employee's current or immediately preceding pay cycle."""
    reference = on or today_iso()
    if period == "current":
        return pay_cycle(employee, reference)
    if period == "previous":
        current_start, _ = pay_cycle(employee, reference)
        previous_reference = date.fromisoformat(current_start) - timedelta(days=1)
        return pay_cycle(employee, previous_reference.isoformat())
    raise ValueError(f"Unsupported cycle period: {period}")


def cycle_label(start: str) -> str:
    """Payroll items are keyed by the YYYY-MM the cycle starts in."""
    return start[:7]


def date_range_query(start: str, end: str) -> dict:
    return {"date": {"$gte": start, "$lte": end}}


def employee_pay_cycles(
    employee: dict,
    on: str | None = None,
    limit: int = 12,
) -> list[tuple[str, str]]:
    """Return up to `limit` pay cycles for `employee`, newest first, ending at `on`'s cycle."""
    if limit <= 0:
        return []
    reference = on or today_iso()
    cycles: list[tuple[str, str]] = []
    start, end = pay_cycle(employee, reference)
    cycles.append((start, end))
    while len(cycles) < limit:
        prev_reference = (date.fromisoformat(start) - timedelta(days=1)).isoformat()
        prev_start, prev_end = pay_cycle(employee, prev_reference)
        if prev_start == start:
            break
        cycles.append((prev_start, prev_end))
        start = prev_start
    return cycles


def resolve_cycle_bounds(
    employee: dict,
    *,
    cycle: CyclePeriod | None = None,
    cycle_start: str | None = None,
    on: str | None = None,
    limit: int = 36,
) -> tuple[str, str]:
    """Resolve an explicit cycle_start or named CyclePeriod ('current' | 'previous')."""
    reference = on or today_iso()
    if cycle_start is not None:
        clean = cycle_start.strip()
        for start, end in employee_pay_cycles(employee, reference, limit=limit):
            if start == clean:
                return start, end
        raise ValueError("الدورة المحددة غير صالحة لهذا الموظف")
    if cycle is not None:
        return report_cycle_bounds(employee, cycle, reference)
    return pay_cycle(employee, reference)
