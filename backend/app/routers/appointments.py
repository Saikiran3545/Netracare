from __future__ import annotations

from datetime import date as date_type

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from .. import rules
from ..auth import Actor, get_actor
from ..config import clinic_now
from ..db import get_db
from ..errors import ApiError, RuleViolation
from ..models import Appointment
from ..schemas import AppointmentCompleteIn, AppointmentCreate, AppointmentOut
from ..serializers import appointment_out
from ..services.appointment_service import book_with_safety_check
from ..services.llm import EMERGENCY_MESSAGE

router = APIRouter(tags=["appointments"])


@router.post("/appointments", response_model=AppointmentOut, status_code=201)
def create_appointment(
    payload: AppointmentCreate,
    actor: Actor = Depends(get_actor),
    db: Session = Depends(get_db),
) -> AppointmentOut:
    result = book_with_safety_check(db, actor, payload, now=clinic_now())
    emergency_message = EMERGENCY_MESSAGE if result.is_urgent else None
    return appointment_out(
        db,
        result.appointment,
        actor,
        clinic_now(),
        emergency_message=emergency_message,
    )


@router.get("/appointments", response_model=list[AppointmentOut])
def list_appointments(
    day: date_type | None = Query(default=None, alias="date"),
    status: str | None = Query(default=None),
    actor: Actor = Depends(get_actor),
    db: Session = Depends(get_db),
) -> list[AppointmentOut]:
    statement = select(Appointment)

    if actor.role == "patient":
        statement = statement.where(Appointment.patient_id == actor.patient_id)
    elif actor.role == "doctor":
        statement = statement.where(Appointment.doctor_id == actor.doctor_id)
    # Staff see every appointment.

    if day is not None:
        statement = statement.where(Appointment.date == day)
    if status:
        statement = statement.where(Appointment.status == status)

    statement = statement.order_by(Appointment.date, Appointment.start_time)
    appointments = db.exec(statement).all()
    now = clinic_now()
    return [appointment_out(db, item, actor, now) for item in appointments]


@router.get("/appointments/{appointment_id}", response_model=AppointmentOut)
def get_appointment(
    appointment_id: str,
    actor: Actor = Depends(get_actor),
    db: Session = Depends(get_db),
) -> AppointmentOut:
    appointment = db.get(Appointment, appointment_id)
    if appointment is None:
        raise ApiError(404, "NOT_FOUND", "That appointment could not be found.")

    if actor.role == "patient" and appointment.patient_id != actor.patient_id:
        raise RuleViolation(
            "NOT_YOUR_APPOINTMENT", "That appointment does not belong to you."
        )
    if actor.role == "doctor" and appointment.doctor_id != actor.doctor_id:
        raise ApiError(404, "NOT_FOUND", "That appointment could not be found.")

    return appointment_out(db, appointment, actor, clinic_now())


@router.post("/appointments/{appointment_id}/cancel", response_model=AppointmentOut)
def cancel_appointment(
    appointment_id: str,
    actor: Actor = Depends(get_actor),
    db: Session = Depends(get_db),
) -> AppointmentOut:
    appointment = rules.cancel(db, actor, appointment_id)
    return appointment_out(db, appointment, actor, clinic_now())


@router.post("/appointments/{appointment_id}/complete", response_model=AppointmentOut)
def complete_appointment(
    appointment_id: str,
    payload: AppointmentCompleteIn,
    actor: Actor = Depends(get_actor),
    db: Session = Depends(get_db),
) -> AppointmentOut:
    appointment = rules.complete(db, actor, appointment_id, note=payload.doctor_note)
    return appointment_out(db, appointment, actor, clinic_now())
