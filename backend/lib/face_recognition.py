"""Server-side validation, liveness, uniqueness, and matching for 128-d face-api.js descriptors."""

from __future__ import annotations

import math
from typing import Sequence

from fastapi import HTTPException

FACE_DESCRIPTOR_LENGTH = 128
FACE_MATCH_THRESHOLD = 0.55


def require_liveness_verified(liveness_verified: bool) -> None:
    """Reject spoofed / static-photo submissions flagged without live facial verification."""
    if not liveness_verified:
        raise HTTPException(
            status_code=403,
            detail="تعذّر التحقق من حيوية الوجه — يرجى الوقوف شخصياً أمام الكاميرا وعدم استخدام صورة ثابتة.",
        )


def validate_face_descriptor(raw: object) -> list[float]:
    """Validate and normalize a 128-element finite floating-point face descriptor."""
    if not isinstance(raw, (list, tuple)) or len(raw) != FACE_DESCRIPTOR_LENGTH:
        raise HTTPException(
            status_code=422,
            detail="بصمة الوجه غير صالحة — يرجى إعادة التقاط الوجه بوضوح.",
        )

    cleaned: list[float] = []
    squared_norm = 0.0
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            raise HTTPException(
                status_code=422,
                detail="بصمة الوجه غير صالحة — يرجى إعادة التقاط الوجه بوضوح.",
            )
        value = float(item)
        if not math.isfinite(value) or abs(value) > 10.0:
            raise HTTPException(
                status_code=422,
                detail="بصمة الوجه غير صالحة — يرجى إعادة التقاط الوجه بوضوح.",
            )
        cleaned.append(value)
        squared_norm += value * value

    norm = math.sqrt(squared_norm)
    if norm < 0.1 or norm > 5.0:
        raise HTTPException(
            status_code=422,
            detail="تعذّر قراءة ملامح وجه واضحة — يرجى إعادة المحاولة في إضاءة جيدة.",
        )
    return cleaned


def euclidean_distance(first: Sequence[float], second: Sequence[float]) -> float:
    """Standard L2 Euclidean distance used by face-api.js descriptors."""
    if len(first) != len(second) or len(first) != FACE_DESCRIPTOR_LENGTH:
        raise ValueError("Descriptors must both have length 128")
    return math.sqrt(sum((float(a) - float(b)) ** 2 for a, b in zip(first, second)))


async def ensure_unique_employee_face(
    database,
    descriptor: Sequence[float],
    *,
    exclude_employee_id: str | None = None,
    threshold: float = FACE_MATCH_THRESHOLD,
) -> None:
    """Ensure every enrolled employee owns a distinct face print within the organization."""
    employees_col = getattr(database, "employees", None)
    if employees_col is None or not hasattr(employees_col, "find"):
        return
    docs = await employees_col.find(
        {"face_descriptor": {"$exists": True, "$ne": None}}
    ).to_list(2000)
    for doc in docs:
        if exclude_employee_id and doc.get("id") == exclude_employee_id:
            continue
        raw = doc.get("face_descriptor")
        if not raw:
            continue
        try:
            saved = validate_face_descriptor(raw)
        except HTTPException:
            continue
        if euclidean_distance(saved, descriptor) <= threshold:
            other_name = doc.get("name") or "موظف آخر"
            raise HTTPException(
                status_code=409,
                detail=f"بصمة الوجه مسجّلة مسبقاً للموظف «{other_name}» — لكل موظف بصمة وجه واحدة مستقلة.",
            )


def verify_employee_face(
    employee: dict,
    candidate_descriptor: object,
    *,
    require_enrolled: bool = True,
    liveness_verified: bool = True,
    threshold: float = FACE_MATCH_THRESHOLD,
) -> float | None:
    """Verify live candidate descriptor against an employee's enrolled face descriptor."""
    saved_raw = employee.get("face_descriptor")
    if not saved_raw:
        if require_enrolled:
            raise HTTPException(
                status_code=403,
                detail="لم يتم تسجيل بصمة الوجه لحسابك بعد — يرجى مراجعة الإدارة لتسجيل بصمة الوجه.",
            )
        return None

    require_liveness_verified(liveness_verified)

    if candidate_descriptor is None:
        raise HTTPException(
            status_code=403,
            detail="يلزم التحقق من بصمة الوجه عبر الكاميرا الأمامية قبل تسجيل الحضور.",
        )

    saved = validate_face_descriptor(saved_raw)
    candidate = validate_face_descriptor(candidate_descriptor)
    distance = euclidean_distance(saved, candidate)
    if distance > threshold:
        raise HTTPException(
            status_code=403,
            detail="بصمة الوجه غير مطابقة لبصمة الموظف المسجلة — تم إيقاف تسجيل الحضور.",
        )
    return distance
