"""Booking orchestration around the LLM red-flag safety check.

Clinic rules still live in ``rules.py``. This service only decides the order:

1. Run the LLM red-flag check on the validated reason.
2. If it is a red flag, save an urgent case BEFORE clinic rules are checked.
3. Call the normal booking rules, marking a successful appointment urgent.
4. If a rule refuses the booking, keep the urgent case and attach the emergency
   message to the refusal.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from sqlmodel import Session

from .. import rules
from ..auth import Actor
from ..config import clinic_now
from ..errors import ApiError
from ..models import Appointment, UrgentCase
from ..schemas import AppointmentCreate
from .llm import (
    EMERGENCY_MESSAGE,
    LLM_FAILURE_MESSAGE,
    LLMUnavailable,
    RedFlagResult,
    check_red_flags,
)


@dataclass
class BookingResult:
    appointment: Appointment
    red_flag: RedFlagResult | None = None
    urgent_case_id: int | None = None

    @property
    def is_urgent(self) -> bool:
        return bool(self.red_flag and self.red_flag.red_flag)


def _emergency_extra(result: RedFlagResult, case_id: int | None) -> dict:
    extra: dict = {
        "urgent": True,
        "emergency_message": EMERGENCY_MESSAGE,
        "category": result.category,
    }
    if case_id is not None:
        extra["urgent_case_id"] = case_id
    return extra


def book_with_safety_check(
    db: Session,
    actor: Actor,
    payload: AppointmentCreate,
    now: datetime | None = None,
) -> BookingResult:
    now = now or clinic_now()

    # 1. Safety check comes BEFORE any clinic booking rule.
    try:
        red_flag = check_red_flags(payload.reason)
    except LLMUnavailable:
        # Fail closed: never silently book without a completed safety check.
        raise ApiError(503, "LLM_UNAVAILABLE", LLM_FAILURE_MESSAGE)

    if not red_flag.red_flag:
        appointment = rules.book(db, actor, payload, now=now, urgent=False)
        return BookingResult(appointment=appointment, red_flag=red_flag)

    # 2. A red flag needs a saved urgent case even if the booking is later refused.
    try:
        patient = rules.resolve_patient(db, actor, payload)
        case = UrgentCase(
            patient_id=patient.patient_id,
            reason=payload.reason,
            category=red_flag.category,
            explanation=red_flag.why,
            created_at=now,
        )
        db.add(case)
        # Commit the urgent case (and a staff walk-in patient if needed) separately
        # from the booking transaction, so a later clinic-rule refusal cannot erase it.
        db.commit()
        db.refresh(case)
        case_id = case.id
    except ApiError as exc:
        db.rollback()
        # Still show the emergency advice alongside the identity/input error.
        exc.extra.update(_emergency_extra(red_flag, None))
        raise

    # 3. Continue with the existing clinic-rule validation.
    try:
        appointment = rules.book(db, actor, payload, now=now, urgent=True)
    except ApiError as exc:
        # includes RuleViolation (409) and not-found/other API errors.
        exc.extra.update(_emergency_extra(red_flag, case_id))
        raise

    return BookingResult(
        appointment=appointment,
        red_flag=red_flag,
        urgent_case_id=case_id,
    )
