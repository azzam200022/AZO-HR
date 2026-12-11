"""Server-side validation and matching for 128-d face-api.js face descriptors."""

from __future__ import annotations

import math
from typing import Sequence

from fastapi import HTTPException

FACE_DESCRIPTOR_LENGTH = 128
FACE_MATCH_THRESHOLD = 0.55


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


def verify_employee_face(
    employee: dict,
    candidate_descriptor: object,
    *,
    require_enrolled: bool = True,
    threshold: float = FACE_MATCH_THRESHOLD,
) -> float | None:
    """Verify candidate descriptor against an employee's enrolled face descriptor."""
    saved_raw = employee.get("face_descriptor")
    if not saved_raw:
        if require_enrolled:
            raise HTTPException(
                status_code=403,
                detail="لم يتم تسجيل بصمة الوجه لحسابك بعد — يرجى مراجعة الإدارة لتسجيل بصمة الوجه.",
            )
        return None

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
