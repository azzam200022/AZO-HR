from copy import deepcopy
from datetime import datetime, timedelta
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock
import sys
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException


# Keep punch tests independent of a live database and outbound notifications.
_MISSING_MODULE = object()
_previous_modules = {
    name: sys.modules.get(name, _MISSING_MODULE)
    for name in ("lib.db", "lib.notify")
}

database_module = ModuleType("lib.db")
database_module.db = SimpleNamespace()
sys.modules["lib.db"] = database_module

notification_module = ModuleType("lib.notify")
async def _noop_notification(*_args, **_kwargs):
    return None
notification_module.notify_late = _noop_notification
notification_module.notify_left_site = _noop_notification
notification_module.notify_returned_site = _noop_notification
notification_module.notify_manager_event = _noop_notification
sys.modules["lib.notify"] = notification_module

try:
    # FastAPI is a backend dependency; do not replace it with a stub visible to other tests.
    from lib import punch
finally:
    for module_name, original in _previous_modules.items():
        if original is _MISSING_MODULE:
            sys.modules.pop(module_name, None)
        else:
            sys.modules[module_name] = original

_RAW_RECORD_PRESENCE = punch.record_presence


class MemoryCollection:
    def __init__(self, *documents):
        self.documents = [deepcopy(document) for document in documents]

    async def find_one(self, query):
        for document in self.documents:
            if all(document.get(key) == value for key, value in query.items()):
                return deepcopy(document)
        return None

    async def update_one(self, query, update):
        for document in self.documents:
            if all(document.get(key) == value for key, value in query.items()):
                document.update(deepcopy(update.get("$set", {})))
                return


def make_records(monkeypatch, record, employee, clock, today=None):
    location = {
        "id": "site-1",
        "name": "موقع العمل",
        "latitude": 0,
        "longitude": 0,
        "radius_m": 150,
    }
    database = SimpleNamespace(
        attendance=MemoryCollection(record),
        locations=MemoryCollection(location),
    )
    monkeypatch.setattr(punch, "db", database)
    monkeypatch.setattr(punch, "today_iso", lambda: today or record["date"])
    monkeypatch.setattr(punch, "now_time", lambda: clock["now"])
    monkeypatch.setattr(punch, "haversine_m", lambda *_args: clock["distance"])
    # Most accounting tests focus on interval math; dedicated tests exercise the
    # production two-fix transition rule.
    monkeypatch.setattr(punch, "PRESENCE_STATE_CONFIRMATION_SAMPLES", 1)

    async def record_presence_with_test_accuracy(*args, **kwargs):
        kwargs.setdefault("accuracy_m", 5.0)
        return await _RAW_RECORD_PRESENCE(*args, **kwargs)

    monkeypatch.setattr(punch, "record_presence", record_presence_with_test_accuracy)
    monkeypatch.setattr(punch, "notify_left_site", AsyncMock())
    monkeypatch.setattr(punch, "notify_returned_site", AsyncMock())
    return database


def attendance_record(**updates):
    return {
        "id": "attendance-1",
        "employee_id": "employee-1",
        "date": "2026-11-04",
        "check_in": "08:00",
        "check_out": "",
        "away_minutes": 0,
        "outside_since": "",
        "away_started_at": "",
        **updates,
    }


def employee(**updates):
    return {
        "id": "employee-1",
        "location_id": "site-1",
        "shift_start": "08:00",
        "shift_end": "16:00",
        "work_days": list(range(7)),
        **updates,
    }


def test_tracking_consent_is_required_before_employee_self_service():
    with pytest.raises(HTTPException) as error:
        punch.require_tracking_consent(employee())

    assert error.value.status_code == 403
    assert "تتبع الموقع أثناء الدوام" in error.value.detail


def test_enabled_tracking_consent_passes_guard():
    punch.require_tracking_consent(employee(background_tracking_consent=True))


def test_geofence_requires_a_fix_that_clears_accuracy_and_radius(monkeypatch):
    location = {
        "id": "site-1",
        "name": "موقع العمل",
        "latitude": 0,
        "longitude": 0,
        "radius_m": 150,
    }
    monkeypatch.setattr(punch, "haversine_m", lambda *_args: 100)

    assert (
        punch._enforce_geofence(location, 0, 0, accuracy_m=10, require_accuracy=True)
        == 100
    )

    monkeypatch.setattr(punch, "haversine_m", lambda *_args: 145)
    with pytest.raises(HTTPException) as error:
        punch._enforce_geofence(location, 0, 0, accuracy_m=10, require_accuracy=True)
    assert error.value.status_code == 400

    monkeypatch.setattr(punch, "haversine_m", lambda *_args: 500)
    with pytest.raises(HTTPException) as error:
        punch._enforce_geofence(location, 0, 0, accuracy_m=10, require_accuracy=True)
    assert error.value.status_code == 403


def test_check_in_accepts_120m_accuracy_and_defaults_legacy_accuracy_safely(monkeypatch):
    location = {
        "id": "site-1",
        "name": "موقع العمل",
        "latitude": 0,
        "longitude": 0,
        "radius_m": 150,
    }
    monkeypatch.setattr(punch, "haversine_m", lambda *_args: 0)

    assert (
        punch._enforce_geofence(
            location, 0, 0, accuracy_m=120, require_accuracy=True, max_accuracy_m=120
        )
        == 0
    )

    # Legacy apps use the previous 50m ceiling when accuracy is absent.
    monkeypatch.setattr(punch, "haversine_m", lambda *_args: 100)
    assert (
        punch._enforce_geofence(
            location, 0, 0, accuracy_m=None, require_accuracy=True, max_accuracy_m=120
        )
        == 100
    )

    monkeypatch.setattr(punch, "haversine_m", lambda *_args: 0)
    with pytest.raises(HTTPException) as error:
        punch._enforce_geofence(
            location, 0, 0, accuracy_m=120.1, require_accuracy=True, max_accuracy_m=120
        )
    assert error.value.status_code == 400
    assert "120 مترًا" in error.value.detail

    # The conservative legacy default cannot confirm a fix near the fence edge.
    monkeypatch.setattr(punch, "haversine_m", lambda *_args: 110)
    with pytest.raises(HTTPException) as error:
        punch._enforce_geofence(
            location, 0, 0, accuracy_m=None, require_accuracy=True, max_accuracy_m=120
        )
    assert error.value.status_code == 400
    assert "الموقع" in error.value.detail

    # Continuous tracking keeps its original strict 50m/radius-relative filter.
    assert punch._classify_geofence(0, 150, 60) is None


def test_live_location_timestamp_rejects_missing_stale_and_future_fixes():
    now_ms = 1_800_000_000_000

    punch.require_fresh_location_timestamp(now_ms - 30_000, now_ms=now_ms)
    punch.require_fresh_location_timestamp(now_ms + 5_000, now_ms=now_ms)

    for timestamp_ms in (None, now_ms - 30_001, now_ms + 5_001):
        with pytest.raises(HTTPException) as error:
            punch.require_fresh_location_timestamp(timestamp_ms, now_ms=now_ms)
        assert error.value.status_code == 400


@pytest.mark.asyncio
async def test_presence_without_accuracy_never_changes_geofence_state(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)

    result = await _RAW_RECORD_PRESENCE(staff, 0, 0)

    assert result["_ignored"] is True
    assert result["_location_confident"] is False
    assert result["_inside"] is True
    assert database.attendance.documents[0]["outside_since"] == ""


@pytest.mark.asyncio
async def test_uncertainty_band_does_not_flip_inside_or_outside(monkeypatch):
    clock = {"now": "10:00", "distance": 145}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)

    result = await punch.record_presence(staff, 0, 0, accuracy_m=10)

    assert result["_ignored"] is True
    assert result["_location_confident"] is False
    assert result["_inside"] is True
    assert database.attendance.documents[0]["outside_since"] == ""


@pytest.mark.asyncio
async def test_presence_requires_two_reliable_fixes_to_confirm_departure(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    monkeypatch.setattr(punch, "PRESENCE_STATE_CONFIRMATION_SAMPLES", 2)
    zone = ZoneInfo("Asia/Baghdad")
    departed_at = datetime(2026, 11, 4, 10, 0, tzinfo=zone)

    first = await punch.record_presence(
        staff,
        33.3152,
        44.3661,
        observed_at=departed_at,
        event_id="outside-1",
        accuracy_m=10,
    )
    assert first["_inside"] is True
    assert first["_state_pending"] is True
    assert database.attendance.documents[0]["outside_since"] == ""

    confirmed = await punch.record_presence(
        staff,
        33.3153,
        44.3662,
        observed_at=departed_at + timedelta(seconds=10),
        event_id="outside-2",
        accuracy_m=10,
    )

    saved = database.attendance.documents[0]
    assert confirmed["_inside"] is False
    assert confirmed["_state_pending"] is False
    assert saved["outside_since"] == "10:00"
    assert saved["away_intervals"][0]["left_at"] == "2026-11-04T10:00:00+03:00"
    assert saved["away_intervals"][0]["left_lat"] == 33.3153


@pytest.mark.asyncio
async def test_single_location_spike_is_cleared_by_the_next_inside_fix(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    monkeypatch.setattr(punch, "PRESENCE_STATE_CONFIRMATION_SAMPLES", 2)
    zone = ZoneInfo("Asia/Baghdad")
    spike_at = datetime(2026, 11, 4, 10, 0, tzinfo=zone)

    await punch.record_presence(
        staff, 0, 0, observed_at=spike_at, event_id="spike", accuracy_m=10
    )
    clock["distance"] = 100
    result = await punch.record_presence(
        staff,
        0,
        0,
        observed_at=spike_at + timedelta(seconds=10),
        event_id="back-inside",
        accuracy_m=10,
    )

    saved = database.attendance.documents[0]
    assert result["_inside"] is True
    assert result["_state_pending"] is False
    assert saved["outside_since"] == ""
    assert saved.get("away_intervals", []) == []


@pytest.mark.asyncio
async def test_presence_requires_two_reliable_fixes_to_confirm_return(monkeypatch):
    left_at = "2026-11-04T10:00:00+03:00"
    record = attendance_record(
        outside_since="10:00",
        outside_since_at=left_at,
        away_started_at="2026-11-04T10:05:00+03:00",
        away_intervals=[
            {
                "left_at": left_at,
                "counting_started_at": "2026-11-04T10:05:00+03:00",
                "left_lat": 0,
                "left_lng": 0,
                "left_distance_m": 500,
                "left_accuracy_m": 5,
                "returned_at": "",
                "return_lat": None,
                "return_lng": None,
                "return_distance_m": None,
                "return_accuracy_m": None,
                "closed_at": "",
                "ended_by": "",
                "minutes": 0,
            }
        ],
    )
    clock = {"now": "10:25", "distance": 100}
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    monkeypatch.setattr(punch, "PRESENCE_STATE_CONFIRMATION_SAMPLES", 2)
    zone = ZoneInfo("Asia/Baghdad")
    returned_at = datetime(2026, 11, 4, 10, 25, tzinfo=zone)

    first = await punch.record_presence(
        staff,
        0,
        0,
        observed_at=returned_at,
        event_id="inside-1",
        accuracy_m=10,
    )
    assert first["_inside"] is False
    assert first["_state_pending"] is True
    assert database.attendance.documents[0]["outside_since"] == "10:00"

    confirmed = await punch.record_presence(
        staff,
        0,
        0,
        observed_at=returned_at + timedelta(seconds=10),
        event_id="inside-2",
        accuracy_m=10,
    )

    saved = database.attendance.documents[0]
    assert confirmed["_inside"] is True
    assert saved["outside_since"] == ""
    assert saved["away_minutes"] == 20
    assert saved["away_intervals"][0]["returned_at"] == "2026-11-04T10:25:00+03:00"


@pytest.mark.asyncio
async def test_return_before_grace_is_not_charged_when_confirmation_arrives_later(
    monkeypatch,
):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    monkeypatch.setattr(punch, "PRESENCE_STATE_CONFIRMATION_SAMPLES", 2)
    zone = ZoneInfo("Asia/Baghdad")
    departed_at = datetime(2026, 11, 4, 10, 0, tzinfo=zone)

    await punch.record_presence(
        staff, 0, 0, observed_at=departed_at, event_id="left-1", accuracy_m=10
    )
    await punch.record_presence(
        staff,
        0,
        0,
        observed_at=departed_at + timedelta(seconds=10),
        event_id="left-2",
        accuracy_m=10,
    )
    clock["distance"] = 100
    returned_at = departed_at + timedelta(minutes=4, seconds=50)
    await punch.record_presence(
        staff, 0, 0, observed_at=returned_at, event_id="return-1", accuracy_m=10
    )
    result = await punch.record_presence(
        staff,
        0,
        0,
        observed_at=departed_at + timedelta(minutes=5, seconds=4),
        event_id="return-2",
        accuracy_m=10,
    )

    saved = database.attendance.documents[0]
    assert result["_inside"] is True
    assert saved["away_minutes"] == 0
    assert saved["outside_since"] == ""
    assert saved["away_intervals"][0]["returned_at"] == "2026-11-04T10:04:50+03:00"
    assert saved["away_intervals"][0]["counting_started_at"] == ""


@pytest.mark.asyncio
async def test_presence_counts_minutes_between_midshift_departure_and_return(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)

    departed = await punch.record_presence(staff, 0, 0)
    assert departed["outside_since"] == "10:00"
    assert departed["away_minutes"] == 0

    clock.update(now="10:25", distance=100)
    returned = await punch.record_presence(staff, 0, 0)
    saved = database.attendance.documents[0]
    assert returned["_inside"] is True
    assert saved["away_minutes"] == 20
    assert saved["outside_since"] == ""
    assert saved["check_out"] == ""


@pytest.mark.asyncio
async def test_manual_checkout_closes_open_away_interval_at_exact_second(monkeypatch):
    left_at = "2026-11-04T10:00:00+03:00"
    record = attendance_record(
        outside_since="10:00",
        outside_since_at=left_at,
        away_intervals=[
            {
                "left_at": left_at,
                "closed_at": "",
                "returned_at": "",
                "minutes": 0,
            }
        ],
    )
    staff = employee()
    database = make_records(monkeypatch, record, staff, {"now": "10:20", "distance": 500})
    database.employees = MemoryCollection(staff)
    monkeypatch.setattr(
        punch,
        "now_local",
        lambda: datetime.fromisoformat("2026-11-04T10:20:37+03:00"),
    )

    saved = await punch.punch_out(staff["id"], notify_manager=False)

    assert saved["check_out_at"] == "2026-11-04T10:20:37+03:00"
    assert saved["away_intervals"][0]["closed_at"] == "2026-11-04T10:20:37+03:00"


@pytest.mark.asyncio
async def test_offline_location_replay_keeps_departure_return_and_ignores_retries(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    zone = ZoneInfo("Asia/Baghdad")
    left_at = datetime(2026, 11, 4, 10, 0, tzinfo=zone)
    returned_at = datetime(2026, 11, 4, 10, 25, tzinfo=zone)

    await punch.record_presence(
        staff,
        33.3152,
        44.3661,
        observed_at=left_at,
        event_id="left-1",
        accuracy_m=7.5,
    )
    clock.update(now="10:25", distance=100)
    result = await punch.record_presence(
        staff,
        33.3150,
        44.3660,
        observed_at=returned_at,
        event_id="return-1",
        accuracy_m=6.0,
    )

    saved = database.attendance.documents[0]
    assert result["away_minutes"] == 20
    assert saved["away_minutes"] == 20
    assert saved["outside_since"] == ""
    assert saved["_presence_cursor_ms"] == int(returned_at.timestamp() * 1000)
    assert saved["away_intervals"][0]["left_at"] == "2026-11-04T10:00:00+03:00"
    assert saved["away_intervals"][0]["counting_started_at"] == "2026-11-04T10:05:00+03:00"
    assert saved["away_intervals"][0]["returned_at"] == "2026-11-04T10:25:00+03:00"
    assert saved["away_intervals"][0]["left_lat"] == 33.3152
    assert saved["away_intervals"][0]["return_lng"] == 44.366
    assert saved["away_intervals"][0]["left_accuracy_m"] == 7.5

    duplicate = await punch.record_presence(
        staff,
        33.3152,
        44.3661,
        observed_at=left_at,
        event_id="left-1",
    )
    assert duplicate["_duplicate"] is True
    assert database.attendance.documents[0]["away_minutes"] == 20


@pytest.mark.asyncio
async def test_departure_inside_grace_does_not_notify_or_count_away_time(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    notify = AsyncMock()
    returned_notify = AsyncMock()
    monkeypatch.setattr(punch, "notify_left_site", notify)
    monkeypatch.setattr(punch, "notify_returned_site", returned_notify)
    departed_at = datetime(2026, 11, 4, 10, 0, tzinfo=ZoneInfo("Asia/Baghdad"))

    await punch.record_presence(staff, 0, 0, observed_at=departed_at)
    clock.update(distance=100)
    returned = await punch.record_presence(
        staff, 0, 0, observed_at=departed_at + timedelta(seconds=299)
    )

    saved = database.attendance.documents[0]
    assert returned["_inside"] is True
    assert saved["away_minutes"] == 0
    assert saved["outside_since"] == ""
    assert len(saved["away_intervals"]) == 1
    interval = saved["away_intervals"][0]
    assert interval["counting_started_at"] == ""
    assert interval["returned_at"] == "2026-11-04T10:04:59+03:00"
    assert interval["ended_by"] == "return"
    assert interval["minutes"] == 0
    notify.assert_not_awaited()
    returned_notify.assert_not_awaited()


@pytest.mark.asyncio
async def test_departure_notifies_after_grace_and_counts_only_after_deadline(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    notify = AsyncMock()
    returned_notify = AsyncMock()
    monkeypatch.setattr(punch, "notify_left_site", notify)
    monkeypatch.setattr(punch, "notify_returned_site", returned_notify)
    departed_at = datetime(2026, 11, 4, 10, 0, tzinfo=ZoneInfo("Asia/Baghdad"))

    await punch.record_presence(
        staff, 0, 0, observed_at=departed_at, event_id="left-1"
    )
    await punch.record_presence(
        staff,
        0,
        0,
        observed_at=departed_at + timedelta(seconds=299),
        event_id="outside-299",
    )
    saved = database.attendance.documents[0]
    assert saved["away_started_at"] == ""
    assert saved["away_minutes"] == 0
    notify.assert_not_awaited()

    await punch.record_presence(
        staff,
        0,
        0,
        observed_at=departed_at + timedelta(seconds=300),
        event_id="outside-300",
    )
    saved = database.attendance.documents[0]
    assert saved["away_started_at"] == "2026-11-04T10:05:00+03:00"
    assert saved["away_intervals"][0]["counting_started_at"] == saved["away_started_at"]
    assert saved["away_minutes"] == 0
    notify.assert_awaited_once_with(staff, "موقع العمل", "10:00", 500)

    clock.update(distance=500)
    still_outside = await punch.record_presence(
        staff,
        0,
        0,
        observed_at=departed_at + timedelta(seconds=360),
        event_id="outside-360",
    )
    assert still_outside["away_minutes"] == 1
    assert notify.await_count == 1

    clock.update(distance=100)
    await punch.record_presence(
        staff,
        0,
        0,
        observed_at=departed_at + timedelta(seconds=420),
        event_id="return-420",
    )
    saved = database.attendance.documents[0]
    assert saved["away_minutes"] == 2
    returned_notify.assert_awaited_once_with(staff, "موقع العمل", "10:07", 100)


@pytest.mark.asyncio
async def test_departure_notification_fires_once_until_employee_returns(monkeypatch):
    clock = {"now": "10:00", "distance": 500}
    record = attendance_record()
    staff = employee()
    make_records(monkeypatch, record, staff, clock)
    notify = AsyncMock()
    returned_notify = AsyncMock()
    monkeypatch.setattr(punch, "notify_left_site", notify)
    monkeypatch.setattr(punch, "notify_returned_site", returned_notify)

    await punch.record_presence(staff, 0, 0)
    clock.update(now="10:00", distance=520)
    await punch.record_presence(staff, 0, 0)
    assert notify.await_count == 0

    clock.update(now="10:01", distance=100)
    await punch.record_presence(staff, 0, 0)
    assert notify.await_count == 0
    returned_notify.assert_not_awaited()

    clock.update(now="10:02", distance=500)
    await punch.record_presence(staff, 0, 0)
    clock.update(now="10:06", distance=520)
    await punch.record_presence(staff, 0, 0)
    assert notify.await_count == 0

    clock.update(now="10:07", distance=520)
    await punch.record_presence(staff, 0, 0)
    assert notify.await_count == 1

    clock.update(now="10:08", distance=100)
    await punch.record_presence(staff, 0, 0)
    returned_notify.assert_awaited_once_with(staff, "موقع العمل", "10:08", 100)
    clock.update(now="10:09", distance=500)
    await punch.record_presence(staff, 0, 0)
    clock.update(now="10:14", distance=520)
    await punch.record_presence(staff, 0, 0)
    assert notify.await_count == 2
    assert returned_notify.await_count == 1


@pytest.mark.asyncio
async def test_departure_after_shift_end_records_checkout(monkeypatch):
    clock = {"now": "16:05", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)

    result = await punch.record_presence(staff, 0, 0)
    saved = database.attendance.documents[0]
    assert result["check_out"] == "16:05"
    assert saved["check_out"] == "16:05"
    assert saved["away_minutes"] == 0
    assert saved["outside_since"] == ""


@pytest.mark.asyncio
async def test_staying_inside_after_shift_end_does_not_record_checkout(monkeypatch):
    clock = {"now": "16:05", "distance": 100}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)

    await punch.record_presence(staff, 0, 0)
    saved = database.attendance.documents[0]
    assert saved["check_out"] == ""
    assert saved["away_minutes"] == 0


@pytest.mark.asyncio
async def test_open_midshift_absence_closes_at_shift_end(monkeypatch):
    clock = {"now": "16:05", "distance": 500}
    record = attendance_record(outside_since="15:55")
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)

    result = await punch.record_presence(staff, 0, 0)
    saved = database.attendance.documents[0]
    assert result["check_out"] == "16:00"
    assert result["_tracking"] is True
    assert saved["check_out"] == "16:00"
    assert saved["away_minutes"] == 0
    assert saved["outside_since"] == ""


@pytest.mark.asyncio
async def test_midshift_absence_return_after_shift_end_counts_only_to_shift_end(monkeypatch):
    clock = {"now": "16:05", "distance": 100}
    record = attendance_record(outside_since="15:55")
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)

    await punch.record_presence(staff, 0, 0)
    saved = database.attendance.documents[0]
    assert saved["check_out"] == ""
    assert saved["away_minutes"] == 0
    assert saved["outside_since"] == ""


@pytest.mark.asyncio
async def test_overnight_departure_after_midnight_closes_previous_day_record(monkeypatch):
    clock = {"now": "00:05", "distance": 500}
    record = attendance_record(date="2026-11-03", check_in="16:00")
    staff = employee(shift_start="16:00", shift_end="00:00")
    database = make_records(monkeypatch, record, staff, clock, today="2026-11-04")

    await punch.record_presence(staff, 0, 0)
    saved = database.attendance.documents[0]
    assert saved["date"] == "2026-11-03"
    assert saved["check_out"] == "00:05"


def test_overnight_absence_interval_is_capped_at_midnight_shift_end():
    record = attendance_record(outside_since="23:55")
    record.pop("away_started_at")  # legacy records keep their original counting start
    closed = punch._close_away_interval(
        record,
        "00:05",
        "16:00",
        "00:00",
    )
    assert closed["away_minutes"] == 5
    assert closed["outside_since"] == ""


@pytest.mark.asyncio
async def test_departure_on_nonworking_day_does_not_auto_checkout(monkeypatch):
    clock = {"now": "17:00", "distance": 500}
    record = attendance_record()
    staff = employee(work_days=[0])  # 2026-11-04 is Wednesday (weekday 2)
    database = make_records(monkeypatch, record, staff, clock)

    await punch.record_presence(staff, 0, 0)
    saved = database.attendance.documents[0]
    assert saved["check_out"] == ""
    assert saved["away_minutes"] == 0


@pytest.mark.asyncio
async def test_offline_indoor_coarse_fix_updates_last_seen_without_false_departure(monkeypatch):
    clock = {"now": "09:15", "distance": 500}
    record = attendance_record(last_seen="08:00")
    staff = employee(background_tracking_consent=True)
    database = make_records(monkeypatch, record, staff, clock)

    observed_at = datetime(2026, 11, 4, 9, 15, tzinfo=ZoneInfo("Asia/Baghdad"))
    result = await punch.record_presence(
        staff,
        0,
        0,
        observed_at=observed_at,
        event_id="evt-indoor-1",
        accuracy_m=85.0,
    )
    saved = database.attendance.documents[0]
    assert result["_location_confident"] is False
    assert result["_inside"] is True
    assert saved["last_seen"] == "09:15"
    assert saved["outside_since"] == ""
    assert saved["away_minutes"] == 0



@pytest.mark.asyncio
async def test_geofenced_checkout_rejects_outside_and_missing_gps_and_allows_inside(monkeypatch):
    clock = {"now": "15:55", "distance": 500}
    record = attendance_record()
    staff = employee()
    database = make_records(monkeypatch, record, staff, clock)
    database.employees = MemoryCollection(staff)
    monkeypatch.setattr(
        punch,
        "now_local",
        lambda: datetime.fromisoformat("2026-11-04T15:55:00+03:00"),
    )

    # Missing GPS on geofenced self check-out -> 400
    with pytest.raises(HTTPException) as missing_err:
        await punch.punch_out(
            staff["id"],
            enforce_geofence=True,
            require_accuracy=True,
            max_accuracy_m=punch.CHECK_IN_MAX_ACCURACY_M,
            notify_manager=False,
        )
    assert missing_err.value.status_code == 400
    assert "الانصراف" in missing_err.value.detail
    assert database.attendance.documents[0]["check_out"] == ""

    # Outside work site -> 403 rejected to prevent overtime fraud
    with pytest.raises(HTTPException) as outside_err:
        await punch.punch_out(
            staff["id"],
            lat=0.01,
            lng=0.01,
            accuracy_m=10.0,
            enforce_geofence=True,
            require_accuracy=True,
            max_accuracy_m=punch.CHECK_IN_MAX_ACCURACY_M,
            notify_manager=False,
        )
    assert outside_err.value.status_code == 403
    assert "خارج موقع العمل" in outside_err.value.detail
    assert database.attendance.documents[0]["check_out"] == ""

    # Inside work site -> allowed
    clock["distance"] = 20
    saved = await punch.punch_out(
        staff["id"],
        lat=0.0,
        lng=0.0,
        accuracy_m=10.0,
        enforce_geofence=True,
        require_accuracy=True,
        max_accuracy_m=punch.CHECK_IN_MAX_ACCURACY_M,
        notify_manager=False,
    )
    assert saved["check_out"] == "15:55"
