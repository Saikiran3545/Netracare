from __future__ import annotations

from datetime import date as date_type
from datetime import time as time_type

from pydantic import NaiveDatetime
from sqlalchemy import Column, Index, Text, UniqueConstraint, text
from sqlmodel import Field, SQLModel


class Doctor(SQLModel, table=True):
    __tablename__ = "doctor"

    doctor_id: str = Field(primary_key=True)
    name: str


class DoctorSpeciality(SQLModel, table=True):
    __tablename__ = "doctor_speciality"
    __table_args__ = (UniqueConstraint("doctor_id", "speciality", name="ux_doctor_speciality"),)

    id: int | None = Field(default=None, primary_key=True)
    doctor_id: str = Field(foreign_key="doctor.doctor_id", index=True)
    speciality: str


class WeeklySchedule(SQLModel, table=True):
    __tablename__ = "weekly_schedule"
    __table_args__ = (
        UniqueConstraint("doctor_id", "day", "session", name="ux_schedule_slot"),
    )

    id: int | None = Field(default=None, primary_key=True)
    doctor_id: str = Field(foreign_key="doctor.doctor_id", index=True)
    day: str  # Mon..Sat
    session: str  # AM | PM
    status: str  # OPD | SURGERY | OFF


class Holiday(SQLModel, table=True):
    __tablename__ = "holiday"

    date: date_type = Field(primary_key=True)
    name: str


class Patient(SQLModel, table=True):
    __tablename__ = "patient"

    patient_id: str = Field(primary_key=True)
    name: str
    mobile: str = Field(unique=True, index=True)
    year_of_birth: int | None = None
    general_health: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    allergies: str | None = Field(default=None, sa_column=Column(Text, nullable=True))


class Appointment(SQLModel, table=True):
    __tablename__ = "appointment"
    __table_args__ = (
        Index(
            "ux_appointment_booked_slot",
            "doctor_id",
            "date",
            "start_time",
            unique=True,
            sqlite_where=text("status = 'booked'"),
        ),
    )

    appointment_id: str = Field(primary_key=True)
    patient_id: str = Field(foreign_key="patient.patient_id", index=True)
    doctor_id: str = Field(foreign_key="doctor.doctor_id", index=True)
    speciality: str
    visit_type: str  # new | follow_up
    date: date_type = Field(index=True)
    start_time: time_type
    end_time: time_type
    status: str = Field(default="booked", index=True)  # booked | cancelled | completed
    created_at: NaiveDatetime
    cancelled_at: NaiveDatetime | None = None
    completed_at: NaiveDatetime | None = None
    booked_by_role: str
    # Iteration 2: booking reason, post-visit note and safety flag.
    reason: str = Field(default="", max_length=300)
    doctor_note: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    urgent: bool = Field(default=False)


class UrgentCase(SQLModel, table=True):
    """A red-flag reason saved even when the booking itself is refused."""

    __tablename__ = "urgent_case"

    id: int | None = Field(default=None, primary_key=True)
    patient_id: str = Field(foreign_key="patient.patient_id", index=True)
    reason: str = Field(max_length=300)
    category: str
    explanation: str
    created_at: NaiveDatetime
    seen_at: NaiveDatetime | None = None
    seen_by: str | None = None


class UserSession(SQLModel, table=True):
    __tablename__ = "session"

    token: str = Field(primary_key=True)
    role: str  # patient | doctor | staff
    patient_id: str | None = Field(default=None, foreign_key="patient.patient_id")
    doctor_id: str | None = Field(default=None, foreign_key="doctor.doctor_id")
    staff_name: str | None = None
    created_at: NaiveDatetime
    expires_at: NaiveDatetime
