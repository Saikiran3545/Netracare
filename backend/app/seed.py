"""Load the NetraCare data packs into SQLite.

Reference tables are filled when empty. Data pack 2 profiles and completed past
visits are imported incrementally and idempotently, so restarting never creates
duplicates. New bookings are still only created through the API.
"""

from __future__ import annotations

import argparse
import csv
from datetime import date as date_type
from datetime import datetime, time as time_type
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
    UrgentCase,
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


def load_patient_profiles(db: Session) -> int:
    """Apply general health and allergies from data pack 2 to existing patients."""
    path = DATA_DIR / "patient_profiles.csv"
    if not path.exists():
        print(f"[NetraCare] Data pack 2 file not found, skipping: {path}")
        return 0

    changed = 0
    for row in _rows("patient_profiles.csv"):
        patient = db.get(Patient, row["patient_id"])
        if patient is None:
            print(f"[NetraCare] Skipping profile for unknown patient {row['patient_id']}.")
            continue
        general_health = row.get("general_health") or None
        allergies = row.get("allergies") or None
        if patient.general_health != general_health or patient.allergies != allergies:
            patient.general_health = general_health
            patient.allergies = allergies
            db.add(patient)
            changed += 1
    return changed


def load_past_visits(db: Session) -> int:
    """Import past_visits.csv rows as completed appointments, once per visit_id."""
    path = DATA_DIR / "past_visits.csv"
    if not path.exists():
        print(f"[NetraCare] Data pack 2 file not found, skipping: {path}")
        return 0

    imported = 0
    for row in _rows("past_visits.csv"):
        visit_id = row["visit_id"]
        if db.get(Appointment, visit_id) is not None:
            continue

        patient = db.get(Patient, row["patient_id"])
        doctor = db.get(Doctor, row["doctor_id"])
        if patient is None or doctor is None:
            print(
                f"[NetraCare] Skipping past visit {visit_id}: "
                f"unknown patient or doctor ({row['patient_id']}, {row['doctor_id']})."
            )
            continue

        visit_type = row["visit_type"].lower()
        if visit_type not in {"new", "follow_up"}:
            print(f"[NetraCare] Skipping past visit {visit_id}: invalid visit_type.")
            continue

        visit_date = date_type.fromisoformat(row["date"])
        start = time_type.fromisoformat(row["start_time"])
        end = time_type.fromisoformat(row["end_time"])
        started_at = datetime.combine(visit_date, start)
        completed_at = datetime.combine(visit_date, end)

        db.add(
            Appointment(
                appointment_id=visit_id,
                patient_id=patient.patient_id,
                doctor_id=doctor.doctor_id,
                speciality=row["speciality"],
                visit_type=visit_type,
                date=visit_date,
                start_time=start,
                end_time=end,
                status="completed",
                created_at=started_at,
                completed_at=completed_at,
                booked_by_role="data_pack",
                reason=row["reason"],
                doctor_note=row.get("doctor_note") or None,
                urgent=False,
            )
        )
        imported += 1
    return imported


def seed_if_empty(db: Session) -> dict[str, int]:
    """Fill reference tables and import data pack 2. Safe to call on every startup."""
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

    # Flush reference rows first so profile updates and visit foreign keys resolve.
    db.flush()
    profiles = load_patient_profiles(db)
    if profiles:
        loaded["profiles"] = profiles
    visits = load_past_visits(db)
    if visits:
        loaded["past_visits"] = visits

    db.commit()
    return loaded


def _migrate_sqlite_columns() -> None:
    """Add Iteration 2 columns to an existing SQLite database without losing rows."""
    if engine.dialect.name != "sqlite":
        return

    additions: dict[str, list[tuple[str, str]]] = {
        "patient": [
            ("general_health", "TEXT"),
            ("allergies", "TEXT"),
        ],
        "appointment": [
            ("reason", "VARCHAR(300) NOT NULL DEFAULT ''"),
            ("doctor_note", "TEXT"),
            ("urgent", "BOOLEAN NOT NULL DEFAULT 0"),
        ],
    }
    with engine.begin() as connection:
        for table, columns in additions.items():
            existing = {
                row[1]
                for row in connection.exec_driver_sql(f"PRAGMA table_info({table})").fetchall()
            }
            for column, definition in columns:
                if column not in existing:
                    connection.exec_driver_sql(
                        f"ALTER TABLE {table} ADD COLUMN {column} {definition}"
                    )


def init_db() -> None:
    SQLModel.metadata.create_all(engine)
    _migrate_sqlite_columns()


def reset_db() -> None:
    SQLModel.metadata.drop_all(engine)
    SQLModel.metadata.create_all(engine)


def clear_appointments(db: Session) -> int:
    for case in db.exec(select(UrgentCase)).all():
        db.delete(case)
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
