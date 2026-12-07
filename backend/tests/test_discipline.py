import pytest


class _FakeCursor:
    def __init__(self, docs):
        self.docs = list(docs)

    def sort(self, field, direction=1):
        reverse = direction == -1
        self.docs.sort(key=lambda d: d.get(field, ""), reverse=reverse)
        return self

    async def to_list(self, limit):
        return [dict(d) for d in self.docs[:limit]]


class _FakeCollection:
    def __init__(self, docs=()):
        self.docs = [dict(d) for d in docs]

    def _matches(self, doc, query):
        for key, value in query.items():
            if isinstance(value, dict):
                v = doc.get(key)
                if "$gte" in value and (v is None or v < value["$gte"]):
                    return False
                if "$lte" in value and (v is None or v > value["$lte"]):
                    return False
                if "$in" in value and v not in value["$in"]:
                    return False
            elif doc.get(key) != value:
                return False
        return True

    def find(self, query=None):
        q = query or {}
        return _FakeCursor([d for d in self.docs if self._matches(d, q)])


class _FakeDB:
    def __init__(self, employees=(), attendance=(), leaves=()):
        self.employees = _FakeCollection(employees)
        self.attendance = _FakeCollection(attendance)
        self.attendance_archive = _FakeCollection([])
        self.leaves = _FakeCollection(leaves)


@pytest.mark.asyncio
async def test_most_disciplined_ranks_by_fewest_absences_then_least_lateness(monkeypatch):
    monkeypatch.setenv("MONGO_URL", "mongodb://localhost:27017")
    monkeypatch.setenv("DB_NAME", "discipline_test")

    from lib import db as db_mod
    from lib import discipline as discipline_mod
    from lib import payroll_rules as payroll_rules_mod

    # 2026-11-01..2026-11-05 (Sun..Thu -> all 5 are default workdays [0,1,2,3,6])
    today = "2026-11-05"
    monkeypatch.setattr(discipline_mod, "today_iso", lambda: today)
    monkeypatch.setattr(payroll_rules_mod, "today_iso", lambda: today)
    monkeypatch.setattr(payroll_rules_mod, "now_time", lambda: "18:00")

    employees = [
        {
            "id": "emp-fewest-abs-small-late",
            "name": "سارة",
            "status": "active",
            "hire_date": "2026-11-01",
            "payroll_cycle_start": "2026-11-01",
            "shift_start": "08:00",
            "shift_end": "16:00",
            "grace_minutes": 0,
            "base_salary": 900000,
        },
        {
            "id": "emp-more-abs-no-late",
            "name": "علي",
            "status": "active",
            "hire_date": "2026-11-01",
            "payroll_cycle_start": "2026-11-01",
            "shift_start": "08:00",
            "shift_end": "16:00",
            "grace_minutes": 0,
            "base_salary": 900000,
        },
        {
            "id": "emp-fewest-abs-more-late",
            "name": "نور",
            "status": "active",
            "hire_date": "2026-11-01",
            "payroll_cycle_start": "2026-11-01",
            "shift_start": "08:00",
            "shift_end": "16:00",
            "grace_minutes": 0,
            "base_salary": 900000,
        },
        {
            "id": "emp-zero-attendance",
            "name": "زيد",
            "status": "active",
            "hire_date": "2026-11-01",
            "payroll_cycle_start": "2026-11-01",
            "shift_start": "08:00",
            "shift_end": "16:00",
            "grace_minutes": 0,
            "base_salary": 900000,
        },
    ]

    workdays = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"]
    attendance = []
    # سارة: 0 absences (attended all 5 days), 5 minutes late on one day -> Rank #1
    for i, d in enumerate(workdays):
        attendance.append({
            "id": f"s-{i}",
            "employee_id": "emp-fewest-abs-small-late",
            "date": d,
            "check_in": "08:05" if i == 0 else "08:00",
            "check_out": "16:00",
            "status": "present",
        })
    # نور: 0 absences (attended all 5 days), 25 minutes late -> Rank #2
    for i, d in enumerate(workdays):
        attendance.append({
            "id": f"n-{i}",
            "employee_id": "emp-fewest-abs-more-late",
            "date": d,
            "check_in": "08:25" if i == 0 else "08:00",
            "check_out": "16:00",
            "status": "present",
        })
    # علي: 2 absences (attended 3 days), 0 minutes late -> Rank #3 (loses to 0 absences!)
    for i, d in enumerate(workdays[:3]):
        attendance.append({
            "id": f"a-{i}",
            "employee_id": "emp-more-abs-no-late",
            "date": d,
            "check_in": "08:00",
            "check_out": "16:00",
            "status": "present",
        })

    fake = _FakeDB(employees=employees, attendance=attendance)
    monkeypatch.setattr(discipline_mod, "db", fake)
    monkeypatch.setattr(db_mod, "db", fake)

    report = await discipline_mod.build_discipline_report("2026-11")
    assert [
        (r.employee_id, r.absent_days, r.absence_deduction, r.total_late_minutes, r.rank)
        for r in report.rows
    ] == [
        ("emp-fewest-abs-small-late", 0, 0.0, 5, 1),
        ("emp-fewest-abs-more-late", 0, 0.0, 25, 2),
        ("emp-more-abs-no-late", 2, 60000.0, 0, 3),
        ("emp-zero-attendance", 5, 150000.0, 0, 4),
    ]
    assert report.total_absent_days == 7
    assert report.total_absence_deduction == 210000.0
