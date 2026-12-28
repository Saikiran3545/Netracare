from __future__ import annotations

import re

from sqlmodel import Session, select

from .models import Appointment, Patient


def normalize_mobile(raw: str) -> str:
    return re.sub(r"\D", "", raw or "")


def normalize_name(raw: str) -> str:
    return " ".join((raw or "").split()).casefold()


def _next_id(db: Session, column, prefix: str, width: int) -> str:  # type: ignore[no-untyped-def]
    values = db.exec(select(column)).all()
    numbers: list[int] = []
    for value in values:
        if isinstance(value, str) and value.startswith(prefix) and value[len(prefix) :].isdigit():
            numbers.append(int(value[len(prefix) :]))
    return f"{prefix}{max(numbers, default=0) + 1:0{width}d}"


def next_patient_id(db: Session) -> str:
    return _next_id(db, Patient.patient_id, "P", 2)


def next_appointment_id(db: Session) -> str:
    return _next_id(db, Appointment.appointment_id, "A", 3)
