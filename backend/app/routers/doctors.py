from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from ..auth import Actor, get_actor, require_role
from ..config import clinic_now
from ..db import get_db
from ..errors import ApiError
from ..ids import normalize_mobile
from ..models import Appointment, Doctor, Patient
from ..schemas import (
    DoctorOut,
    DoctorSummaryOut,
    FollowUpOptionOut,
    PatientOut,
    SummaryVisitOut,
)
from ..serializers import doctor_out, patient_out
from ..services.llm import (
    LLMUnavailable,
    SUMMARY_FALLBACK,
    SUMMARY_LABEL,
    summarize_patient_history,
)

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


def _select_doctor_appointment(
    db: Session,
    *,
    doctor_id: str,
    patient_id: str,
    appointment_id: str | None,
) -> Appointment | None:
    """Choose the appointment the doctor opened for this patient.

    With an explicit appointment_id it must belong to this doctor and patient.
    Otherwise the doctor must have at least one appointment with the patient,
    and the nearest active (booked) visit is preferred for "today's reason".
    """
    if appointment_id:
        appointment = db.get(Appointment, appointment_id)
        if (
            appointment is None
            or appointment.doctor_id != doctor_id
            or appointment.patient_id != patient_id
        ):
            raise ApiError(
                403,
                "NOT_YOUR_PATIENT",
                "You can only view summaries for patients on your schedule.",
            )
        return appointment

    appointments = list(
        db.exec(
            select(Appointment).where(
                Appointment.doctor_id == doctor_id,
                Appointment.patient_id == patient_id,
            )
        ).all()
    )
    if not appointments:
        raise ApiError(
            403,
            "NOT_YOUR_PATIENT",
            "You can only view summaries for patients on your schedule.",
        )

    now = clinic_now()
    today = now.date()
    booked = [item for item in appointments if item.status == "booked"]
    if booked:
        booked.sort(
            key=lambda item: (
                abs((item.date - today).days),
                item.date < today,
                item.start_time,
            )
        )
        return booked[0]
    return max(appointments, key=lambda item: (item.date, item.start_time))


@router.get("/doctor/patients/{patient_id}/summary", response_model=DoctorSummaryOut)
def patient_summary(
    patient_id: str,
    appointment_id: str | None = Query(default=None, max_length=20),
    actor: Actor = Depends(require_role("doctor")),
    db: Session = Depends(get_db),
) -> DoctorSummaryOut:
    patient = db.get(Patient, patient_id)
    if patient is None:
        raise ApiError(404, "PATIENT_NOT_FOUND", "That patient could not be found.")

    selected = _select_doctor_appointment(
        db,
        doctor_id=actor.doctor_id or "",
        patient_id=patient_id,
        appointment_id=appointment_id,
    )

    completed = list(
        db.exec(
            select(Appointment)
            .where(
                Appointment.patient_id == patient_id,
                Appointment.status == "completed",
            )
            .order_by(Appointment.date.desc(), Appointment.start_time.desc())
        ).all()
    )

    doctor_names: dict[str, str] = {}
    visits: list[SummaryVisitOut] = []
    for visit in completed:
        if visit.doctor_id not in doctor_names:
            doctor = db.get(Doctor, visit.doctor_id)
            doctor_names[visit.doctor_id] = doctor.name if doctor else visit.doctor_id
        visits.append(
            SummaryVisitOut(
                appointment_id=visit.appointment_id,
                date=visit.date,
                doctor_id=visit.doctor_id,
                doctor_name=doctor_names[visit.doctor_id],
                speciality=visit.speciality,
                doctor_note=visit.doctor_note,
            )
        )

    age = (
        clinic_now().year - patient.year_of_birth
        if patient.year_of_birth is not None
        else None
    )

    llm_visits = [
        {
            "date": visit.date.isoformat(),
            "doctor_name": visit.doctor_name,
            "speciality": visit.speciality,
            "doctor_note": visit.doctor_note,
        }
        for visit in visits
    ]

    fallback = False
    try:
        summary = summarize_patient_history(
            age=age,
            general_health=patient.general_health,
            allergies=patient.allergies,
            appointment_reason=selected.reason if selected else None,
            visits=llm_visits,
        )
    except LLMUnavailable:
        summary = SUMMARY_FALLBACK
        fallback = True

    return DoctorSummaryOut(
        patient_id=patient.patient_id,
        patient_name=patient.name,
        appointment_id=selected.appointment_id if selected else None,
        appointment_reason=(selected.reason or None) if selected else None,
        summary_label=SUMMARY_LABEL,
        summary=summary,
        fallback=fallback,
        visits=visits,
    )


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
