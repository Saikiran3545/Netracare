from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlmodel import Session, select

from .config import ALLOWED_ORIGINS
from .db import engine
from .errors import ApiError
from .models import Doctor
from .routers import appointments, auth, doctors, patients, slots, urgent_cases
from .seed import init_db, seed_if_empty


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    with Session(engine) as db:
        seeded = seed_if_empty(db)
        if seeded:
            print(f"[NetraCare] Loaded data pack tables: {', '.join(sorted(seeded))}")
    yield


app = FastAPI(
    title="NetraCare API",
    description="Clinic booking API. Every clinic rule is enforced here.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(ApiError)
async def api_error_handler(_request: Request, exc: ApiError) -> JSONResponse:
    content = {"reason_code": exc.reason_code, "message": exc.message}
    content.update(exc.extra)
    return JSONResponse(status_code=exc.status_code, content=content)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
    first = exc.errors()[0] if exc.errors() else None
    field = ""
    if first:
        location = [str(part) for part in first.get("loc", ()) if part not in ("body", "query", "path")]
        field = location[-1] if location else ""
    message = (
        f"Please check the {field.replace('_', ' ')} and try again."
        if field
        else "That request is not valid. Please check the details and try again."
    )
    return JSONResponse(
        status_code=422,
        content={"reason_code": "INVALID_REQUEST", "message": message},
    )


@app.get("/api/health", tags=["meta"])
def health() -> dict:
    with Session(engine) as db:
        seeded = db.exec(select(Doctor.doctor_id)).first() is not None
    return {"status": "ok", "seeded": seeded}


@app.get("/", include_in_schema=False)
def root() -> dict:
    return {"service": "NetraCare API", "docs": "/docs", "health": "/api/health"}


app.include_router(auth.router, prefix="/api")
app.include_router(doctors.router, prefix="/api")
app.include_router(slots.router, prefix="/api")
app.include_router(appointments.router, prefix="/api")
app.include_router(patients.router, prefix="/api")
app.include_router(urgent_cases.router, prefix="/api")
