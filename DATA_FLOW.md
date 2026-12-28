# NetraCare backend — how data flows

This guide follows one request from the React screen to SQLite and back. It is meant to
be read alongside `backend/app/`; the most important file is
[`rules.py`](backend/app/rules.py), because every clinic decision happens there.

If you only remember one thing: **routers move data, `rules.py` decides, SQLModel stores.**

---

## 1. The big picture

```mermaid
flowchart LR
    subgraph Browser["Browser :3000"]
        UI["React components<br/>(Next.js App Router)"]
        Client["lib/api.ts<br/>adds Bearer token"]
    end

    subgraph Next["Next.js server :3000"]
        Proxy["rewrite<br/>/api/:path*"]
    end

    subgraph API["FastAPI :8000"]
        Router["routers/*.py<br/>parse + authenticate"]
        Auth["auth.py<br/>get_actor / require_role"]
        Rules["rules.py<br/>all clinic rules"]
        Serializer["serializers.py<br/>DB row → JSON"]
    end

    DB[("SQLite<br/>backend/netracare.db")]

    UI --> Client
    Client -->|"fetch('/api/...')"| Proxy
    Proxy -->|"http://127.0.0.1:8000/api/..."| Router
    Router --> Auth
    Router --> Rules
    Router --> Serializer
    Auth --> DB
    Rules --> DB
    Serializer --> DB
    Router -->|"JSON + status"| Client
```

- The browser never calls port 8000 directly. It calls `/api/...` on port 3000.
- `frontend/next.config.ts` proxies `/api/:path*` to the FastAPI server, so the browser
  sees one origin and CORS is not involved.
- Every `def` endpoint runs in FastAPI's thread pool and receives its own SQLModel
  `Session` through `get_db`.
- `rules.py` is the only module allowed to say yes or no to a booking, cancellation or
  completion. Routers do not duplicate those checks.
---

## 2. Startup and seeding

`backend/app/main.py` uses a FastAPI lifespan:

```mermaid
flowchart TD
    A["uvicorn starts"] --> B["lifespan()"]
    B --> C["init_db()<br/>SQLModel.metadata.create_all"]
    C --> D["open Session(engine)"]
    D --> E{"doctor table empty?"}
    E -->|yes| E1["load doctors.csv<br/>+ specialities"]
    E -->|no| F
    E1 --> F{"weekly_schedule empty?"}
    F -->|yes| F1["load weekly_schedule.csv"]
    F -->|no| G
    F1 --> G{"holiday empty?"}
    G -->|yes| G1["load holidays.csv"]
    G -->|no| H
    G1 --> H{"patient empty?"}
    H -->|yes| H1["load patients.csv"]
    H -->|no| I
    H1 --> I["commit"]
    I --> J["print loaded tables"]
    J --> K["ready for requests"]
```

Key points:

- Seeding is **idempotent**: each reference table is filled only if it is empty.
- `appointment` is **never** seeded. It only receives rows created through the API.
- `python -m app.seed --reset` drops and recreates every table, then reloads the data pack.
  `--clear-appointments` deletes appointments and keeps reference data.
- The database file defaults to `backend/netracare.db`; override it with `DATABASE_URL`.

SQLite is configured in `db.py`:

| PRAGMA | Why |
|---|---|
| `journal_mode=WAL` | Allows a reader while a write is in progress |
| `foreign_keys=ON` | Enforces the doctor/patient foreign keys |
| `busy_timeout=5000` | Waits briefly instead of failing on a locked write |

---

## 3. The tables

```mermaid
erDiagram
    DOCTOR ||--o{ DOCTOR_SPECIALITY : "treats"
    DOCTOR ||--o{ WEEKLY_SCHEDULE : "works"
    DOCTOR ||--o{ APPOINTMENT : "sees"
    PATIENT ||--o{ APPOINTMENT : "books"
    PATIENT ||--o{ SESSION : "patient login"
    DOCTOR ||--o{ SESSION : "doctor login"

    DOCTOR {
        string doctor_id PK
        string name
    }
    DOCTOR_SPECIALITY {
        int id PK
        string doctor_id FK
        string speciality
    }
    WEEKLY_SCHEDULE {
        int id PK
        string doctor_id FK
        string day
        string session
        string status
    }
    HOLIDAY {
        date date PK
        string name
    }
    PATIENT {
        string patient_id PK
        string name
        string mobile UK
        int year_of_birth
    }
    APPOINTMENT {
        string appointment_id PK
        string patient_id FK
        string doctor_id FK
        string speciality
        string visit_type
        date date
        time start_time
        time end_time
        string status
        datetime created_at
        datetime cancelled_at
        datetime completed_at
        string booked_by_role
    }
    SESSION {
        string token PK
        string role
        string patient_id FK
        string doctor_id FK
        string staff_name
        datetime created_at
        datetime expires_at
    }
```

### Table rules that matter

| Table | Important constraint | Effect |
|---|---|---|
| `doctor_speciality` | unique `(doctor_id, speciality)` | no duplicate specialities |
| `weekly_schedule` | unique `(doctor_id, day, session)` | one status per doctor/day/AM-PM |
| `patient` | unique `mobile` | mobile identifies a patient |
| `appointment` | partial unique index `(doctor_id, date, start_time) WHERE status='booked'` | two active bookings cannot start at the same time |
| `session` | `token` is the primary key | one row per signed-in browser |

`Holiday` is keyed by the calendar date itself. `Session` is also where Staff live:
`role='staff'` and `staff_name` are set, while `patient_id` and `doctor_id` are null.

The partial unique index only protects identical start times. Overlapping appointments
with different starts (09:00–09:20 and 09:10–09:30) are prevented by the overlap check in
`rules.py`, under a process-wide lock.

All datetimes (`created_at`, `cancelled_at`, `completed_at`, session times) are **naive
clinic-local** values, stored with Pydantic's `NaiveDatetime`.

---

## 4. One request, step by step

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant UI as React page
    participant C as lib/api.ts
    participant N as Next proxy
    participant R as FastAPI router
    participant D as get_db
    participant A as get_actor
    participant S as rules.py
    participant DB as SQLite

    U->>UI: click "Confirm booking"
    UI->>C: api.book(payload)
    C->>C: read token from localStorage
    C->>N: POST /api/appointments<br/>Authorization: Bearer …
    N->>R: proxy to FastAPI port 8000
    R->>D: dependency
    D-->>R: Session
    R->>A: dependency
    A->>DB: SELECT session WHERE token = ?
    DB-->>A: role + patient_id / doctor_id / staff_name
    A-->>R: Actor
    R->>S: book(db, actor, payload)
    S->>DB: read doctor, patient, booked slots, visit history
    S->>S: validate every rule
    alt a rule refuses
        S-->>R: RuleViolation(reason_code, message)
        R-->>C: 409 {"reason_code": "...", "message": "..."}
        C-->>UI: Banner in plain English
    else accepted
        S->>DB: INSERT appointment
        S-->>R: Appointment row
        R->>DB: serializer lookups (doctor/patient names)
        R-->>C: 201 AppointmentOut JSON
        C-->>UI: success banner + refresh lists
    end
```

### The `Actor`

`get_actor` turns the bearer token into a small object attached to the request:

```python
Actor(
    token="...",
    role="patient" | "doctor" | "staff",
    patient_id="P01" | None,
    doctor_id="D1" | None,
    staff_name="Front Desk" | None,
)
```

Every protected endpoint depends on it. If the token is missing, unknown or expired, the
request stops at `401` before any clinic logic runs. If the role is wrong for an action,
it stops at `403` (for example, Staff trying to complete a visit).

### Error shape

`errors.py` defines two exception types:

| Exception | HTTP | Used for |
|---|---|---|
| `ApiError(status, code, message)` | given status | login, role, not-found, bad input |
| `RuleViolation(code, message)` | always `409` | a clinic rule refused the action |

`main.py` converts them to:

```json
{ "reason_code": "DOUBLE_BOOKED", "message": "That slot is already taken. Please choose another time." }
```

Pydantic validation failures become `422 INVALID_REQUEST` with a field-specific message,
so the frontend still gets the same JSON shape.

---

## 5. Login data flow

### Patient login

```mermaid
sequenceDiagram
    autonumber
    participant UI as Login page
    participant R as POST /api/login/patient
    participant DB as SQLite
    participant S as session table

    UI->>R: {mobile, name}
    R->>R: strip non-digits, require 10 digits
    R->>R: collapse spaces in name
    R->>DB: SELECT patient WHERE mobile = ?
    alt mobile not found
        R->>DB: INSERT patient (P01, P02, …)
    else mobile found
        R->>R: compare normalized names
        alt names differ
            R-->>UI: 401 LOGIN_NAME_MISMATCH
        end
    end
    R->>S: INSERT token, role=patient, patient_id, 12h expiry
    R-->>UI: {token, role, user}
    UI->>UI: store token + auth in localStorage
```

A previously unseen mobile is a registration. A known mobile with a different name is
refused, so one patient cannot sign in as another.

### Doctor and Staff login

- **Doctor:** `doctor_id` must exist in `doctor`; a doctor session row is created.
- **Staff:** any non-empty name; a staff session row is created.
- Passwords do not exist. Tokens are random `secrets.token_urlsafe(32)` values, valid for
  12 hours (`SESSION_TTL_HOURS`).

### Authenticated requests

`get_actor`:

1. Reads `Authorization: Bearer <token>`.
2. Loads `session` by token.
3. Deletes the row and returns `401` if it has expired.
4. Copies role and IDs into `Actor`.

`POST /api/logout` deletes the row. A `--reset` drops the table, so all sessions end.

---

## 6. Read flows

### 6.1 `GET /api/doctors` — public directory

```
doctor rows
  → doctor_out() for each
      → SELECT specialities ordered by id
  → [{doctor_id, name, specialities[]}]
```

This is the only clinic-data endpoint that does not require a token. It powers the login
dropdown and the patient doctor cards.

### 6.2 `GET /api/slots?doctor_id=&date=&visit_type=` — free start times

```mermaid
flowchart TD
    A["list_slots(doctor_id, date, visit_type)"] --> B{"visit_type valid?"}
    B -->|no| B1["422 INVALID_VISIT_TYPE"]
    B -->|yes| C["load doctor"]
    C --> D{"date before today?"}
    D -->|yes| D1["notice IN_PAST + []"]
    D -->|no| E{"date > today + 30?"}
    E -->|yes| E1["notice BEYOND_30_DAYS + []"]
    E -->|no| F{"Sunday?"}
    F -->|yes| F1["notice CLINIC_CLOSED + []"]
    F -->|no| G{"holiday row?"}
    G -->|yes| G1["notice HOLIDAY + []"]
    G -->|no| H["load active appointments<br/>for this doctor/date"]
    H --> I["for AM and PM sessions"]
    I --> J{"schedule status = OPD?"}
    J -->|no| J1["remember OFF/SURGERY notice<br/>skip session"]
    J -->|yes| K["cursor = 09:00 or 14:00"]
    K --> L{"cursor + duration ≤ session end?"}
    L -->|no| I
    L -->|yes| M{"cursor ≥ now AND<br/>no overlap with booked?"}
    M -->|yes| M1["add HH:MM"]
    M -->|no| N
    M1 --> N["cursor += 10 minutes"]
    N --> L
    J1 --> I
    I --> O["return {slots, notices, duration_minutes}"]
```

Important details:

- The grid starts at `09:00` / `14:00` and moves in 10-minute steps.
- A **new** visit needs 20 minutes, so its last possible start is `12:40` and `17:40`.
  A **follow-up** needs 10 minutes, so `12:50` and `17:50` are possible.
- `cursor >= now` means a slot starting exactly now is shown. Booking uses the same
  comparison, so the result is consistent.
- Cancelled and completed appointments are ignored; only `status='booked'` blocks a slot.
- Notices are advisory. The booking endpoint repeats every check.

### 6.3 `GET /api/appointments?date=&status=` — scoped lists

```mermaid
flowchart LR
    A["SELECT appointments"] --> B{"role?"}
    B -->|patient| B1["WHERE patient_id = actor.patient_id"]
    B -->|doctor| B2["WHERE doctor_id = actor.doctor_id"]
    B -->|staff| B3["no owner filter"]
    B1 --> C["optional date filter"]
    B2 --> C
    B3 --> C
    C --> D["optional status filter"]
    D --> E["ORDER BY date, start_time"]
    E --> F["appointment_out() per row"]
```

This is the server-side enforcement of patient isolation. The list is already scoped before
any serializer runs, so another patient’s row is never returned. `GET
/api/appointments/{id}` additionally checks ownership for a single row.

Each `AppointmentOut` is enriched with two computed flags:

| Flag | True when |
|---|---|
| `can_cancel` | Staff + booked, or patient owner + booked + at least 2 hours before start |
| `can_complete` | Doctor owner + booked |

`patient_mobile` is included for Staff and the owning Patient, but hidden from Doctors.

### 6.4 `GET /api/me/follow-up-options` — patient only

```
all completed appointments for this patient
  ORDER BY date DESC, start_time DESC
  keep the first row for each speciality
  → {speciality, doctor_id, doctor_name, last_date, last_start_time}
```

Follow-up eligibility is **derived**, not stored. There is no `follow_up_eligible` flag.
The latest completed visit in each speciality decides which doctor is allowed.

### 6.5 `GET /api/patients/lookup?mobile=` — Staff only

Normalizes the mobile, requires 10 digits, looks up `patient.mobile`, and returns the
patient or `404 PATIENT_NOT_FOUND`. The Staff screen uses this to switch from a walk-in to
an existing patient.

---

## 7. Write flows

All three write operations (`book`, `cancel`, `complete`) take the same process-wide
`BOOKING_LOCK`. That makes read-check-write sequences atomic inside one uvicorn process.
SQLite WAL and the partial unique index are the second line of defence.

```mermaid
flowchart LR
    A["POST /appointments"] --> L["BOOKING_LOCK"]
    B["POST /appointments/{id}/cancel"] --> L
    C["POST /appointments/{id}/complete"] --> L
    L --> DB[("SQLite")]
```

### 7.1 Booking — `POST /api/appointments`

```mermaid
sequenceDiagram
    autonumber
    participant UI as React page
    participant R as Router
    participant S as rules.book
    participant DB as SQLite

    UI->>R: doctor_id, speciality, visit_type, date, start_time<br/>(+ patient fields for Staff)
    R->>S: book(db, actor, payload)
    S->>S: acquire BOOKING_LOCK
    S->>DB: load doctor
    alt doctor missing
        S-->>R: 404 DOCTOR_NOT_FOUND
    end
    S->>DB: resolve patient
    Note over S: patient actor → their own patient row<br/>staff + patient_id → that patient<br/>staff + mobile/name → find or create walk-in
    S->>DB: load doctor's active bookings + patient history
    S->>S: run validation in order (next table)
    alt refused
        S-->>R: RuleViolation(code, message)
        S->>DB: rollback (walk-in creation is discarded too)
        R-->>UI: 409 JSON
    else accepted
        S->>DB: INSERT appointment<br/>status=booked, created_at=now, booked_by_role=actor.role
        S->>DB: commit + refresh
        S-->>R: Appointment
        R->>R: appointment_out()
        R-->>UI: 201 AppointmentOut
    end
```

#### Validation order (and why it matters)

The first failing check decides the refusal code and message. This is the actual order in
`_validate_booking`:

| # | Check | Refusal |
|---|---|---|
| 1 | `visit_type` is `new` or `follow_up` (Pydantic usually catches this first) | `422 INVALID_REQUEST` / `422 INVALID_VISIT_TYPE` |
| 2 | start text parses as `HH:MM` | `422 INVALID_TIME` |
| 3 | no seconds | `409 INVALID_START_TIME` |
| 4 | minute is a multiple of 10 | `409 INVALID_START_TIME` |
| 5 | not Sunday | `409 CLINIC_CLOSED` |
| 6 | not in `holidays.csv` | `409 HOLIDAY` |
| 7 | start inside 09:00–13:00 or 14:00–18:00 | `409 OUTSIDE_SESSION` |
| 8 | start is not in the past | `409 IN_PAST` |
| 9 | date is at most today + 30 days | `409 BEYOND_30_DAYS` |
| 10 | doctor’s session status is `OPD` | `409 DOCTOR_OFF` / `409 SURGERY_SESSION` |
| 11 | visit fits before session end | `409 ENDS_AFTER_SESSION` |
| 12 | speciality belongs to the doctor (case-insensitive) | `409 SPECIALITY_MISMATCH` |
| 13 | no overlap with the doctor’s active bookings | `409 DOUBLE_BOOKED` |
| 14 | patient has no active booking in this speciality, with any doctor | `409 ACTIVE_BOOKING_EXISTS` |
| 15 | for follow-up: a completed visit exists in this speciality | `409 NO_PREVIOUS_VISIT` |
| 16 | for follow-up: the latest completed visit was with this doctor | `409 FOLLOW_UP_DIFFERENT_DOCTOR` |

Because the speciality is canonicalised at step 12, stored values use the spelling from
`doctors.csv` (for example `Dry eye`), not arbitrary casing from the request.

#### Patient resolution for Staff

```mermaid
flowchart TD
    A["staff payload"] --> B{"patient_id given?"}
    B -->|yes| B1["load patient or 404"]
    B -->|no| C["normalize mobile, trim name"]
    C --> D{"mobile and name present?"}
    D -->|no| D1["422 PATIENT_REQUIRED"]
    D -->|yes| E{"10 digits?"}
    E -->|no| E1["422 INVALID_MOBILE"]
    E -->|yes| F{"patient with this mobile?"}
    F -->|no| G["create patient P…, flush"]
    F -->|yes| H{"normalized names match?"}
    H -->|no| H1["409 PATIENT_MISMATCH"]
    H -->|yes| I["use existing patient"]
```

A walk-in patient is created inside the booking transaction. If a later rule refuses the
booking, the rollback also removes the newly created patient.

### 7.2 Cancellation — `POST /api/appointments/{id}/cancel`

```mermaid
flowchart TD
    A["cancel(db, actor, id)"] --> B["load appointment or 404"]
    B --> C{"actor role?"}
    C -->|patient| D{"owner?"}
    D -->|no| D1["409 NOT_YOUR_APPOINTMENT"]
    D -->|yes| E{"status = booked?"}
    C -->|staff| E
    C -->|doctor| F["403 ROLE_NOT_ALLOWED"]
    E -->|no| E1["409 NOT_ACTIVE"]
    E -->|yes| G{"patient actor?"}
    G -->|no| J["status = cancelled<br/>cancelled_at = now"]
    G -->|yes| H{"start - now ≥ 2 hours?"}
    H -->|no| H1["409 INSIDE_2_HOURS<br/>Please contact Staff"]
    H -->|yes| J
    J --> K["commit + serialize"]
```

Cancellation never deletes the row. It flips `status` to `cancelled` and records
`cancelled_at`. Because slot generation and overlap checks only read `status='booked'`, the
slot is immediately free for anyone else.

### 7.3 Completion — `POST /api/appointments/{id}/complete`

```
actor.role must be doctor                → else 403 ROLE_NOT_ALLOWED
appointment.doctor_id == actor.doctor_id → else 409 NOT_YOUR_APPOINTMENT
appointment.status == 'booked'           → else 409 NOT_ACTIVE
status = 'completed', completed_at = now
commit → serialize
```

There is no time gate: a doctor may complete any of their booked visits at any time. The
completed row becomes the new follow-up anchor for that patient and speciality.

---

## 8. Appointment status and follow-up eligibility

```mermaid
stateDiagram-v2
    [*] --> booked: POST /appointments
    booked --> cancelled: cancel (patient ≤2h before start, or staff)
    booked --> completed: doctor completes
    cancelled --> [*]
    completed --> [*]
```

Only `booked` rows block slots and count as an active booking. `cancelled` and `completed`
rows remain as history.

Follow-up eligibility is a query over completed rows:

```mermaid
flowchart TD
    A["patient + speciality"] --> B["SELECT completed<br/>WHERE patient_id AND speciality<br/>ORDER BY date DESC, start_time DESC<br/>LIMIT 1"]
    B --> C{"row found?"}
    C -->|no| C1["follow-up refused<br/>NO_PREVIOUS_VISIT"]
    C -->|yes| D{"doctor_id = requested doctor?"}
    D -->|yes| D1["follow-up allowed"]
    D -->|no| D2["refused<br/>FOLLOW_UP_DIFFERENT_DOCTOR"]
```

Consequences:

- A follow-up is only possible after a **completed** visit; a booked or cancelled visit
  does not count.
- If Dr. Rao completes a Cataract visit, Asha can book a Cataract follow-up with Rao.
- If Dr. Iyer later completes a Cataract visit for Asha, the anchor moves to Iyer and Rao
  is no longer eligible.
- The rule is per speciality. A completed Cataract visit does not unlock a Glaucoma
  follow-up.

---

## 9. Time handling

All times are naive clinic-local times, never UTC.

```python
def clinic_now() -> datetime:
    if CLINIC_NOW: return datetime.fromisoformat(CLINIC_NOW)   # frozen demo clock
    if CLINIC_TZ:   return datetime.now(ZoneInfo(CLINIC_TZ)).replace(tzinfo=None)
    return datetime.now()
```

| Value | Source | Use |
|---|---|---|
| `09:00–13:00`, `14:00–18:00` | `config.SESSION_WINDOWS` | valid session ranges |
| 10 minutes | `SLOT_MINUTES` | start-time grid |
| 20 / 10 minutes | `DURATIONS` | new / follow-up length |
| 30 days | `BOOKING_WINDOW_DAYS` | furthest bookable date |
| 2 hours | `CANCEL_CUTOFF_HOURS` | patient cancellation cutoff |
| `CLINIC_NOW` | environment | freeze the clock for demos |

`CLINIC_NOW` must be a **naive** ISO timestamp such as `2026-12-02T10:08:00`. An offset
would make an aware datetime that cannot be compared with the naive stored values.

An appointment is stored as `date` + `start_time` + `end_time`; the backend rebuilds a
datetime with `datetime.combine()` when it needs to compare against `now`.

---

## 10. Worked example — Asha’s Cataract visit

Clock: `CLINIC_NOW=2026-12-02T10:08:00` (Wednesday).

| Step | Request | What happens in the data |
|---|---|---|
| 1 | Patient login: `9000000001`, `Asha Verma` | Finds `P01`; inserts a `session` row; returns token |
| 2 | `GET /slots?doctor_id=D1&date=2026-12-03&visit_type=new` | Thursday PM is OPD for Rao; AM is skipped with `SURGERY_SESSION`; returns PM slots |
| 3 | `POST /appointments` `{D1, Cataract, new, 2026-12-03, 14:00}` | All checks pass; inserts `A001`, `14:00–14:20`, `status=booked`, `booked_by_role=patient` |
| 4 | `GET /slots` again | `14:00` is absent because `A001` overlaps it |
| 5 | Rohan tries the same doctor/time | `409 DOUBLE_BOOKED` |
| 6 | Asha tries another Cataract | `409 ACTIVE_BOOKING_EXISTS` |
| 7 | Dr. Rao completes `A001` | `status=completed`, `completed_at` set |
| 8 | `GET /me/follow-up-options` | One option: Cataract / Dr. Anand Rao / 2026-12-03 |
| 9 | Asha tries a Cataract follow-up with Dr. Iyer | `409 FOLLOW_UP_DIFFERENT_DOCTOR` |
| 10 | Asha books a follow-up with Dr. Rao at 15:00 | Inserts `A002`, `15:00–15:10`, `status=booked` |
| 11 | Asha cancels `A002` (more than 2h away) | `status=cancelled`, `cancelled_at` set; 15:00 is free again |
| 12 | Asha books today at 11:00 and tries to cancel | `409 INSIDE_2_HOURS` — “Please contact Staff” |
| 13 | Staff cancels that appointment | `status=cancelled`; staff is exempt from the 2-hour cutoff |

The same data, seen as rows:

```text
patient:      P01 | Asha Verma | 9000000001
appointment:  A001 | P01 | D1 | Cataract | new       | 2026-12-03 | 14:00–14:20 | completed
appointment:  A002 | P01 | D1 | Cataract | follow_up | 2026-12-05 | 15:00–15:10 | cancelled
```

---

## 11. Endpoint → code → data

| Endpoint | Router | Decision code | Tables touched |
|---|---|---|---|
| `POST /api/login/patient` | `routers/auth.py` | name/mobile normalization | `patient`, `session` |
| `POST /api/login/doctor` | `routers/auth.py` | doctor exists | `doctor`, `session` |
| `POST /api/login/staff` | `routers/auth.py` | name required | `session` |
| `GET /api/me` | `routers/auth.py` | `user_out` | `patient` / `doctor` / — |
| `POST /api/logout` | `routers/auth.py` | — | `session` |
| `GET /api/doctors` | `routers/doctors.py` | — | `doctor`, `doctor_speciality` |
| `GET /api/me/follow-up-options` | `routers/doctors.py` | latest completed per speciality | `appointment`, `doctor` |
| `GET /api/patients/lookup` | `routers/doctors.py` | staff only | `patient` |
| `GET /api/slots` | `routers/slots.py` | `rules.list_slots` | `doctor`, `weekly_schedule`, `holiday`, `appointment` |
| `GET /api/appointments` | `routers/appointments.py` | role scoping | `appointment`, `doctor`, `patient` |
| `GET /api/appointments/{id}` | `routers/appointments.py` | ownership | `appointment`, `doctor`, `patient` |
| `POST /api/appointments` | `routers/appointments.py` | `rules.book` | `doctor`, `patient`, `appointment` |
| `POST /api/appointments/{id}/cancel` | `routers/appointments.py` | `rules.cancel` | `appointment` |
| `POST /api/appointments/{id}/complete` | `routers/appointments.py` | `rules.complete` | `appointment` |

### Visibility matrix

| Data | Patient | Doctor | Staff |
|---|---|---|---|
| Own appointments | yes | yes (their own) | all |
| Other patients’ appointments | no | no | yes |
| Patient mobile | own only | hidden | yes |
| Doctor list / specialities | yes | yes | yes |
| Free slots | yes | yes | yes |
| Patient lookup | no | no | yes |
| Mark completed | no | own visits | no |

---

## 12. IDs, locks and consistency

### IDs

`ids.py` scans existing values and takes the highest number + 1:

- Patients: `P01`, `P02`, …
- Appointments: `A001`, `A002`, …

There is no database sequence. A staff walk-in patient is created while `BOOKING_LOCK` is
held, so walk-in creation and booking stay atomic. Patient self-registration at login is
not under that lock; the unique `patient.mobile` index is the backstop there.

### The lock

`BOOKING_LOCK = threading.Lock()` wraps the whole read-check-write section of `book`,
`cancel` and `complete`. This is what prevents two requests from both seeing a slot as free
and both inserting it.

The partial unique index is a backstop for the exact same start time. If SQLite raises
`IntegrityError`, `book()` rolls back and returns `DOUBLE_BOOKED`.

### Limits to be aware of

- The lock is **per process**. Running uvicorn with multiple workers would weaken the
  overlap check; the unique index would still catch identical start times.
- Tokens are stored in plain text in SQLite. This is acceptable for the synthetic demo,
  not for real patient data.
- There is no audit table; `created_at`, `cancelled_at`, `completed_at` and
  `booked_by_role` are the only history.
- Times are naive and do not handle daylight-saving transitions.

---

## 13. Which file do I change?

| Goal | File |
|---|---|
| Add or change a clinic rule | `backend/app/rules.py` |
| Add a new endpoint | `backend/app/routers/` |
| Change request/response JSON | `backend/app/schemas.py` |
| Add a database column/table | `backend/app/models.py` (then reset/seed) |
| Change how a row becomes JSON | `backend/app/serializers.py` |
| Change roles or token lifetime | `backend/app/auth.py`, `config.py` |
| Change clinic hours/window/cutoff | `backend/app/config.py` |
| Change seed data loading | `backend/app/seed.py` |
| Change error status/shape | `backend/app/errors.py`, `main.py` |
| Change a browser API call | `frontend/lib/api.ts` |
| Change a screen’s flow | `frontend/app/*/page.tsx` |

---

## 14. Quick trace recipe

When something behaves unexpectedly:

1. Find the browser call in `frontend/lib/api.ts`.
2. Follow the path to the matching router in `backend/app/routers/`.
3. Read the `rules.py` function it calls; check the validation order.
4. Look at the response `reason_code` — it maps directly to the table in section 7.1.
5. Inspect the data with:

   ```powershell
   cd backend
   .\.venv\Scripts\python.exe -c "import sqlite3; c=sqlite3.connect('netracare.db'); [print(r) for r in c.execute('select appointment_id, patient_id, doctor_id, date, start_time, end_time, status from appointment order by appointment_id')]"
   ```

6. If needed, reproduce the request in <http://127.0.0.1:8000/docs> with a bearer token.
