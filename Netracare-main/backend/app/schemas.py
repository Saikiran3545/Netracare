from __future__ import annotations

from datetime import date as date_type
from typing import Literal

from pydantic import BaseModel, Field, field_validator

Role = Literal["patient", "doctor", "staff"]
VisitType = Literal["new", "follow_up"]


class PatientLoginIn(BaseModel):
    mobile: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=80)


class DoctorLoginIn(BaseModel):
    doctor_id: str = Field(min_length=1, max_length=20)


class StaffLoginIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class UserOut(BaseModel):
    role: Role
    name: str
    patient_id: str | None = None
    doctor_id: str | None = None
    staff_name: str | None = None
    mobile: str | None = None
    year_of_birth: int | None = None


class LoginOut(BaseModel):
    token: str
    role: Role
    user: UserOut


class DoctorOut(BaseModel):
    doctor_id: str
    name: str
    specialities: list[str]


class PatientOut(BaseModel):
    patient_id: str
    name: str
    mobile: str
    year_of_birth: int | None = None


class NoticeOut(BaseModel):
    reason_code: str
    message: str
    session: str | None = None


class SlotsOut(BaseModel):
    doctor_id: str
    date: date_type
    visit_type: VisitType
    duration_minutes: int
    slots: list[str]
    notices: list[NoticeOut]


class AppointmentCreate(BaseModel):
    doctor_id: str = Field(min_length=1, max_length=20)
    speciality: str = Field(min_length=1, max_length=60)
    visit_type: VisitType
    date: date_type
    start_time: str = Field(min_length=1, max_length=20)
    # Staff only: pick an existing patient or register a walk-in.
    patient_id: str | None = Field(default=None, max_length=20)
    patient_name: str | None = Field(default=None, max_length=80)
    patient_mobile: str | None = Field(default=None, max_length=30)

    @field_validator("patient_name", "patient_mobile", mode="before")
    @classmethod
    def _blank_to_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value


class AppointmentOut(BaseModel):
    appointment_id: str
    date: date_type
    start_time: str
    end_time: str
    doctor_id: str
    doctor_name: str
    patient_id: str
    patient_name: str
    patient_mobile: str | None = None
    speciality: str
    visit_type: VisitType
    status: str
    can_cancel: bool = False
    can_complete: bool = False


class FollowUpOptionOut(BaseModel):
    speciality: str
    doctor_id: str
    doctor_name: str
    last_date: date_type
    last_start_time: str


class MessageOut(BaseModel):
    message: str
