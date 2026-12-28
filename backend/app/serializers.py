from __future__ import annotations

from datetime import datetime, timedelta

from sqlmodel import Session, select

from .auth import Actor
from .config import CANCEL_CUTOFF_HOURS
from .models import Appointment, Doctor, DoctorSpeciality, Patient
from .schemas import AppointmentOut, DoctorOut, PatientOut, UserOut


def doctor_out(db: Session, doctor: Doctor) -> DoctorOut:
    specialities = db.exec(
        select(DoctorSpeciality.speciality)
        .where(DoctorSpeciality.doctor_id == doctor.doctor_id)
        .order_by(DoctorSpeciality.id)
    ).all()
    return DoctorOut(
        doctor_id=doctor.doctor_id,
        name=doctor.name,
        specialities=[str(item) for item in specialities],
    )


def patient_out(patient: Patient) -> PatientOut:
    return PatientOut(
        patient_id=patient.patient_id,
        name=patient.name,
        mobile=patient.mobile,
        year_of_birth=patient.year_of_birth,
    )


def user_out(db: Session, actor: Actor) -> UserOut:
    if actor.role == "patient" and actor.patient_id:
        patient = db.get(Patient, actor.patient_id)
        if patient:
            return UserOut(
                role="patient",
                name=patient.name,
                patient_id=patient.patient_id,
                mobile=patient.mobile,
                year_of_birth=patient.year_of_birth,
            )
    if actor.role == "doctor" and actor.doctor_id:
        doctor = db.get(Doctor, actor.doctor_id)
        if doctor:
            return UserOut(role="doctor", name=doctor.name, doctor_id=doctor.doctor_id)
    return UserOut(role="staff", name=actor.staff_name or "Staff", staff_name=actor.staff_name)


def appointment_out(
    db: Session,
    appointment: Appointment,
    actor: Actor,
    now: datetime | None = None,
    *,
    emergency_message: str | None = None,
) -> AppointmentOut:
    doctor = db.get(Doctor, appointment.doctor_id)
    patient = db.get(Patient, appointment.patient_id)

    if now is None:
        from .config import clinic_now

        now = clinic_now()

    can_cancel = False
    if appointment.status == "booked":
        if actor.role == "staff":
            can_cancel = True
        elif actor.role == "patient" and actor.patient_id == appointment.patient_id:
            start = datetime.combine(appointment.date, appointment.start_time)
            can_cancel = start - now >= timedelta(hours=CANCEL_CUTOFF_HOURS)

    can_complete = (
        actor.role == "doctor"
        and actor.doctor_id == appointment.doctor_id
        and appointment.status == "booked"
    )

    show_mobile = actor.role in {"staff", "patient"}

    return AppointmentOut(
        appointment_id=appointment.appointment_id,
        date=appointment.date,
        start_time=appointment.start_time.strftime("%H:%M"),
        end_time=appointment.end_time.strftime("%H:%M"),
        doctor_id=appointment.doctor_id,
        doctor_name=doctor.name if doctor else appointment.doctor_id,
        patient_id=appointment.patient_id,
        patient_name=patient.name if patient else appointment.patient_id,
        patient_mobile=patient.mobile if (patient and show_mobile) else None,
        speciality=appointment.speciality,
        visit_type=appointment.visit_type,  # type: ignore[arg-type]
        status=appointment.status,
        reason=appointment.reason,
        doctor_note=appointment.doctor_note,
        urgent=appointment.urgent,
        can_cancel=can_cancel,
        can_complete=can_complete,
        emergency_message=emergency_message,
    )
