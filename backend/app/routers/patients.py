from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from ..auth import Actor, require_role
from ..schemas import FactOfTheDayOut
from ..services.llm import get_fact_of_the_day

router = APIRouter(tags=["patient-ai"])


@router.get("/fact-of-the-day", response_model=FactOfTheDayOut)
def fact_of_the_day(
    previous_fact: str | None = Query(default=None, max_length=500),
    actor: Actor = Depends(require_role("patient")),
) -> FactOfTheDayOut:
    data = get_fact_of_the_day(previous_fact)
    return FactOfTheDayOut(**data)
