"""The only place NetraCare clinic rules are evaluated.

Every appointment mutation goes through book(), cancel() or complete().
Routers only parse input and authenticate the actor.
"""

from __future__ import annotations

import re
import threading
from dataclasses import dataclass
from datetime import date as date_type
from datetime import datetime, time as time_type
from datetime import timedelta

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from .auth import Actor
from .config import (
    BOOKING_WINDOW_DAYS,
    CANCEL_CUTOFF_HOURS,
    DAY_NAMES,
    DURATIONS,
    SESSION_LABEL,
    SESSION_WINDOWS,
    SLOT_MINUTES,
    WEEKDAYS,
    clinic_now,
)
from .errors import ApiError, RuleViolation
from .ids import next_appointment_id, next_patient_id, normalize_mobile, normalize_name
from .models import Appointment, Doctor, DoctorSpeciality, Holiday, Patient, WeeklySchedule
from .schemas import AppointmentCreate

BOOKING_LOCK = threading.Lock()


@dataclass
class BookingPlan:
    speciality: str
    start: time_type
    end: time_type
    duration_minutes: int


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def date_label(value: date_type) -> str:
    return f"{value.day} {value.strftime('%b %Y')}"


def _overlaps(
    start_a: time_type, end_a: time_type, start_b: time_type, end_b: time_type
) -> bool:
    return start_a < end_b and end_a > start_b


def _parse_start(raw: str) -> time_type:
    match = re.fullmatch(r"\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*", raw or "")
    if not match:
        raise ApiError(422, "INVALID_TIME", "Start time must look like HH:MM.")
    hour = int(match.group(1))
    minute = int(match.group(2))
    second = int(match.group(3) or 0)
    if hour > 23 or minute > 59 or second > 59:
        raise ApiError(422, "INVALID_TIME", "Start time must look like HH:MM.")
    if second != 0:
        raise RuleViolation(
            "INVALID_START_TIME",
            "Start times must be on 10-minute marks (09:00, 09:10, ...).",
        )
    return time_type(hour, minute, second)


def _session_for(value: time_type) -> str | None:
    for session, (start, end) in SESSION_WINDOWS.items():
        if start <= value < end:
            return session
    return None


def _require_doctor(db: Session, doctor_id: str) -> Doctor:
    doctor = db.get(Doctor, doctor_id)
    if doctor is None:
        raise ApiError(404, "DOCTOR_NOT_FOUND", "That doctor could not be found.")
    return doctor


def _require_appointment(db: Session, appointment_id: str) -> Appointment:
    appointment = db.get(Appointment, appointment_id)
    if appointment is None:
        raise ApiError(404, "NOT_FOUND", "That appointment could not be found.")
    return appointment


def _schedule_status(db: Session, doctor_id: str, day: str, session: str) -> str:
    row = db.exec(
        select(WeeklySchedule).where(
            WeeklySchedule.doctor_id == doctor_id,
            WeeklySchedule.day == day,
            WeeklySchedule.session == session,
        )
    ).first()
    return row.status if row else "OFF"


def _canonical_speciality(db: Session, doctor: Doctor, requested: str) -> str:
    wanted = (requested or "").strip()
    if not wanted:
        raise ApiError(422, "SPECIALITY_REQUIRED", "Please choose a speciality.")
    rows = db.exec(
        select(DoctorSpeciality).where(DoctorSpeciality.doctor_id == doctor.doctor_id)
    ).all()
    for row in rows:
        if row.speciality.casefold() == wanted.casefold():
            return row.speciality
    raise RuleViolation(
        "SPECIALITY_MISMATCH", f"{doctor.name} does not treat {wanted}."
    )


def _booked_for_doctor(
    db: Session, doctor_id: str, booking_date: date_type
) -> list[Appointment]:
    return list(
        db.exec(
            select(Appointment).where(
                Appointment.doctor_id == doctor_id,
                Appointment.date == booking_date,
                Appointment.status == "booked",
            )
        ).all()
    )


def _active_booking(
    db: Session, patient_id: str, speciality: str
) -> Appointment | None:
    return db.exec(
        select(Appointment)
        .where(
            Appointment.patient_id == patient_id,
            Appointment.status == "booked",
            func.lower(Appointment.speciality) == speciality.casefold(),
        )
        .limit(1)
    ).first()


def _latest_completed_visit(
    db: Session, patient_id: str, speciality: str
) -> Appointment | None:
    return db.exec(
        select(Appointment)
        .where(
            Appointment.patient_id == patient_id,
            Appointment.status == "completed",
            func.lower(Appointment.speciality) == speciality.casefold(),
        )
        .order_by(Appointment.date.desc(), Appointment.start_time.desc())
        .limit(1)
    ).first()


# ---------------------------------------------------------------------------
# Booking validation
# ---------------------------------------------------------------------------


def _validate_booking(
    db: Session,
    *,
    doctor: Doctor,
    patient_id: str,
    speciality: str,
    visit_type: str,
    booking_date: date_type,
    start_raw: str,
    now: datetime,
) -> BookingPlan:
    if visit_type not in DURATIONS:
        raise ApiError(422, "INVALID_VISIT_TYPE", "Visit type must be new or follow_up.")
    duration = DURATIONS[visit_type]

    start = _parse_start(start_raw)
    if start.minute % SLOT_MINUTES != 0:
        raise RuleViolation(
            "INVALID_START_TIME",
            "Start times must be on 10-minute marks (09:00, 09:10, ...).",
        )

    if booking_date.weekday() == 6:
        raise RuleViolation("CLINIC_CLOSED", "The clinic is closed on Sundays.")

    holiday = db.get(Holiday, booking_date)
    if holiday is not None:
        raise RuleViolation(
            "HOLIDAY",
            f"The clinic is closed on {date_label(booking_date)} ({holiday.name}).",
        )

    session = _session_for(start)
    if session is None:
        raise RuleViolation(
            "OUTSIDE_SESSION",
            "The clinic runs 9 AM-1 PM and 2-6 PM; that time is outside clinic hours.",
        )

    start_dt = datetime.combine(booking_date, start)
    if start_dt < now:
        raise RuleViolation("IN_PAST", "That time has already passed.")

    if booking_date > now.date() + timedelta(days=BOOKING_WINDOW_DAYS):
        raise RuleViolation(
            "BEYOND_30_DAYS",
            f"Appointments can be booked at most {BOOKING_WINDOW_DAYS} days ahead.",
        )

    day_code = WEEKDAYS[booking_date.weekday()]
    day_name = DAY_NAMES[day_code]
    status = _schedule_status(db, doctor.doctor_id, day_code, session)
    if status == "OFF":
        raise RuleViolation(
            "DOCTOR_OFF",
            f"{doctor.name} is not at the clinic on {day_name}s.",
        )
    if status == "SURGERY":
        raise RuleViolation(
            "SURGERY_SESSION",
            f"{doctor.name} is in surgery on {day_name} {SESSION_LABEL[session]}.",
        )

    session_end = SESSION_WINDOWS[session][1]
    end_dt = start_dt + timedelta(minutes=duration)
    if end_dt.time() > session_end:
        end_label = "1 PM" if session == "AM" else "6 PM"
        raise RuleViolation(
            "ENDS_AFTER_SESSION",
            f"That appointment would run past {end_label}.",
        )

    canonical = _canonical_speciality(db, doctor, speciality)

    for existing in _booked_for_doctor(db, doctor.doctor_id, booking_date):
        if _overlaps(start, end_dt.time(), existing.start_time, existing.end_time):
            raise RuleViolation(
                "DOUBLE_BOOKED",
                "That slot is already taken. Please choose another time.",
            )

    active = _active_booking(db, patient_id, canonical)
    if active is not None:
        raise RuleViolation(
            "ACTIVE_BOOKING_EXISTS",
            f"This patient already has a {canonical} appointment booked. "
            "Cancel it before booking another.",
        )

    if visit_type == "follow_up":
        last_visit = _latest_completed_visit(db, patient_id, canonical)
        if last_visit is None:
            raise RuleViolation(
                "NO_PREVIOUS_VISIT",
                f"Follow-ups are only for patients who have completed a {canonical} visit.",
            )
        if last_visit.doctor_id != doctor.doctor_id:
            last_doctor = db.get(Doctor, last_visit.doctor_id)
            last_name = last_doctor.name if last_doctor else last_visit.doctor_id
            raise RuleViolation(
                "FOLLOW_UP_DIFFERENT_DOCTOR",
                f"Follow-ups for {canonical} must be with {last_name}, "
                "who completed your last visit.",
            )

    return BookingPlan(
        speciality=canonical,
        start=start,
        end=end_dt.time(),
        duration_minutes=duration,
    )


def resolve_patient(db: Session, actor: Actor, payload: AppointmentCreate) -> Patient:
    if actor.role == "patient":
        patient = db.get(Patient, actor.patient_id) if actor.patient_id else None
        if patient is None:
            raise ApiError(401, "UNAUTHORIZED", "Please sign in again.")
        return patient

    if actor.role != "staff":
        raise ApiError(
            403,
            "ROLE_NOT_ALLOWED",
            "Only patients and staff can book appointments in this iteration.",
        )

    if payload.patient_id:
        patient = db.get(Patient, payload.patient_id)
        if patient is None:
            raise ApiError(404, "PATIENT_NOT_FOUND", "That patient could not be found.")
        return patient

    mobile = normalize_mobile(payload.patient_mobile or "")
    name = " ".join((payload.patient_name or "").split())
    if not mobile or not name:
        raise ApiError(
            422,
            "PATIENT_REQUIRED",
            "Choose an existing patient, or enter a name and mobile for a walk-in.",
        )
    if len(mobile) != 10:
        raise ApiError(422, "INVALID_MOBILE", "Enter a 10-digit mobile number.")

    existing = db.exec(select(Patient).where(Patient.mobile == mobile)).first()
    if existing is not None:
        if normalize_name(existing.name) != normalize_name(name):
            raise RuleViolation(
                "PATIENT_MISMATCH",
                f"That mobile number belongs to {existing.name}. "
                "Select that patient instead of creating a new one.",
            )
        return existing

    patient = Patient(
        patient_id=next_patient_id(db),
        name=name,
        mobile=mobile,
    )
    db.add(patient)
    db.flush()
    return patient


# ---------------------------------------------------------------------------
# Public operations
# ---------------------------------------------------------------------------


def book(
    db: Session,
    actor: Actor,
    payload: AppointmentCreate,
    now: datetime | None = None,
    *,
    urgent: bool = False,
) -> Appointment:
    now = now or clinic_now()
    with BOOKING_LOCK:
        try:
            doctor = _require_doctor(db, payload.doctor_id)
            patient = resolve_patient(db, actor, payload)
            plan = _validate_booking(
                db,
                doctor=doctor,
                patient_id=patient.patient_id,
                speciality=payload.speciality,
                visit_type=payload.visit_type,
                booking_date=payload.date,
                start_raw=payload.start_time,
                now=now,
            )
            appointment = Appointment(
                appointment_id=next_appointment_id(db),
                patient_id=patient.patient_id,
                doctor_id=doctor.doctor_id,
                speciality=plan.speciality,
                visit_type=payload.visit_type,
                date=payload.date,
                start_time=plan.start,
                end_time=plan.end,
                status="booked",
                created_at=now,
                booked_by_role=actor.role,
                reason=payload.reason,
                urgent=urgent,
            )
            db.add(appointment)
            db.commit()
            db.refresh(appointment)
            return appointment
        except IntegrityError:
            db.rollback()
            raise RuleViolation(
                "DOUBLE_BOOKED",
                "That slot is already taken. Please choose another time.",
            )
        except Exception:
            db.rollback()
            raise


def cancel(
    db: Session,
    actor: Actor,
    appointment_id: str,
    now: datetime | None = None,
) -> Appointment:
    now = now or clinic_now()
    with BOOKING_LOCK:
        try:
            appointment = _require_appointment(db, appointment_id)

            if actor.role == "patient":
                if appointment.patient_id != actor.patient_id:
                    raise RuleViolation(
                        "NOT_YOUR_APPOINTMENT",
                        "That appointment does not belong to you.",
                    )
            elif actor.role != "staff":
                raise ApiError(
                    403,
                    "ROLE_NOT_ALLOWED",
                    "Only patients and staff can cancel appointments.",
                )

            if appointment.status != "booked":
                raise RuleViolation(
                    "NOT_ACTIVE",
                    f"This appointment is already {appointment.status}.",
                )

            if actor.role == "patient":
                start_dt = datetime.combine(appointment.date, appointment.start_time)
                if start_dt - now < timedelta(hours=CANCEL_CUTOFF_HOURS):
                    raise RuleViolation(
                        "INSIDE_2_HOURS",
                        "Please contact Staff - appointments can only be cancelled "
                        "by the patient up to 2 hours before the visit.",
                    )

            appointment.status = "cancelled"
            appointment.cancelled_at = now
            db.add(appointment)
            db.commit()
            db.refresh(appointment)
            return appointment
        except Exception:
            db.rollback()
            raise


def complete(
    db: Session,
    actor: Actor,
    appointment_id: str,
    now: datetime | None = None,
    *,
    note: str | None = None,
) -> Appointment:
    now = now or clinic_now()
    if actor.role != "doctor":
        raise ApiError(
            403, "ROLE_NOT_ALLOWED", "Only the doctor can mark a visit completed."
        )

    with BOOKING_LOCK:
        try:
            appointment = _require_appointment(db, appointment_id)
            if appointment.doctor_id != actor.doctor_id:
                raise RuleViolation(
                    "NOT_YOUR_APPOINTMENT",
                    "That appointment is not on your schedule.",
                )
            if appointment.status != "booked":
                raise RuleViolation(
                    "NOT_ACTIVE",
                    f"This appointment is already {appointment.status}.",
                )
            cleaned_note = (note or "").strip()
            if not cleaned_note:
                raise ApiError(
                    422,
                    "NOTE_REQUIRED",
                    "Please enter a doctor note before completing the visit.",
                )
            if len(cleaned_note) > 5000:
                raise ApiError(
                    422,
                    "NOTE_TOO_LONG",
                    "The doctor note must be 5000 characters or fewer.",
                )
            appointment.status = "completed"
            appointment.completed_at = now
            appointment.doctor_note = cleaned_note
            db.add(appointment)
            db.commit()
            db.refresh(appointment)
            return appointment
        except Exception:
            db.rollback()
            raise


# ---------------------------------------------------------------------------
# Free slots
# ---------------------------------------------------------------------------


def list_slots(
    db: Session,
    doctor_id: str,
    booking_date: date_type,
    visit_type: str,
    now: datetime | None = None,
) -> dict:
    now = now or clinic_now()
    if visit_type not in DURATIONS:
        raise ApiError(422, "INVALID_VISIT_TYPE", "Visit type must be new or follow_up.")
    doctor = _require_doctor(db, doctor_id)
    duration = DURATIONS[visit_type]
    notices: list[dict] = []

    def payload(slots: list[str]) -> dict:
        return {
            "doctor_id": doctor.doctor_id,
            "date": booking_date,
            "visit_type": visit_type,
            "duration_minutes": duration,
            "slots": slots,
            "notices": notices,
        }

    if booking_date < now.date():
        notices.append({"reason_code": "IN_PAST", "message": "That date has already passed."})
        return payload([])
    if booking_date > now.date() + timedelta(days=BOOKING_WINDOW_DAYS):
        notices.append(
            {
                "reason_code": "BEYOND_30_DAYS",
                "message": f"Appointments can be booked at most {BOOKING_WINDOW_DAYS} days ahead.",
            }
        )
        return payload([])
    if booking_date.weekday() == 6:
        notices.append(
            {"reason_code": "CLINIC_CLOSED", "message": "The clinic is closed on Sundays."}
        )
        return payload([])
    holiday = db.get(Holiday, booking_date)
    if holiday is not None:
        notices.append(
            {
                "reason_code": "HOLIDAY",
                "message": f"The clinic is closed on {date_label(booking_date)} ({holiday.name}).",
            }
        )
        return payload([])

    booked = _booked_for_doctor(db, doctor.doctor_id, booking_date)
    day_code = WEEKDAYS[booking_date.weekday()]
    day_name = DAY_NAMES[day_code]
    slots: list[str] = []
    non_opd: list[tuple[str, str]] = []

    for session, (session_start, session_end) in SESSION_WINDOWS.items():
        status = _schedule_status(db, doctor.doctor_id, day_code, session)
        if status != "OPD":
            non_opd.append((session, status))
            continue

        cursor = datetime.combine(booking_date, session_start)
        limit = datetime.combine(booking_date, session_end)
        while cursor + timedelta(minutes=duration) <= limit:
            slot_end = cursor + timedelta(minutes=duration)
            if cursor >= now and not any(
                _overlaps(cursor.time(), slot_end.time(), item.start_time, item.end_time)
                for item in booked
            ):
                slots.append(cursor.strftime("%H:%M"))
            cursor += timedelta(minutes=SLOT_MINUTES)

    if len(non_opd) == 2 and all(status == "OFF" for _, status in non_opd):
        notices.append(
            {
                "reason_code": "DOCTOR_OFF",
                "message": f"{doctor.name} is not at the clinic on {day_name}s.",
            }
        )
    else:
        for session, status in non_opd:
            if status == "SURGERY":
                notices.append(
                    {
                        "reason_code": "SURGERY_SESSION",
                        "session": session,
                        "message": f"{doctor.name} is in surgery on {day_name} {SESSION_LABEL[session]}.",
                    }
                )
            else:
                notices.append(
                    {
                        "reason_code": "DOCTOR_OFF",
                        "session": session,
                        "message": f"{doctor.name} is not at the clinic on {day_name} {SESSION_LABEL[session]}.",
                    }
                )

    return payload(slots)
