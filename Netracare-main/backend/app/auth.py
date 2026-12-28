from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import timedelta

from fastapi import Depends, Request
from sqlmodel import Session

from .config import SESSION_TTL_HOURS, clinic_now
from .db import get_db
from .errors import ApiError
from .models import UserSession


@dataclass
class Actor:
    token: str
    role: str
    patient_id: str | None = None
    doctor_id: str | None = None
    staff_name: str | None = None


def create_session(
    db: Session,
    *,
    role: str,
    patient_id: str | None = None,
    doctor_id: str | None = None,
    staff_name: str | None = None,
) -> UserSession:
    now = clinic_now()
    row = UserSession(
        token=secrets.token_urlsafe(32),
        role=role,
        patient_id=patient_id,
        doctor_id=doctor_id,
        staff_name=staff_name,
        created_at=now,
        expires_at=now + timedelta(hours=SESSION_TTL_HOURS),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def get_actor(request: Request, db: Session = Depends(get_db)) -> Actor:
    header = request.headers.get("Authorization", "")
    if not header.lower().startswith("bearer "):
        raise ApiError(401, "UNAUTHORIZED", "Please sign in first.")
    token = header[7:].strip()
    if not token:
        raise ApiError(401, "UNAUTHORIZED", "Please sign in first.")

    row = db.get(UserSession, token)
    if row is None:
        raise ApiError(401, "UNAUTHORIZED", "Your session is no longer valid. Please sign in again.")
    if row.expires_at < clinic_now():
        db.delete(row)
        db.commit()
        raise ApiError(401, "SESSION_EXPIRED", "Your session expired. Please sign in again.")

    return Actor(
        token=row.token,
        role=row.role,
        patient_id=row.patient_id,
        doctor_id=row.doctor_id,
        staff_name=row.staff_name,
    )


def require_role(*roles: str):  # type: ignore[no-untyped-def]
    allowed = set(roles)

    def dependency(actor: Actor = Depends(get_actor)) -> Actor:
        if actor.role not in allowed:
            raise ApiError(403, "ROLE_NOT_ALLOWED", "You do not have access to this action.")
        return actor

    return dependency
