"""Central configuration for NetraCare.

All clinic times are naive "clinic local" times. Set CLINIC_TZ to pin a
timezone (for example Asia/Kolkata) or CLINIC_NOW to freeze the clock for a
manual demo. By default the server's local clock is used.
"""

from __future__ import annotations

import os
from datetime import datetime, time
from pathlib import Path
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BASE_DIR.parent
# The single local .env lives at the project root. Real environment variables win.
load_dotenv(PROJECT_ROOT / ".env", override=False)

DATA_DIR = Path(os.getenv("NETRACARE_DATA_DIR", str(BASE_DIR / "data")))
DB_PATH = BASE_DIR / "netracare.db"
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{DB_PATH.as_posix()}")

# Clinic shape
WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
DAY_NAMES = {
    "Mon": "Monday",
    "Tue": "Tuesday",
    "Wed": "Wednesday",
    "Thu": "Thursday",
    "Fri": "Friday",
    "Sat": "Saturday",
    "Sun": "Sunday",
}
SESSION_WINDOWS: dict[str, tuple[time, time]] = {
    "AM": (time(9, 0), time(13, 0)),
    "PM": (time(14, 0), time(18, 0)),
}
SESSION_LABEL = {"AM": "morning", "PM": "afternoon"}

SLOT_MINUTES = 10
DURATIONS = {"new": 20, "follow_up": 10}
VISIT_TYPE_LABELS = {"new": "New consultation", "follow_up": "Follow-up"}

BOOKING_WINDOW_DAYS = 30
CANCEL_CUTOFF_HOURS = 2
SESSION_TTL_HOURS = 12

ALLOWED_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]


def clinic_now() -> datetime:
    """Return the current clinic-local time as a naive datetime."""
    fixed = os.getenv("CLINIC_NOW", "").strip()
    if fixed:
        return datetime.fromisoformat(fixed)
    tz_name = os.getenv("CLINIC_TZ", "").strip()
    if tz_name:
        return datetime.now(ZoneInfo(tz_name)).replace(tzinfo=None)
    return datetime.now()
