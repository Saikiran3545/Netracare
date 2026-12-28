from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from ..auth import Actor, get_actor, require_role
from ..db import get_db
from ..errors import ApiError
from ..ids import normalize_mobile
from ..models import Appointment, Doctor, Patient
from ..schemas import DoctorOut, FollowUpOptionOut, PatientOut
from ..serializers import doctor_out, patient_out

router = APIRouter(tags=["directory"])


@router.get("/doctors", response_model=list[DoctorOut])
def list_doctors(db: Session = Depends(get_db)) -> list[DoctorOut]:
    doctors = db.exec(select(Doctor).order_by(Doctor.doctor_id)).all()
    return [doctor_out(db, doctor) for doctor in doctors]


@router.get("/me/follow-up-options", response_model=list[FollowUpOptionOut])
def follow_up_options(
    actor: Actor = Depends(require_role("patient")),
    db: Session = Depends(get_db),
) -> list[FollowUpOptionOut]:
    completed = db.exec(
        select(Appointment)
        .where(
            Appointment.patient_id == actor.patient_id,
            Appointment.status == "completed",
        )
        .order_by(Appointment.date.desc(), Appointment.start_time.desc())
    ).all()

    options: list[FollowUpOptionOut] = []
    seen: set[str] = set()
    for appointment in completed:
        key = appointment.speciality.casefold()
        if key in seen:
            continue
        seen.add(key)
        doctor = db.get(Doctor, appointment.doctor_id)
        options.append(
            FollowUpOptionOut(
                speciality=appointment.speciality,
                doctor_id=appointment.doctor_id,
                doctor_name=doctor.name if doctor else appointment.doctor_id,
                last_date=appointment.date,
                last_start_time=appointment.start_time.strftime("%H:%M"),
            )
        )
    return options


@router.get("/patients/lookup", response_model=PatientOut)
def lookup_patient(
    mobile: str = Query(min_length=1, max_length=30),
    actor: Actor = Depends(require_role("staff")),
    db: Session = Depends(get_db),
) -> PatientOut:
    digits = normalize_mobile(mobile)
    if len(digits) != 10:
        raise ApiError(422, "INVALID_MOBILE", "Enter a 10-digit mobile number.")
    patient = db.exec(select(Patient).where(Patient.mobile == digits)).first()
    if patient is None:
        raise ApiError(404, "PATIENT_NOT_FOUND", "No patient is registered with that mobile number.")
    return patient_out(patient)
