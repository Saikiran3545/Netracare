from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from ..auth import Actor, require_role
from ..config import clinic_now
from ..db import get_db
from ..errors import ApiError
from ..models import Patient, UrgentCase
from ..schemas import UrgentCaseOut

router = APIRouter(tags=["urgent-cases"])


def _urgent_case_out(db: Session, case: UrgentCase) -> UrgentCaseOut:
    patient = db.get(Patient, case.patient_id)
    return UrgentCaseOut(
        id=case.id or 0,
        patient_id=case.patient_id,
        patient_name=patient.name if patient else case.patient_id,
        reason=case.reason,
        category=case.category,
        explanation=case.explanation,
        created_at=case.created_at,
        seen_at=case.seen_at,
        seen_by=case.seen_by,
    )


@router.get("/urgent-cases", response_model=list[UrgentCaseOut])
def list_urgent_cases(
    include_seen: bool = Query(default=False),
    actor: Actor = Depends(require_role("staff")),
    db: Session = Depends(get_db),
) -> list[UrgentCaseOut]:
    statement = select(UrgentCase)
    if not include_seen:
        statement = statement.where(UrgentCase.seen_at.is_(None))
    statement = statement.order_by(UrgentCase.created_at.desc(), UrgentCase.id.desc())
    cases = db.exec(statement).all()
    return [_urgent_case_out(db, case) for case in cases]


@router.post("/urgent-cases/{case_id}/seen", response_model=UrgentCaseOut)
def mark_urgent_case_seen(
    case_id: int,
    actor: Actor = Depends(require_role("staff")),
    db: Session = Depends(get_db),
) -> UrgentCaseOut:
    case = db.get(UrgentCase, case_id)
    if case is None:
        raise ApiError(404, "NOT_FOUND", "That urgent case could not be found.")
    if case.seen_at is None:
        case.seen_at = clinic_now()
        case.seen_by = actor.staff_name or "Staff"
        db.add(case)
        db.commit()
        db.refresh(case)
    return _urgent_case_out(db, case)
