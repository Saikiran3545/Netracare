from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlmodel import Session, select

from ..auth import Actor, create_session, get_actor, require_role
from ..db import get_db
from ..errors import ApiError
from ..ids import next_patient_id, normalize_mobile, normalize_name
from ..models import Doctor, Patient, UserSession
from ..schemas import (
    DoctorLoginIn,
    LoginOut,
    MessageOut,
    PatientLoginIn,
    StaffLoginIn,
    UserOut,
)
from ..serializers import user_out

router = APIRouter(tags=["auth"])


def _clean_name(raw: str) -> str:
    name = " ".join((raw or "").split())
    if not name:
        raise ApiError(422, "NAME_REQUIRED", "Please enter a name.")
    return name


def _clean_mobile(raw: str) -> str:
    mobile = normalize_mobile(raw)
    if len(mobile) != 10:
        raise ApiError(422, "INVALID_MOBILE", "Enter a 10-digit mobile number.")
    return mobile


@router.post("/login/patient", response_model=LoginOut)
def login_patient(payload: PatientLoginIn, db: Session = Depends(get_db)) -> LoginOut:
    mobile = _clean_mobile(payload.mobile)
    name = _clean_name(payload.name)

    patient = db.exec(select(Patient).where(Patient.mobile == mobile)).first()
    if patient is None:
        patient = Patient(
            patient_id=next_patient_id(db),
            name=name,
            mobile=mobile,
        )
        db.add(patient)
        db.commit()
        db.refresh(patient)
    elif normalize_name(patient.name) != normalize_name(name):
        raise ApiError(
            401,
            "LOGIN_NAME_MISMATCH",
            "That mobile number is registered to a different name.",
        )

    session = create_session(db, role="patient", patient_id=patient.patient_id)
    actor = Actor(token=session.token, role="patient", patient_id=patient.patient_id)
    return LoginOut(token=session.token, role="patient", user=user_out(db, actor))


@router.post("/login/doctor", response_model=LoginOut)
def login_doctor(payload: DoctorLoginIn, db: Session = Depends(get_db)) -> LoginOut:
    doctor = db.get(Doctor, payload.doctor_id)
    if doctor is None:
        raise ApiError(404, "DOCTOR_NOT_FOUND", "That doctor could not be found.")

    session = create_session(db, role="doctor", doctor_id=doctor.doctor_id)
    actor = Actor(token=session.token, role="doctor", doctor_id=doctor.doctor_id)
    return LoginOut(token=session.token, role="doctor", user=user_out(db, actor))


@router.post("/login/staff", response_model=LoginOut)
def login_staff(payload: StaffLoginIn, db: Session = Depends(get_db)) -> LoginOut:
    name = _clean_name(payload.name)
    session = create_session(db, role="staff", staff_name=name)
    actor = Actor(token=session.token, role="staff", staff_name=name)
    return LoginOut(token=session.token, role="staff", user=user_out(db, actor))


@router.get("/me", response_model=UserOut)
def me(actor: Actor = Depends(get_actor), db: Session = Depends(get_db)) -> UserOut:
    return user_out(db, actor)


@router.post("/logout", response_model=MessageOut)
def logout(actor: Actor = Depends(get_actor), db: Session = Depends(get_db)) -> MessageOut:
    session = db.get(UserSession, actor.token)
    if session is not None:
        db.delete(session)
        db.commit()
    return MessageOut(message="Signed out.")
