"""Employee self-service surface.

Every route here resolves the employee from the SESSION, never from a client-supplied id —
that is what makes cross-employee access (IDOR/BOLA) structurally impossible rather than
merely checked.
"""

import re
import secrets
from datetime import date, datetime, timezone
from typing import Literal

from fastapi import APIRouter, Body, Depends, HTTPException
from fastapi.responses import Response
from pymongo.errors import DuplicateKeyError

from lib.auth import Principal, hash_password, require_employee, verify_password
from lib.employee_photo import employee_photo_response, product_photo_response
from lib.face_recognition import verify_employee_face
from lib.attendance_calendar import daily_attendance_records
from lib.cycle import cycle_label, employee_pay_cycles, resolve_cycle_bounds
from lib.dates import aware, current_month, now_time, now_utc, today_iso
from lib.db import db
from lib.message_attachments import message_attachment_response
from lib.adjustments import cycle_adjustment_query, to_model as adjustment_model
from lib.messaging import GROUP_THREAD, mark_thread_read, send_message, to_model as message_model
from lib.notify import notify_manager_event
from lib.payroll_rules import settle_cycle
from lib.payroll_sync import (
    FROZEN_PAYROLL_STATUSES,
    has_live_payroll_collections,
    live_payroll_doc_for_cycle,
    sync_employee_open_payroll,
)
from lib.salary_deductions import compute_salary_deduction_summary, to_deduction_model
from lib.punch import (
    CHECK_IN_MAX_ACCURACY_M,
    punch_in,
    punch_out,
    record_presence,
    require_fresh_location_timestamp,
    require_tracking_consent,
)
from lib.product_expiry import expiry_status
from lib.reports import build_report, leave_balance
from lib.shift import effective_away_minutes, employee_shift, is_working_day, late_minutes
from models.hr import (
    Adjustment,
    AttendanceRecord,
    DeleteResult,
    Employee,
    EmployeeCycleSummary,
    EmployeeProductCreate,
    EmployeeProductRecord,
    EmployeeProductUpdate,
    EmployeeProductView,
    EmployeeReport,
    FaceDescriptorView,
    ProductExpiryBatch,
    ProductExpiryBatchView,
    ProductExpiryBatchUpdate,
    LeaveBalance,
    LeaveRequest,
    MarkAllResult,
    Message,
    MessageSend,
    Notification,
    NotificationSummary,
    PresenceLocationBatch,
    PresenceLocationBatchResult,
    MySalaryDeductionsResponse,
    PayrollItem,
    SalaryDeductionRequest,
    SelfSalaryDeductionCreate,
    PresenceStatus,
    SelfLeaveCreate,
    SelfPasswordChange,
    SelfPasswordResult,
    SelfPunch,
    TrackingConsent,
    WorkLocation,
)

router = APIRouter(prefix="/me", tags=["self-service"])


async def _my_employee(principal: Principal) -> dict:
    doc = await db.employees.find_one({"id": principal.employee_id})
    if not doc:
        raise HTTPException(status_code=404, detail="الموظف غير موجود")
    doc.pop("_id", None)
    return dict(doc)


def _product_view(doc: dict, today: date) -> EmployeeProductView:
    expiry_dates = []
    for batch in doc.get("expiry_dates") or []:
        try:
            expiry = date.fromisoformat(batch["expiry_date"])
        except (KeyError, TypeError, ValueError):
            continue
        days_remaining = (expiry - today).days
        expiry_dates.append(
            ProductExpiryBatchView(
                id=batch["id"],
                expiry_date=expiry.isoformat(),
                days_remaining=days_remaining,
                status=expiry_status(days_remaining),
                handled=bool(batch.get("handled", False)),
                handled_at=aware(batch.get("handled_at")),
            )
        )
    return EmployeeProductView(
        id=doc["id"],
        name=doc["name"],
        barcode=doc.get("barcode"),
        expiry_dates=expiry_dates,
        custom_reminder_days=doc.get("custom_reminder_days"),
        has_photo=bool(doc.get("has_photo", doc.get("photo_data"))),
        created_at=aware(doc.get("created_at")),
    )


@router.get("/profile", response_model=Employee)
async def my_profile(principal: Principal = Depends(require_employee)):
    doc = await _my_employee(principal)
    doc["created_at"] = aware(doc.get("created_at"))
    doc["has_photo"] = bool(doc.get("photo_data"))
    doc["has_password"] = bool(doc.get("password_hash"))
    doc["has_face_descriptor"] = bool(doc.get("face_descriptor"))
    doc["face_enrolled_at"] = aware(doc.get("face_enrolled_at")) if doc.get("face_enrolled_at") else None
    return Employee(**doc)


@router.get("/face-descriptor", response_model=FaceDescriptorView)
async def my_face_descriptor(principal: Principal = Depends(require_employee)):
    """Return the signed-in employee's saved face descriptor for on-device face-api.js comparison."""
    doc = await _my_employee(principal)
    descriptor = doc.get("face_descriptor") or None
    enrolled_at = aware(doc.get("face_enrolled_at")) if doc.get("face_enrolled_at") else None
    return FaceDescriptorView(
        has_face_descriptor=bool(descriptor),
        descriptor=descriptor,
        face_enrolled_at=enrolled_at,
    )


@router.post("/password", response_model=SelfPasswordResult)
async def change_my_password(
    payload: SelfPasswordChange,
    principal: Principal = Depends(require_employee),
):
    """Allow the signed-in employee to set or change their email login password."""
    employee = await _my_employee(principal)
    email = (employee.get("email") or "").strip().lower()
    if not email:
        raise HTTPException(
            status_code=400,
            detail="أضف بريداً إلكترونياً لحسابك أولاً عبر مدير النظام",
        )
    existing_hash = employee.get("password_hash") or ""
    if existing_hash:
        credential = payload.current_password
        access_code = (employee.get("access_code") or "").strip().upper()
        code_matches = bool(
            access_code
            and credential.strip()
            and secrets.compare_digest(credential.strip().upper(), access_code)
        )
        if not code_matches and not verify_password(credential, existing_hash):
            raise HTTPException(
                status_code=401,
                detail="كلمة المرور الحالية أو رمز الدخول غير صحيح",
            )
    await db.employees.update_one(
        {"id": principal.employee_id},
        {"$set": {"email": email, "password_hash": hash_password(payload.new_password)}},
    )
    return SelfPasswordResult(ok=True, has_password=True)


@router.get("/photo", response_class=Response)
async def my_photo(principal: Principal = Depends(require_employee)):
    return employee_photo_response(await _my_employee(principal))


@router.get("/tracking-consent", response_model=TrackingConsent)
async def my_tracking_consent(principal: Principal = Depends(require_employee)):
    employee = await _my_employee(principal)
    return TrackingConsent(enabled=bool(employee.get("background_tracking_consent", False)))


@router.post("/tracking-consent", response_model=TrackingConsent)
async def update_my_tracking_consent(
    payload: TrackingConsent, principal: Principal = Depends(require_employee)
):
    await _my_employee(principal)
    await db.employees.update_one(
        {"id": principal.employee_id},
        {"$set": {"background_tracking_consent": payload.enabled}},
    )
    return payload


@router.get("/location", response_model=WorkLocation | None)
async def my_location(principal: Principal = Depends(require_employee)):
    doc = await _my_employee(principal)
    if not doc.get("location_id"):
        return None
    loc = await db.locations.find_one({"id": doc["location_id"]})
    if not loc:
        return None
    loc["created_at"] = aware(loc.get("created_at"))
    return WorkLocation(**loc)


@router.get("/attendance", response_model=list[AttendanceRecord])
async def my_attendance(principal: Principal = Depends(require_employee)):
    employee = await _my_employee(principal)
    today = today_iso()
    month_start = f"{today[:7]}-01"
    live_docs = await db.attendance.find({"employee_id": principal.employee_id}).to_list(500)
    archive_docs = await db.attendance_archive.find(
        {"employee_id": principal.employee_id}
    ).to_list(500)
    for doc in archive_docs:
        doc["is_archived"] = True
    by_id = {doc["id"]: doc for doc in archive_docs}
    by_id.update({doc["id"]: doc for doc in live_docs})
    docs = list(by_id.values())
    month_docs = [doc for doc in docs if month_start <= doc.get("date", "") <= today]
    leaves = await db.leaves.find(
        {
            "employee_id": principal.employee_id,
            "status": "approved",
            "start_date": {"$lte": today},
            "end_date": {"$gte": month_start},
        }
    ).to_list(500)
    current_records = daily_attendance_records(
        employee,
        month_start,
        today,
        month_docs,
        leaves,
        today=today,
        now=now_time(),
    )

    shift_start, shift_end, grace = employee_shift(employee)
    older_records = []
    for doc in docs:
        if doc.get("date", "") >= month_start:
            continue
        record = dict(doc)
        record["status"] = record.get("status") or "present"
        record["created_at"] = aware(record.get("created_at"))
        record["check_in_at"] = aware(record.get("check_in_at"))
        record["late_minutes"] = late_minutes(
            record.get("check_in", ""),
            shift_start,
            grace,
            work_date=record.get("date"),
            work_days=employee.get("work_days"),
        )
        if not is_working_day(record.get("date", ""), employee.get("work_days")):
            record["away_minutes"] = 0
        else:
            record["away_minutes"] = effective_away_minutes(
                record, now_time(), today, shift_start, shift_end
            )
        older_records.append(AttendanceRecord(**record))
    return sorted(current_records + older_records, key=lambda record: record.date, reverse=True)


@router.post("/check-in", response_model=AttendanceRecord)
async def my_check_in(payload: SelfPunch, principal: Principal = Depends(require_employee)):
    employee = await _my_employee(principal)
    require_tracking_consent(employee)
    verify_employee_face(
        employee,
        payload.face_descriptor,
        require_enrolled=True,
        liveness_verified=payload.liveness_verified,
    )
    if payload.lat is not None or payload.lng is not None:
        require_fresh_location_timestamp(payload.location_timestamp_ms)
    record = await punch_in(
        employee,
        payload.lat,
        payload.lng,
        accuracy_m=payload.accuracy_m,
        require_accuracy=True,
        max_accuracy_m=CHECK_IN_MAX_ACCURACY_M,
    )
    record_date = record.get("date") if isinstance(record, dict) else getattr(record, "date", None)
    await sync_employee_open_payroll(employee, cycle_on=record_date or today_iso(), database=db)
    return record


@router.post("/check-out", response_model=AttendanceRecord)
async def my_check_out(
    payload: SelfPunch = Body(default_factory=SelfPunch),
    principal: Principal = Depends(require_employee),
):
    employee = await _my_employee(principal)
    if payload.lat is not None or payload.lng is not None:
        require_fresh_location_timestamp(payload.location_timestamp_ms)
    doc = await punch_out(
        principal.employee_id,
        lat=payload.lat,
        lng=payload.lng,
        accuracy_m=payload.accuracy_m,
        enforce_geofence=True,
        require_accuracy=True,
        max_accuracy_m=CHECK_IN_MAX_ACCURACY_M,
    )
    await sync_employee_open_payroll(employee, cycle_on=doc.get("date", today_iso()), database=db)
    doc["created_at"] = aware(doc.get("created_at"))
    doc["check_in_at"] = aware(doc.get("check_in_at"))
    return AttendanceRecord(**doc)


@router.post("/presence", response_model=PresenceStatus)
async def my_presence(payload: SelfPunch, principal: Principal = Depends(require_employee)):
    """Location heartbeat while punched in — leaving the site accrues away minutes."""
    employee = await _my_employee(principal)
    require_tracking_consent(employee)
    require_fresh_location_timestamp(payload.location_timestamp_ms)
    doc = await record_presence(
        employee,
        payload.lat,
        payload.lng,
        accuracy_m=payload.accuracy_m,
    )
    await sync_employee_open_payroll(employee, cycle_on=doc.get("date", today_iso()), database=db)
    late = int(doc.get("late_minutes", 0))
    away = int(doc.get("away_minutes", 0))
    return PresenceStatus(
        inside=bool(doc.get("_inside", True)),
        location_confident=bool(doc.get("_location_confident", True)),
        state_pending=bool(doc.get("_state_pending", False)),
        distance_m=round(doc["_distance"], 1) if doc.get("_distance") is not None else None,
        away_minutes=away,
        late_minutes=late,
        total_late_minutes=late + away,
        tracking=bool(doc.get("_tracking", False)),
        checked_out=bool(doc.get("check_out")),
        outside_since_at=doc.get("outside_since_at") or "",
        away_started_at=(
            doc.get("away_started_at")
            if "away_started_at" in doc
            else doc.get("outside_since_at") or ""
        ) or "",
        away_intervals=doc.get("away_intervals") or [],
    )


@router.post("/presence/batch", response_model=PresenceLocationBatchResult)
async def my_presence_batch(
    payload: PresenceLocationBatch,
    principal: Principal = Depends(require_employee),
):
    """Replay locally queued Android fixes in timestamp order after connectivity returns."""
    if any(sample.employee_id != principal.employee_id for sample in payload.samples):
        raise HTTPException(status_code=403, detail="لا يمكن مزامنة مواقع حساب موظف آخر")

    employee = await _my_employee(principal)
    require_tracking_consent(employee)
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    ordered = sorted(payload.samples, key=lambda sample: sample.observed_at_ms)
    acknowledged_ids: list[str] = []
    processed = 0
    ignored = 0
    checked_out = False

    for sample in ordered:
        too_far_ahead = sample.observed_at_ms > now_ms + 60_000
        too_old = sample.observed_at_ms < now_ms - 30 * 24 * 60 * 60 * 1000
        if too_far_ahead or too_old:
            acknowledged_ids.append(sample.event_id)
            ignored += 1
            continue

        observed_at = datetime.fromtimestamp(
            sample.observed_at_ms / 1000,
            tz=timezone.utc,
        )
        try:
            result = await record_presence(
                employee,
                sample.lat,
                sample.lng,
                observed_at=observed_at,
                event_id=sample.event_id,
                accuracy_m=sample.accuracy_m,
            )
        except HTTPException as exc:
            if exc.status_code not in {404, 409}:
                raise
            ignored += 1
            acknowledged_ids.append(sample.event_id)
            continue

        if result.get("_duplicate") or result.get("_ignored"):
            ignored += 1
        else:
            processed += 1
        checked_out = checked_out or bool(result.get("check_out"))
        acknowledged_ids.append(sample.event_id)

    if processed > 0:
        await sync_employee_open_payroll(employee, database=db)
    return PresenceLocationBatchResult(
        acknowledged_ids=acknowledged_ids,
        processed=processed,
        ignored=ignored,
        checked_out=checked_out,
    )


@router.get("/leaves", response_model=list[LeaveRequest])
async def my_leaves(principal: Principal = Depends(require_employee)):
    docs = (
        await db.leaves.find({"employee_id": principal.employee_id})
        .sort("created_at", -1)
        .to_list(500)
    )
    for d in docs:
        d["created_at"] = aware(d.get("created_at"))
    return [LeaveRequest(**d) for d in docs]


@router.get("/salary-deductions", response_model=MySalaryDeductionsResponse)
async def my_salary_deductions(principal: Principal = Depends(require_employee)):
    employee = await _my_employee(principal)
    summary = await compute_salary_deduction_summary(employee)
    docs = (
        await db.salary_deduction_requests.find({"employee_id": principal.employee_id})
        .sort("created_at", -1)
        .to_list(300)
    )
    return MySalaryDeductionsResponse(
        summary=summary,
        requests=[to_deduction_model(d) for d in docs],
    )


@router.post("/salary-deductions", response_model=SalaryDeductionRequest, status_code=201)
async def request_salary_deduction(
    payload: SelfSalaryDeductionCreate,
    principal: Principal = Depends(require_employee),
):
    employee = await _my_employee(principal)
    amount = round(float(payload.amount), 2)
    if amount <= 0:
        raise HTTPException(status_code=400, detail="المبلغ المطلوب يجب أن يكون أكبر من صفر")

    summary = await compute_salary_deduction_summary(employee)
    if summary.cycle_status in ("pending_receipt", "paid"):
        raise HTTPException(
            status_code=409,
            detail="تم اعتماد أو صرف راتب هذه الدورة بالفعل — يمكنك التقديم مع بداية الدورة الجديدة",
        )
    if not summary.can_request and summary.blocked_reason:
        raise HTTPException(status_code=400, detail=summary.blocked_reason)
    if amount > summary.available_net + 1e-6:
        raise HTTPException(
            status_code=400,
            detail=(
                f"المبلغ المطلوب يتجاوز صافي المستحق للأيام المكتملة في دورتك الحالية "
                f"({summary.available_net:,.0f} د.ع)"
            ),
        )

    reason_text = payload.reason.strip()
    req_doc = SalaryDeductionRequest(
        employee_id=principal.employee_id,
        employee_name=employee.get("name", ""),
        amount=amount,
        reason=reason_text,
        date=today_iso(),
        cycle_start=summary.cycle_start,
        cycle_end=summary.cycle_end,
        available_net=round(max(0.0, summary.available_net - amount), 2),
    )
    await db.salary_deduction_requests.insert_one(req_doc.model_dump())

    reason_note = f" السبب: {reason_text}" if reason_text else ""
    await notify_manager_event(
        kind="deduction_request",
        employee=employee,
        date=req_doc.date,
        message=(
            f"طلب {employee.get('name', '')} استقطاعاً من راتبه بمبلغ "
            f"{amount:,.0f} د.ع في دورته الحالية ({summary.cycle_start} إلى {summary.cycle_end}).{reason_note}"
        ),
    )
    return req_doc


@router.delete("/salary-deductions/{request_id}", response_model=DeleteResult)
async def cancel_my_salary_deduction(
    request_id: str,
    principal: Principal = Depends(require_employee),
):
    doc = await db.salary_deduction_requests.find_one(
        {"id": request_id, "employee_id": principal.employee_id}
    )
    if not doc:
        raise HTTPException(status_code=404, detail="طلب الاستقطاع غير موجود")
    if doc.get("status") != "pending":
        raise HTTPException(status_code=409, detail="لا يمكن إلغاء طلب تمت مراجعته بالفعل")
    await db.salary_deduction_requests.delete_one(
        {"id": request_id, "employee_id": principal.employee_id, "status": "pending"}
    )
    return DeleteResult(id=request_id, deleted=True)


@router.get("/leave-balance", response_model=LeaveBalance)
async def my_leave_balance(principal: Principal = Depends(require_employee)):
    return await leave_balance(await _my_employee(principal))


@router.get("/cycles", response_model=list[EmployeeCycleSummary])
async def my_cycles(
    limit: int = 7,
    principal: Principal = Depends(require_employee),
):
    """Return the signed-in employee's current cycle plus up to 6 previous cycles."""
    employee = await _my_employee(principal)
    cycles = employee_pay_cycles(employee, today_iso(), limit=max(1, min(limit, 13)))
    return [
        EmployeeCycleSummary(
            cycle_start=start,
            cycle_end=end,
            label=cycle_label(start),
            is_current=(idx == 0),
        )
        for idx, (start, end) in enumerate(cycles)
    ]


@router.get("/report", response_model=EmployeeReport)
async def my_report(
    month: str | None = None,
    cycle: Literal["current", "previous"] | None = None,
    cycle_start: str | None = None,
    principal: Principal = Depends(require_employee),
):
    provided = sum(x is not None for x in (month, cycle, cycle_start))
    if provided > 1:
        raise HTTPException(status_code=400, detail="اختر دورة أو شهرًا واحدًا للتقرير")
    try:
        return await build_report(
            await _my_employee(principal),
            month=month,
            cycle=cycle,
            cycle_start=cycle_start,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/products", response_model=list[EmployeeProductView])
async def my_products(
    search: str | None = None,
    barcode: str | None = None,
    principal: Principal = Depends(require_employee),
):
    """Only the signed-in employee's own products and expiry batches."""
    query = {"employee_id": principal.employee_id}
    clean_barcode = (barcode or "").strip()
    clean_search = (search or "").strip()
    if clean_barcode:
        query["barcode"] = clean_barcode
    elif clean_search:
        query["$or"] = [
            {"barcode": clean_search},
            {"name": {"$regex": re.escape(clean_search), "$options": "i"}},
        ]
    today = date.fromisoformat(today_iso())
    today_iso_value = today.isoformat()
    docs = await db.employee_products.aggregate(
        [
            {"$match": query},
            {
                "$addFields": {
                    "_unhandled_expiry_batches": {
                        "$filter": {
                            "input": {"$ifNull": ["$expiry_dates", []]},
                            "as": "batch",
                            "cond": {"$ne": ["$$batch.handled", True]},
                        }
                    }
                }
            },
            {
                "$addFields": {
                    "_effective_expiry_batches": {
                        "$cond": [
                            {
                                "$gt": [
                                    {"$size": "$_unhandled_expiry_batches"},
                                    0,
                                ]
                            },
                            "$_unhandled_expiry_batches",
                            {"$ifNull": ["$expiry_dates", []]},
                        ]
                    }
                }
            },
            {
                "$addFields": {
                    "_upcoming_expiry_batches": {
                        "$filter": {
                            "input": "$_effective_expiry_batches",
                            "as": "batch",
                            "cond": {
                                "$gte": ["$$batch.expiry_date", today_iso_value]
                            },
                        }
                    },
                    "_expired_expiry_batches": {
                        "$filter": {
                            "input": "$_effective_expiry_batches",
                            "as": "batch",
                            "cond": {
                                "$lt": ["$$batch.expiry_date", today_iso_value]
                            },
                        }
                    },
                }
            },
            {
                "$addFields": {
                    "_expiry_group": {
                        "$cond": [
                            {"$gt": [{"$size": "$_upcoming_expiry_batches"}, 0]},
                            0,
                            {
                                "$cond": [
                                    {"$gt": [{"$size": "$_expired_expiry_batches"}, 0]},
                                    1,
                                    2,
                                ]
                            },
                        ]
                    },
                    "_nearest_upcoming_expiry": {
                        "$min": {
                            "$map": {
                                "input": "$_upcoming_expiry_batches",
                                "as": "batch",
                                "in": "$$batch.expiry_date",
                            }
                        }
                    },
                    "_nearest_expired_expiry": {
                        "$max": {
                            "$map": {
                                "input": "$_expired_expiry_batches",
                                "as": "batch",
                                "in": "$$batch.expiry_date",
                            }
                        }
                    },
                }
            },
            {
                "$sort": {
                    "_expiry_group": 1,
                    "_nearest_upcoming_expiry": 1,
                    "_nearest_expired_expiry": -1,
                    "created_at": -1,
                    "id": 1,
                }
            },
            {"$limit": 5000},
            {
                "$project": {
                    "_id": 0,
                    "id": 1,
                    "name": 1,
                    "barcode": 1,
                    "expiry_dates": 1,
                    "custom_reminder_days": 1,
                    "created_at": 1,
                    "has_photo": {
                        "$ne": [{"$ifNull": ["$photo_data", ""]}, ""]
                    },
                }
            },
        ]
    ).to_list(5000)
    return [_product_view(doc, today) for doc in docs]


@router.post("/products", response_model=EmployeeProductView, status_code=201)
async def add_my_product(
    payload: EmployeeProductCreate,
    principal: Principal = Depends(require_employee),
):
    """The session owns the new product; clients cannot assign it to another employee."""
    employee = await _my_employee(principal)
    if payload.barcode:
        existing = await db.employee_products.find_one(
            {"employee_id": employee["id"], "barcode": payload.barcode}
        )
        if existing:
            raise HTTPException(
                status_code=409,
                detail=f"هذا الباركود مسجّل للمادة «{existing.get('name', '')}»",
            )

    product = EmployeeProductRecord(
        employee_id=employee["id"],
        name=payload.name,
        barcode=payload.barcode,
        expiry_dates=[
            ProductExpiryBatch(expiry_date=expiry_date)
            for expiry_date in payload.expiry_dates
        ],
        custom_reminder_days=payload.custom_reminder_days,
    )
    document = product.model_dump()
    document["photo_data"] = payload.photo_data
    try:
        await db.employee_products.insert_one(document)
    except DuplicateKeyError:
        if not payload.barcode:
            raise
        existing = await db.employee_products.find_one(
            {"employee_id": employee["id"], "barcode": payload.barcode}
        )
        if not existing:
            raise
        raise HTTPException(
            status_code=409,
            detail=f"هذا الباركود مسجّل للمادة «{existing.get('name', '')}»",
        ) from None
    return _product_view(document, date.fromisoformat(today_iso()))


@router.get("/products/{product_id}/photo", response_class=Response)
async def my_product_photo(
    product_id: str,
    principal: Principal = Depends(require_employee),
):
    """Only the signed-in employee can view the photo of their own product."""
    product = await db.employee_products.find_one(
        {"id": product_id, "employee_id": principal.employee_id}
    )
    if not product:
        raise HTTPException(status_code=404, detail="المادة غير موجودة")
    return product_photo_response(product)


@router.patch("/products/{product_id}", response_model=EmployeeProductView)
async def update_my_product(
    product_id: str,
    payload: EmployeeProductUpdate,
    principal: Principal = Depends(require_employee),
):
    """Update only a product owned by the signed-in employee."""
    await _my_employee(principal)
    document = await db.employee_products.find_one(
        {"id": product_id, "employee_id": principal.employee_id}
    )
    if not document:
        raise HTTPException(status_code=404, detail="المادة غير موجودة")

    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        raise HTTPException(status_code=400, detail="لا توجد تعديلات للحفظ")
    if updates.get("name", "not-set") is None:
        raise HTTPException(status_code=422, detail="اسم المادة مطلوب")
    new_barcode = updates.get("barcode")
    if new_barcode:
        existing = await db.employee_products.find_one(
            {"employee_id": principal.employee_id, "barcode": new_barcode}
        )
        if existing and existing.get("id") != product_id:
            raise HTTPException(
                status_code=409,
                detail=f"هذا الباركود مسجّل للمادة «{existing.get('name', '')}»",
            )

    add_expiry_date = updates.pop("add_expiry_date", None)
    if add_expiry_date:
        batches = document.get("expiry_dates") or []
        if len(batches) >= 50:
            raise HTTPException(status_code=409, detail="وصلت المادة إلى الحد الأقصى للتواريخ")
        if any(batch.get("expiry_date") == add_expiry_date for batch in batches):
            raise HTTPException(status_code=409, detail="تاريخ الانتهاء مسجّل لهذه المادة مسبقًا")
        updates["expiry_dates"] = [
            *batches,
            ProductExpiryBatch(expiry_date=add_expiry_date).model_dump(),
        ]

    if not updates:
        raise HTTPException(status_code=400, detail="لا توجد تعديلات للحفظ")

    try:
        result = await db.employee_products.update_one(
            {"id": product_id, "employee_id": principal.employee_id},
            {"$set": updates},
        )
    except DuplicateKeyError:
        if not new_barcode:
            raise
        existing = await db.employee_products.find_one(
            {"employee_id": principal.employee_id, "barcode": new_barcode}
        )
        if not existing or existing.get("id") == product_id:
            raise
        raise HTTPException(
            status_code=409,
            detail=f"هذا الباركود مسجّل للمادة «{existing.get('name', '')}»",
        ) from None
    if not result.matched_count:
        raise HTTPException(status_code=404, detail="المادة غير موجودة")
    document.update(updates)
    return _product_view(document, date.fromisoformat(today_iso()))


@router.patch(
    "/products/{product_id}/expiry-dates/{batch_id}",
    response_model=EmployeeProductView,
)
async def update_my_product_expiry_batch(
    product_id: str,
    batch_id: str,
    payload: ProductExpiryBatchUpdate,
    principal: Principal = Depends(require_employee),
):
    """Mark one of the signed-in employee's expiry batches handled or reopen it."""
    await _my_employee(principal)
    handled_at = now_utc() if payload.handled else None
    result = await db.employee_products.update_one(
        {
            "id": product_id,
            "employee_id": principal.employee_id,
            "expiry_dates.id": batch_id,
        },
        {
            "$set": {
                "expiry_dates.$.handled": payload.handled,
                "expiry_dates.$.handled_at": handled_at,
            }
        },
    )
    if not result.matched_count:
        raise HTTPException(status_code=404, detail="تاريخ الصلاحية غير موجود")

    document = await db.employee_products.find_one(
        {"id": product_id, "employee_id": principal.employee_id}
    )
    if not document:
        raise HTTPException(status_code=404, detail="المادة غير موجودة")
    return _product_view(document, date.fromisoformat(today_iso()))


@router.delete(
    "/products/{product_id}/expiry-dates/{batch_id}",
    response_model=EmployeeProductView,
)
async def delete_my_product_expiry_batch(
    product_id: str,
    batch_id: str,
    principal: Principal = Depends(require_employee),
):
    """Delete one expiry batch without deleting its product or other batches."""
    await _my_employee(principal)
    result = await db.employee_products.update_one(
        {
            "id": product_id,
            "employee_id": principal.employee_id,
            "expiry_dates.id": batch_id,
        },
        {"$pull": {"expiry_dates": {"id": batch_id}}},
    )
    if not result.matched_count:
        raise HTTPException(status_code=404, detail="تاريخ الصلاحية غير موجود")

    document = await db.employee_products.find_one(
        {"id": product_id, "employee_id": principal.employee_id}
    )
    if not document:
        raise HTTPException(status_code=404, detail="المادة غير موجودة")
    return _product_view(document, date.fromisoformat(today_iso()))


@router.delete("/products/{product_id}", response_model=DeleteResult)
async def delete_my_product(
    product_id: str,
    principal: Principal = Depends(require_employee),
):
    """Delete only a product owned by the signed-in employee."""
    await _my_employee(principal)
    result = await db.employee_products.delete_one(
        {"id": product_id, "employee_id": principal.employee_id}
    )
    if not result.deleted_count:
        raise HTTPException(status_code=404, detail="المادة غير موجودة")
    return DeleteResult(id=product_id, deleted=True)


@router.post("/leaves", response_model=LeaveRequest, status_code=201)
async def request_leave(payload: SelfLeaveCreate, principal: Principal = Depends(require_employee)):
    # The session decides whose leave this is — the body carries no employee_id at all.
    employee = await _my_employee(principal)
    if payload.end_date < payload.start_date:
        raise HTTPException(
            status_code=400, detail="تاريخ النهاية يجب أن يكون بعد تاريخ البداية أو مساوياً له"
        )

    # Monthly quota, counted over the employee's hire-date cycle (not the calendar month).
    balance = await leave_balance(employee)
    if balance.remaining <= 0:
        raise HTTPException(
            status_code=409,
            detail=(
                f"استنفدت رصيد إجازاتك لهذه الدورة ({balance.used} من {balance.quota}) — "
                f"الدورة الحالية {balance.cycle_start} إلى {balance.cycle_end}. "
                "يمكنك التقديم بعد بداية الدورة القادمة."
            ),
        )
    if not (balance.cycle_start <= payload.start_date <= balance.cycle_end):
        raise HTTPException(
            status_code=400,
            detail=(
                f"يمكنك طلب إجازة ضمن دورتك الحالية فقط ({balance.cycle_start} إلى {balance.cycle_end})"
            ),
        )

    leave = LeaveRequest(
        **{**payload.model_dump(), "employee_id": principal.employee_id},
    )
    await db.leaves.insert_one(leave.model_dump())
    leave_type = {"annual": "سنوية", "sick": "مرضية", "unpaid": "بدون راتب"}[leave.leave_type]
    reason = f" السبب: {leave.reason.strip()}" if leave.reason.strip() else ""
    await notify_manager_event(
        kind="leave_request",
        employee=employee,
        message=(
            f"طلب {employee.get('name', '')} إجازة {leave_type} من "
            f"{leave.start_date} إلى {leave.end_date}.{reason}"
        ),
    )
    return leave


@router.get("/notifications", response_model=list[Notification])
async def my_notifications(limit: int = 30, principal: Principal = Depends(require_employee)):
    docs = (
        await db.notifications.find({"audience": "employee", "employee_id": principal.employee_id})
        .sort("created_at", -1)
        .to_list(min(limit, 100))
    )
    for d in docs:
        d["created_at"] = aware(d.get("created_at"))
    return [Notification(**d) for d in docs]


@router.get("/notifications/summary", response_model=NotificationSummary)
async def my_notifications_summary(principal: Principal = Depends(require_employee)):
    base = {"audience": "employee", "employee_id": principal.employee_id}
    unread = await db.notifications.count_documents({**base, "read": False})
    total = await db.notifications.count_documents(base)
    return NotificationSummary(unread=unread, total=total)


@router.post("/notifications/read-all", response_model=MarkAllResult)
async def read_my_notifications(principal: Principal = Depends(require_employee)):
    result = await db.notifications.update_many(
        {"audience": "employee", "employee_id": principal.employee_id, "read": False},
        {"$set": {"read": True}},
    )
    return MarkAllResult(updated=result.modified_count)


@router.post("/notifications/{note_id}/read", response_model=Notification)
async def read_my_notification(note_id: str, principal: Principal = Depends(require_employee)):
    "Mark one of the signed-in employee's own notifications as read."
    query = {
        "id": note_id,
        "audience": "employee",
        "employee_id": principal.employee_id,
    }
    doc = await db.notifications.find_one(query)
    if not doc:
        raise HTTPException(status_code=404, detail="الإشعار غير موجود")
    await db.notifications.update_one(query, {"$set": {"read": True}})
    fresh = await db.notifications.find_one(query)
    fresh["created_at"] = aware(fresh.get("created_at"))
    return Notification(**fresh)


@router.get("/messages", response_model=list[Message])
async def my_messages(thread: str = "direct", principal: Principal = Depends(require_employee)):
    """Own private thread with the manager, or the team channel."""
    query: dict = (
        {"thread": GROUP_THREAD}
        if thread == GROUP_THREAD
        else {"thread": "direct", "employee_id": principal.employee_id}
    )
    docs = await db.messages.find(query, {"attachment_data": 0}).sort("created_at", 1).to_list(500)
    return [message_model(d) for d in docs]


@router.get("/messages/{message_id}/attachment")
async def my_message_attachment(
    message_id: str,
    principal: Principal = Depends(require_employee),
) -> Response:
    """Employees may fetch media only from their own private thread or the team channel."""
    document = await db.messages.find_one(
        {
            "id": message_id,
            "$or": [
                {"thread": GROUP_THREAD},
                {"thread": "direct", "employee_id": principal.employee_id},
            ],
        },
        {"attachment": 1, "attachment_data": 1},
    )
    return message_attachment_response(document)


@router.post("/messages", response_model=Message, status_code=201)
async def send_my_message(payload: MessageSend, principal: Principal = Depends(require_employee)):
    if not payload.body.strip() and payload.attachment is None:
        raise HTTPException(
            status_code=400,
            detail="اكتب رسالة أو أرفق صورة",
        )
    employee = await _my_employee(principal)
    # The employee id always comes from the session — a spoofed one in the body is ignored.
    return await send_message(
        thread=payload.thread,
        employee_id=employee["id"],
        sender="employee",
        sender_name=employee.get("name", ""),
        body=payload.body,
        attachment=payload.attachment,
    )


@router.post("/messages/read", response_model=MarkAllResult)
async def read_my_messages(payload: MessageSend, principal: Principal = Depends(require_employee)):
    updated = await mark_thread_read(
        thread=payload.thread, employee_id=principal.employee_id, reader="employee"
    )
    return MarkAllResult(updated=updated)


@router.get("/adjustments", response_model=list[Adjustment])
async def my_adjustments(
    cycle: Literal["current", "previous"] | None = None,
    cycle_start: str | None = None,
    principal: Principal = Depends(require_employee),
):
    """Own bonuses and deductions, each with the reason the manager stated."""
    if cycle is not None and cycle_start is not None:
        raise HTTPException(status_code=400, detail="اختر دورة واحدة للحوافز والخصومات")
    query: dict = {"employee_id": principal.employee_id}
    if cycle is not None or cycle_start is not None:
        employee = await _my_employee(principal)
        try:
            resolved_start, resolved_end = resolve_cycle_bounds(
                employee, cycle=cycle, cycle_start=cycle_start, on=today_iso()
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        query = cycle_adjustment_query(principal.employee_id, resolved_start, resolved_end)
    docs = (
        await db.adjustments.find(query)
        .sort("date", -1)
        .to_list(300)
    )
    return [adjustment_model(d) for d in docs]


@router.get("/payroll", response_model=list[PayrollItem])
async def my_payroll(
    month: str | None = None,
    cycle: Literal["current", "previous"] | None = None,
    cycle_start: str | None = None,
    all: bool = False,
    principal: Principal = Depends(require_employee),
):
    if all and (month is not None or cycle is not None or cycle_start is not None):
        raise HTTPException(status_code=400, detail="اختر عرض كل الدورات أو دورة/شهراً محدداً")
    if sum(x is not None for x in (month, cycle, cycle_start)) > 1:
        raise HTTPException(status_code=400, detail="اختر دورة أو شهراً واحداً للمسير")
    query = {"employee_id": principal.employee_id}
    live_ready = has_live_payroll_collections(db)
    if all:
        if live_ready:
            employee = await _my_employee(principal)
            await live_payroll_doc_for_cycle(employee, today_iso(), persist=True, database=db)
        docs = await db.payroll.find(query).sort([("cycle_start", -1), ("created_at", -1)]).to_list(200)
        if live_ready:
            refreshed: list[dict] = []
            for d in docs:
                if d.get("status") not in FROZEN_PAYROLL_STATUSES and d.get("cycle_start"):
                    updated = await live_payroll_doc_for_cycle(
                        employee,
                        d["cycle_start"],
                        existing_doc=d,
                        persist=True,
                        database=db,
                    )
                    if updated is not None:
                        refreshed.append(updated)
                        continue
                refreshed.append(d)
            docs = refreshed
    else:
        if cycle is not None or cycle_start is not None:
            employee = await _my_employee(principal)
            try:
                resolved_start, _ = resolve_cycle_bounds(
                    employee, cycle=cycle, cycle_start=cycle_start, on=today_iso()
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
            if live_ready:
                doc = await live_payroll_doc_for_cycle(
                    employee,
                    resolved_start,
                    persist=True,
                    database=db,
                )
                docs = [doc] if doc else []
            else:
                query["cycle_start"] = resolved_start
                docs = await db.payroll.find(query).to_list(100)
        else:
            target_month = month or current_month()
            if live_ready:
                employee = await _my_employee(principal)
                today = today_iso()
                ref_date = today if today.startswith(target_month) else f"{target_month}-15"
                doc = await live_payroll_doc_for_cycle(
                    employee,
                    ref_date,
                    persist=True,
                    database=db,
                )
                docs = [doc] if doc else await db.payroll.find({**query, "month": target_month}).to_list(100)
            else:
                query["month"] = target_month
                docs = await db.payroll.find(query).to_list(100)
    for d in docs:
        d["created_at"] = aware(d.get("created_at"))
        for field in ("payment_approved_at", "paid_at", "received_at"):
            if d.get(field) is not None:
                d[field] = aware(d[field])
    return [PayrollItem(**d) for d in docs]


@router.post("/payroll/{item_id}/confirm-receipt", response_model=PayrollItem)
async def confirm_my_payroll_receipt(
    item_id: str,
    principal: Principal = Depends(require_employee),
):
    """Complete a pending salary payment once the employee presses «تم الاستلام»."""
    query = {"id": item_id, "employee_id": principal.employee_id}
    doc = await db.payroll.find_one(query)
    if not doc:
        raise HTTPException(status_code=404, detail="بند المسير غير موجود")
    status = doc.get("status", "draft")
    if status == "paid":
        raise HTTPException(status_code=409, detail="تم تأكيد استلام هذه الدفعة مسبقاً")
    if status != "pending_receipt":
        raise HTTPException(status_code=409, detail="لم يتم اعتماد دفع هذه الدورة من الإدارة بعد")

    employee = await _my_employee(principal)
    received_at = now_utc()
    archived = await settle_cycle(doc)
    result = await db.payroll.update_one(
        {**query, "status": "pending_receipt"},
        {
            "$set": {
                "status": "paid",
                "paid_at": received_at,
                "received_at": received_at,
                "archived_days": archived,
            }
        },
    )
    if not result.matched_count:
        raise HTTPException(status_code=409, detail="تمت معالجة هذه الدفعة مسبقاً")

    fresh = await db.payroll.find_one(query)
    cycle_start = fresh.get("cycle_start") or fresh.get("month", "")
    cycle_end = fresh.get("cycle_end") or cycle_start
    await notify_manager_event(
        kind="payroll",
        employee=employee,
        date=cycle_end or today_iso(),
        message=(
            f"أكد {employee.get('name', 'الموظف')} استلام راتب الدورة "
            f"{cycle_start} إلى {cycle_end} بصافي {fresh.get('net', 0):,.0f} د.ع."
        ),
    )
    fresh["created_at"] = aware(fresh.get("created_at"))
    for field in ("payment_approved_at", "paid_at", "received_at"):
        if fresh.get(field) is not None:
            fresh[field] = aware(fresh.get(field))
    return PayrollItem(**fresh)
