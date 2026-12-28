"""Load the NetraCare data pack into SQLite.

The loader is idempotent: it only fills tables that are empty. Appointments are
never loaded, because bookings are made through the API (R1).
"""

from __future__ import annotations

import argparse
import csv
from datetime import date as date_type
from pathlib import Path

from sqlmodel import Session, SQLModel, select

from .config import DATA_DIR
from .db import engine
from .ids import normalize_mobile
from .models import (
    Appointment,
    Doctor,
    DoctorSpeciality,
    Holiday,
    Patient,
    WeeklySchedule,
)


def _rows(filename: str) -> list[dict[str, str]]:
    path = DATA_DIR / filename
    if not path.exists():
        raise FileNotFoundError(f"Missing data pack file: {path}")
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return [
            {key: (value or "").strip() for key, value in row.items()}
            for row in csv.DictReader(handle)
        ]


def load_doctors(db: Session) -> None:
    for row in _rows("doctors.csv"):
        doctor = Doctor(doctor_id=row["doctor_id"], name=row["name"])
        db.add(doctor)
        for speciality in row["specialities"].split(";"):
            speciality = speciality.strip()
            if speciality:
                db.add(
                    DoctorSpeciality(
                        doctor_id=doctor.doctor_id,
                        speciality=speciality,
                    )
                )


def load_schedules(db: Session) -> None:
    for row in _rows("weekly_schedule.csv"):
        db.add(
            WeeklySchedule(
                doctor_id=row["doctor_id"],
                day=row["day"],
                session=row["session"],
                status=row["status"].upper(),
            )
        )


def load_holidays(db: Session) -> None:
    for row in _rows("holidays.csv"):
        db.add(
            Holiday(
                date=date_type.fromisoformat(row["date"]),
                name=row["name"],
            )
        )


def load_patients(db: Session) -> None:
    for row in _rows("patients.csv"):
        year = row.get("year_of_birth", "")
        db.add(
            Patient(
                patient_id=row["patient_id"],
                name=row["name"],
                mobile=normalize_mobile(row["mobile"]),
                year_of_birth=int(year) if year.isdigit() else None,
            )
        )


def seed_if_empty(db: Session) -> dict[str, int]:
    """Fill reference tables that are empty. Safe to call on every startup."""
    loaded: dict[str, int] = {}

    if not db.exec(select(Doctor.doctor_id)).first():
        load_doctors(db)
        loaded["doctors"] = 1
    if not db.exec(select(WeeklySchedule.id)).first():
        load_schedules(db)
        loaded["schedules"] = 1
    if not db.exec(select(Holiday.date)).first():
        load_holidays(db)
        loaded["holidays"] = 1
    if not db.exec(select(Patient.patient_id)).first():
        load_patients(db)
        loaded["patients"] = 1

    db.commit()
    return loaded


def init_db() -> None:
    SQLModel.metadata.create_all(engine)


def reset_db() -> None:
    SQLModel.metadata.drop_all(engine)
    SQLModel.metadata.create_all(engine)


def clear_appointments(db: Session) -> int:
    appointments = db.exec(select(Appointment)).all()
    for appointment in appointments:
        db.delete(appointment)
    db.commit()
    return len(appointments)


def main() -> None:
    parser = argparse.ArgumentParser(description="NetraCare data pack loader")
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Drop every table, recreate it, and reload the data pack",
    )
    parser.add_argument(
        "--clear-appointments",
        action="store_true",
        help="Delete all appointments (reference data is kept)",
    )
    args = parser.parse_args()

    if args.reset:
        reset_db()
    else:
        init_db()

    with Session(engine) as db:
        if args.clear_appointments:
            count = clear_appointments(db)
            print(f"Cleared {count} appointment(s).")
            return

        seeded = seed_if_empty(db)
        if seeded:
            print(f"Seeded: {', '.join(sorted(seeded))}.")
        else:
            print("Data pack already loaded; nothing to do.")


if __name__ == "__main__":
    main()
