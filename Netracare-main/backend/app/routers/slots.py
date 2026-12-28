from __future__ import annotations

from datetime import date as date_type
from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session

from ..auth import Actor, get_actor
from ..db import get_db
from ..rules import list_slots
from ..schemas import SlotsOut

router = APIRouter(tags=["slots"])


@router.get("/slots", response_model=SlotsOut)
def get_slots(
    doctor_id: str = Query(min_length=1, max_length=20),
    booking_date: date_type = Query(alias="date"),
    visit_type: Literal["new", "follow_up"] = Query(...),
    actor: Actor = Depends(get_actor),
    db: Session = Depends(get_db),
) -> SlotsOut:
    data = list_slots(db, doctor_id, booking_date, visit_type)
    return SlotsOut(**data)
