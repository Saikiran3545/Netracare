# NetraCare backend — how data flows

This guide follows one request from the React screen to SQLite and back. It is meant to
be read alongside `backend/app/`; the most important file is
[`rules.py`](backend/app/rules.py), because every clinic decision happens there.

If you only remember one thing: **routers move data, `rules.py` decides clinic rules,
`appointment_service.py` orders the LLM safety check, and SQLModel stores.**

Iteration 2 adds an LLM layer in [`services/llm.py`](backend/app/services/llm.py) with three
LangChain chains. None of them touch FastAPI or the database directly: routers and the
booking service pass only the minimum data needed, and the service returns plain results
or raises `LLMUnavailable`.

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
        Service["services/appointment_service.py<br/>safety-check ordering"]
        Rules["rules.py<br/>all clinic rules"]
        LLM["services/llm.py<br/>3 LangChain chains"]
        Serializer["serializers.py<br/>DB row → JSON"]
    end

    LLMProvider["Gemini / OpenAI API"]

    DB[("SQLite<br/>backend/netracare.db")]

    UI --> Client
    Client -->|"fetch('/api/...')"| Proxy
    Proxy -->|"http://127.0.0.1:8000/api/..."| Router
    Router --> Auth
    Router --> Service
    Router --> Rules
    Router --> Serializer
    Router --> LLM
    Service --> LLM
    Service --> Rules
    Auth --> DB
    Rules --> DB
    Serializer --> DB
    Service --> DB
    LLM -.->|"prompt \| model \| parser"| LLMProvider
    Router -->|"JSON + status"| Client
```

- The browser never calls port 8000 directly. It calls `/api/...` on port 3000.
- `frontend/next.config.ts` proxies `/api/:path*` to the FastAPI server, so the browser
  sees one origin and CORS is not involved.
- Every `def` endpoint runs in FastAPI's thread pool and receives its own SQLModel
  `Session` through `get_db`.
- `rules.py` is the only module allowed to say yes or no to a booking, cancellation or
  completion. Routers do not duplicate those checks.
- `appointment_service.py` wraps booking only: it runs the red-flag chain before clinic
  rules, commits an urgent case independently, and then delegates the booking itself to
  `rules.book()`. The LLM service never decides clinic rules and never touches SQLite.
- Configuration comes from the root `.env` via `config.py` and `services/llm.py`
  (`load_dotenv(..., override=False)`); the browser never sees API keys.
---

## 2. Startup and seeding

`backend/app/main.py` uses a FastAPI lifespan:

```mermaid
flowchart TD
    A["uvicorn starts"] --> B["lifespan()"]
    B --> C["init_db()<br/>create_all + migrate missing SQLite columns"]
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
    H1 --> I["flush reference rows"]
    I --> J["load_patient_profiles()<br/>update general_health / allergies"]
    J --> K["load_past_visits()<br/>insert V001…V027 once"]
    K --> L["commit"]
    L --> M["print loaded tables"]
    M --> N["ready for requests"]
```

Key points:

- Seeding is **idempotent**: each Data Pack 1 reference table is filled only if it is
  empty on startup.
- Data Pack 2 is applied incrementally on every startup:
  - `load_patient_profiles()` updates only changed `general_health` / `allergies` values.
  - `load_past_visits()` inserts a `past_visits.csv` row only if its `visit_id` (used as
    `appointment_id`) is absent. Existing `A…` appointments are untouched.
- Completed past visits are seeded because they are historical records. **New** bookings
  are still created only through the API, and only in `booked` status.
- `_migrate_sqlite_columns()` adds missing Iteration 2 columns to an existing SQLite file
  with `ALTER TABLE … ADD COLUMN`; it never drops or rewrites rows. A `urgent_case` table is
  created by `create_all`.
- `python -m app.seed --reset` drops and recreates every table, then reloads both data packs.
  `--clear-appointments` deletes every appointment **and** urgent case, keeps reference
  data, and the next startup re-imports the 27 past visits because their IDs are gone.
- The database file defaults to `backend/netracare.db`; override it with `DATABASE_URL`.
  The data directory can be overridden with `NETRACARE_DATA_DIR`.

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
    PATIENT ||--o{ URGENT_CASE : "raised for"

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
        text general_health "Data Pack 2"
        text allergies "Data Pack 2"
    }
    APPOINTMENT {
        string appointment_id PK "V001… for past visits, A… for new"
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
        string reason "max 300"
        text doctor_note "required when completed"
        bool urgent
    }
    URGENT_CASE {
        int id PK
        string patient_id FK
        string reason
        string category
        string explanation
        datetime created_at
        datetime seen_at
        string seen_by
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
| `appointment` | `reason` defaults to `''`, `doctor_note` nullable, `urgent` defaults to false | existing rows migrate without data loss |
| `urgent_case` | integer primary key, `patient_id` foreign key, `seen_at` nullable | one row per red-flag booking attempt; unseen cases stay until Staff mark them |
| `session` | `token` is the primary key | one row per signed-in browser |

`Holiday` is keyed by the calendar date itself. `Session` is also where Staff live:
`role='staff'` and `staff_name` are set, while `patient_id` and `doctor_id` are null.

The partial unique index only protects identical start times. Overlapping appointments
with different starts (09:00–09:20 and 09:10–09:30) are prevented by the overlap check in
`rules.py`, under a process-wide lock.

All datetimes (`created_at`, `cancelled_at`, `completed_at`, `urgent_case.created_at`,
`seen_at`, session times) are **naive clinic-local** values, stored with Pydantic's
`NaiveDatetime`.

Migration and seeding keep old rows intact: when an Iteration 1 database opens, missing
columns are added and the 27 Data Pack 2 past visits are inserted alongside any existing
appointments. `V…` IDs remain reserved for seeded visits; new API bookings continue from
the highest `A…` number.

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
    participant V as appointment_service.py
    participant L as llm.py
    participant S as rules.py
    participant DB as SQLite

    U->>UI: click "Confirm booking"
    UI->>C: api.book(payload with reason)
    C->>C: read token from localStorage
    C->>N: POST /api/appointments<br/>Authorization: Bearer …
    N->>R: proxy to FastAPI port 8000
    R->>D: dependency
    D-->>R: Session
    R->>A: dependency
    A->>DB: SELECT session WHERE token = ?
    DB-->>A: role + patient_id / doctor_id / staff_name
    A-->>R: Actor
    R->>V: book_with_safety_check(db, actor, payload)
    V->>L: check_red_flags(reason)
    alt LLM unavailable / invalid output
        L-->>V: LLMUnavailable
        V-->>R: ApiError(503, LLM_UNAVAILABLE, exact message)
        R-->>C: 503 {"reason_code":"LLM_UNAVAILABLE","message":"…"}
        C-->>UI: Banner; no appointment or urgent case exists
    else red flag detected
        L-->>V: RedFlagResult(red_flag=true, category, why)
        V->>DB: resolve patient + INSERT urgent_case + COMMIT
        V->>S: book(..., urgent=true)
        alt a clinic rule refuses
            S-->>V: RuleViolation(reason_code, message)
            V-->>R: same 409 + urgent, emergency_message, category, urgent_case_id
            Note over DB: urgent_case remains committed; no appointment
            R-->>C: 409 with emergency extras
            C-->>UI: refusal + emergency alert + refresh urgent cases
        else booking accepted
            S->>DB: INSERT appointment urgent=true + COMMIT
            S-->>V: Appointment row
            V-->>R: BookingResult(appointment, red_flag, case_id)
            R->>DB: serializer lookups (doctor/patient names)
            R-->>C: 201 AppointmentOut with urgent=true + emergency_message
            C-->>UI: emergency alert + refresh lists and urgent panel
        end
    else not a red flag
        L-->>V: RedFlagResult(red_flag=false, none, why)
        V->>S: book(..., urgent=false)
        S->>DB: read doctor, patient, booked slots, visit history
        S->>S: validate every clinic rule
        alt a rule refuses
            S-->>V: RuleViolation(reason_code, message)
            V-->>R: unchanged error (no emergency extras)
            R-->>C: 409 {"reason_code": "...", "message": "..."}
            C-->>UI: Banner in plain English
        else accepted
            S->>DB: INSERT appointment urgent=false
            S-->>V: Appointment row
            V-->>R: BookingResult(appointment, red_flag, None)
            R->>DB: serializer lookups (doctor/patient names)
            R-->>C: 201 AppointmentOut JSON
            C-->>UI: success banner + refresh lists
        end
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
| `ApiError(status, code, message, extra?)` | given status | login, role, not-found, bad input, LLM unavailable, missing note |
| `RuleViolation(code, message)` | always `409` | a clinic rule refused the action |

`main.py` converts them to:

```json
{ "reason_code": "DOUBLE_BOOKED", "message": "That slot is already taken. Please choose another time." }
```

`ApiError.extra` lets safety information travel with a normal error. A refused red-flag
booking keeps the existing `reason_code`/`message` and adds:

```json
{
  "urgent": true,
  "emergency_message": "What you describe needs urgent attention. Please come to the clinic now or go to the nearest emergency department. Our staff have been notified.",
  "category": "sudden_vision_loss",
  "urgent_case_id": 1
}
```

When the patient identity step itself fails after a red flag is detected (for example a
staff walk-in mismatch), the emergency message and `urgent`/`category` are still attached
with `case_id` omitted. A non-red refusal has no extra fields. LLM failure is
`503 LLM_UNAVAILABLE` with the exact message:

> We couldn't check your reason just now. Please try again, or call the clinic if it's urgent.

Pydantic validation failures become `422 INVALID_REQUEST` with a field-specific message,
so the frontend still gets the same JSON shape. The complete route also returns
`422 NOTE_REQUIRED` / `NOTE_TOO_LONG` from `rules.complete`.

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

Every `AppointmentOut` also includes:

| Field | Meaning / visibility |
|---|---|
| `reason` | Required booking reason (max 300 chars). Visible to the owning patient, Staff and the assigned doctor only, because the row query already scopes patients and doctors. Never returned to another patient or an unrelated doctor |
| `doctor_note` | Null until completed; set by the assigned doctor on completion. Visible to owner, Staff and assigned doctor |
| `urgent` | True when the booking reason was classified as a red flag; shown as the Urgent tag |
| `emergency_message` | Only populated on a `201` booking response for an urgent booking; refusal responses carry it in the error JSON instead |

Completed Data Pack 2 visits (`V001`…) appear in the owning patient’s list like any other
completed appointment, including their `reason` and `doctor_note`. Completed visits never
block slots or count as active bookings.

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

### 6.6 `GET /api/fact-of-the-day?previous_fact=` — Patient only

```mermaid
flowchart TD
    A["require_role('patient')"] --> B["get_fact_of_the_day(previous_fact)"]
    B --> C{"previous_fact supplied?"}
    C -->|yes| C1["cap at 500 chars; keep for repeat check and fallback"]
    C -->|no| D
    C1 --> D["build fact chain<br/>prompt | model | StrOutputParser"]
    D --> E["invoke with hard timeout"]
    E -->|error / timeout| F["fixed safe fallback fact<br/>not equal to previous if possible"]
    E -->|text| G{"_valid_fact?<br/>non-empty, <=320 chars, <=2 sentences,<br/>no banned advice/diagnosis/product terms;<br/>and different from previous"}
    G -->|yes| H["return source='llm'"]
    G -->|no, first attempt| D
    G -->|no, second attempt| F
    F --> I["return source='fallback'"]
    H --> J["append backend caveat"]
    I --> J
    J --> K["{fact, caveat: 'General information, not medical advice', source}"]
```

The model never sees API keys or database rows; only `previous_fact` is passed in. The
fallback facts are constants in `llm.py`. The caveat is always added by the endpoint
response model, so even a fallback fact carries the exact caveat.

### 6.7 `GET /api/urgent-cases` and `POST /api/urgent-cases/{id}/seen` — Staff only

```mermaid
flowchart LR
    A["GET /urgent-cases"] --> B["require_role('staff')"]
    B --> C{"include_seen?"}
    C -->|false default| C1["WHERE seen_at IS NULL"]
    C -->|true| C2["all cases"]
    C1 --> D["ORDER BY created_at DESC, id DESC"]
    C2 --> D
    D --> E["join patient name for display"]
    E --> F["UrgentCaseOut list"]
    G["POST /urgent-cases/{id}/seen"] --> H["require_role('staff')"]
    H --> I["load case or 404"]
    I --> J{"already seen?"}
    J -->|no| K["seen_at = clinic_now()<br/>seen_by = staff_name"]
    J -->|yes| L["return unchanged"]
    K --> M["commit + return case"]
    L --> M
```

The Staff screen loads unseen cases at mount and after each booking or refresh, renders
them as a red panel at the top of the dashboard, and removes a case locally after
**Mark seen** succeeds. Patients and doctors get `403 ROLE_NOT_ALLOWED` from
`require_role("staff")`.

### 6.8 `GET /api/doctor/patients/{patient_id}/summary?appointment_id=` — Doctor only

```mermaid
flowchart TD
    A["require_role('doctor')"] --> B["load patient or 404 PATIENT_NOT_FOUND"]
    B --> C{"appointment_id given?"}
    C -->|yes| D["load appointment;<br/>must match doctor_id and patient_id<br/>else 403 NOT_YOUR_PATIENT"]
    C -->|no| E{"does this doctor have<br/>any appointment with patient?"}
    E -->|no| D
    E -->|yes| F["prefer nearest booked appointment,<br/>else latest appointment"]
    D --> G["completed visits for patient,<br/>all doctors, newest first"]
    F --> G
    G --> H["age = clinic_now().year - year_of_birth"]
    H --> I["validate context fields:<br/>age, general_health, allergies,<br/>selected reason, visits<br/>(date, doctor_name, speciality, note)"]
    I --> J["summarize_patient_history()<br/>prompt | model | StrOutputParser"]
    J -->|success| K["clean + clip to 120 words;<br/>no visits forces 'No previous visits on record.'"]
    J -->|LLMUnavailable| L["summary = 'Summary unavailable. See the notes below.'<br/>fallback = true"]
    K --> M["return label, summary, fallback, visits"]
    L --> M
```

The `visits` array in the response always contains the complete completed history for the
UI, even when the summary call fails. The LLM input never includes the patient's name,
patient ID, mobile, appointment IDs, doctor IDs or session data. `age` uses birth year
only. The exact label constant is `SUMMARY_LABEL`.

---

## 7. Write flows

The red-flag LLM call runs **before** `rules.book()` and before `BOOKING_LOCK`, so a slow
network call does not hold the lock. `rules.book`, `rules.cancel` and `rules.complete` still
take the same process-wide `BOOKING_LOCK`, keeping read-check-write sequences atomic inside
one uvicorn process. SQLite WAL and the partial unique index are the second line of defence.

```mermaid
flowchart LR
    A["POST /appointments"] --> LLM["check_red_flags(reason)<br/>outside the lock"]
    LLM -->|red flag| U["resolve patient +<br/>commit urgent_case"]
    LLM -->|not red flag| L["rules.book / cancel / complete<br/>BOOKING_LOCK"]
    U --> L
    B["POST /appointments/{id}/cancel"] --> L
    C["POST /appointments/{id}/complete"] --> L
    L --> DB[("SQLite")]
```

A red-flag attempt commits its `urgent_case` in its own short transaction before
`rules.book()` starts. That is deliberate: if a clinic rule refuses the appointment, the
later rollback cannot remove the urgent case.

### 7.1 Booking — `POST /api/appointments`

```mermaid
sequenceDiagram
    autonumber
    participant UI as React page
    participant R as Router
    participant P as Pydantic schema
    participant V as appointment_service
    participant L as llm.check_red_flags
    participant S as rules.book
    participant DB as SQLite

    UI->>R: doctor_id, speciality, visit_type, date, start_time, reason<br/>(+ patient fields for Staff)
    R->>P: validate + trim reason (non-empty, max 300)
    P-->>R: AppointmentCreate
    R->>V: book_with_safety_check(db, actor, payload, now)
    V->>L: check_red_flags(reason)
    alt missing key / API error / timeout / invalid schema
        L-->>V: LLMUnavailable
        V-->>R: 503 LLM_UNAVAILABLE (exact message)
        R-->>UI: Banner; nothing written to DB
    end
    alt not a red flag
        L-->>V: RedFlagResult(false, none, why)
        V->>S: book(db, actor, payload, urgent=false)
        S->>S: acquire BOOKING_LOCK
        S->>DB: load doctor, resolve patient, load active bookings + history
        S->>S: run _validate_booking in order (table below)
        alt refused
            S-->>V: RuleViolation(code, message)
            V->>S: rollback via rules.book (walk-in creation discarded)
            V-->>R: unchanged error
            R-->>UI: 409 JSON (no emergency fields)
        else accepted
            S->>DB: INSERT appointment status=booked, urgent=false,<br/>reason=payload.reason, booked_by_role=actor.role
            S->>DB: commit + refresh
            S-->>V: Appointment
            V-->>R: BookingResult
            R->>R: appointment_out()
            R-->>UI: 201 AppointmentOut
        end
    else red flag
        L-->>V: RedFlagResult(true, category, why)
        V->>DB: rules.resolve_patient() (may create walk-in)
        V->>DB: INSERT urgent_case(patient, reason, category, explanation, created_at)
        V->>DB: COMMIT urgent case (+ walk-in if created)
        alt identity error before case saved
            V-->>R: ApiError + urgent/emergency_message/category (no case id)
        else case saved
            V->>S: book(db, actor, payload, urgent=true)
            alt clinic rule or booking error
                S-->>V: RuleViolation / ApiError
                V-->>R: same error + urgent/emergency_message/category/urgent_case_id
                Note over DB: urgent_case stays committed; no appointment
                R-->>UI: 409/404/etc. with emergency extras; Staff refresh sees unseen case
            else accepted
                S-->>V: Appointment urgent=true
                V-->>R: BookingResult(appointment, red_flag, case_id)
                R->>R: appointment_out(emergency_message=EMERGENCY_MESSAGE)
                R-->>UI: 201 AppointmentOut urgent=true + emergency_message
            end
        end
    end
```

#### Validation order (and why it matters)

Pydantic runs before the service: `doctor_id`, `speciality`, `visit_type`, `date`,
`start_time` and `reason` must be present; `reason` is stripped and must be 1–300 characters.
The red-flag LLM check runs **next**, before any clinic rule. That is why a red flag on
Dr. Rao’s Thursday morning surgery slot creates and keeps the urgent case even though the
booking ends with `409 SURGERY_SESSION`.

Within `rules._validate_booking`, the first failing check decides the refusal code and
message. This is the actual order:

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

Before `_validate_booking`, `rules.book` also loads the doctor (`404 DOCTOR_NOT_FOUND`),
resolves the patient (`401`/`403`/`404`/`422`/`409` identity errors) and records the
canonical speciality on the new appointment. If the red-flag LLM call fails, none of this
runs, no urgent case is written, and `503 LLM_UNAVAILABLE` is returned with:

> We couldn't check your reason just now. Please try again, or call the clinic if it's urgent.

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

For a non-red booking, a walk-in patient is created inside the booking transaction; if a
later rule refuses, the rollback also removes the new patient. For a red-flag attempt,
`resolve_patient` runs before the urgent case is committed, so the walk-in patient and the
urgent case are saved together even if the booking is later refused. That keeps the Staff
follow-up case linkable to a patient record.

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
Pydantic body: { "doctor_note": "..." }  → missing/too long (>5000) gives 422 before rules
actor.role must be doctor                → else 403 ROLE_NOT_ALLOWED
appointment.doctor_id == actor.doctor_id → else 409 NOT_YOUR_APPOINTMENT
appointment.status == 'booked'           → else 409 NOT_ACTIVE
note = (doctor_note or "").strip()
note must be non-empty                   → else 422 NOTE_REQUIRED
status = 'completed', completed_at = now, doctor_note = note
commit → serialize
```

There is no time gate: a doctor may complete any of their booked visits at any time. The
note is mandatory and is trimmed before saving; the old empty-body call now fails schema
validation with `422 INVALID_REQUEST`, and `{ "doctor_note": "   " }` fails with
`422 NOTE_REQUIRED`. A failed completion changes nothing, so the visit stays `booked`. Once
completed, the saved note appears in the patient’s history, in Staff views, and in the AI
summary context; the row also becomes the new follow-up anchor for that patient and
speciality.

### 7.4 LLM service — three chains in `services/llm.py`

All three chains are created fresh per call, so configuration changes in the environment
are picked up without restarting module state, and each is a LangChain pipe:

| # | Chain | Build | Parser / output | Caller | Timeout / failure handling |
|---|---|---|---|---|---|
| 1 | Fact of the Day | `_build_fact_chain()` | `StrOutputParser` → text | `GET /fact-of-the-day` | Two attempts; validates and checks repeat; then fixed fallback fact with `source="fallback"` |
| 2 | Red flag | `_build_red_flag_chain()` | `PydanticOutputParser` → `RedFlagResult` | `appointment_service.book_with_safety_check` | Timeout, API error, invalid JSON/Pydantic error → `LLMUnavailable` → `503`; fails closed |
| 3 | Summary | `_build_summary_chain()` | `StrOutputParser` → text | `GET /doctor/patients/{id}/summary` | Timeout/API error/empty → `LLMUnavailable` → fallback text + `fallback=true`; full history kept |

`_build_chat_model(temperature=...)` selects:

- `LLM_PROVIDER=google` → `ChatGoogleGenerativeAI(model=LLM_MODEL, google_api_key=GOOGLE_API_KEY, timeout=..., max_retries=0)`
- `LLM_PROVIDER=openai` → `ChatOpenAI(model=LLM_MODEL, api_key=OPENAI_API_KEY, timeout=..., max_retries=0)`

If the provider is unknown, the model name is blank, or the key is missing, it raises
`LLMUnavailable` before any network call. `_invoke_chain()` runs `chain.invoke(payload)` in
a one-worker thread and enforces a hard deadline of `LLM_TIMEOUT_SECONDS + 2` (the extra two
seconds covers SDK setup around the timeout), converting any exception or timeout into
`LLMUnavailable`. The `timeout` and `max_retries=0` are also passed to the chat model.
Some Gemini models ignore a supplied sampling temperature (the SDK prints a warning); the
red-flag chain still requests `temperature=0`, and structured output is validated by
Pydantic regardless.

`RedFlagResult` is defined in `llm.py` with `Literal` categories and two validators:

- `why` is whitespace-collapsed to one line and must be 1–300 characters.
- `red_flag=true` cannot use category `none`; `red_flag=false` must use `none`.

`check_red_flags(text)` rejects blank text, invokes the chain, and raises `LLMUnavailable`
for any parser/validation failure. The prompt treats the patient’s reason as untrusted
data, gives positive and negative examples for each of the five categories, and says
uncertainty should be treated as a red flag. The red-flag classifier runs on every booking
reason, including routine ones, and its result is persisted on the appointment (`urgent`)
and, when positive, in `urgent_case`.

The Fact chain’s backend guard `_valid_fact()` checks length (≤320), at most two sentences
and a banned-term regex (diagnosis/treatment/medication/product/advice/reader-directed
wording). The summary chain’s backend guard trims and clips to 120 words and forces the
exact “No previous visits on record.” text when there are no completed visits. Constants
for exact user-facing strings (`EMERGENCY_MESSAGE`, `LLM_FAILURE_MESSAGE`, `FACT_CAVEAT`,
`SUMMARY_LABEL`, `SUMMARY_FALLBACK`) live only in `llm.py`.

---

## 8. Appointment status and follow-up eligibility

```mermaid
stateDiagram-v2
    [*] --> booked: POST /appointments (urgent=false or urgent=true)
    booked --> cancelled: cancel (patient ≤2h before start, or staff)
    booked --> completed: doctor completes with mandatory note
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
| 3 | `POST /appointments` `{D1, Cataract, new, 2026-12-03, 14:00, reason: "Glare at night"}` | Real red-flag check returns non-red; all clinic rules pass; inserts `A001` (or the next `A…`), `14:00–14:20`, `status=booked`, `urgent=false`, `booked_by_role=patient` |
| 4 | `GET /slots` again | `14:00` is absent because that appointment overlaps it |
| 5 | Rohan tries the same doctor/time with a reason | Red-flag check returns non-red; `409 DOUBLE_BOOKED` |
| 6 | Asha tries another Cataract with a reason | Red-flag check returns non-red; `409 ACTIVE_BOOKING_EXISTS` |
| 7 | Dr. Rao completes that appointment with `{doctor_note: "..."}` | `status=completed`, `completed_at` set, `doctor_note` saved |
| 8 | `GET /me/follow-up-options` | Options include Cataract / Dr. Anand Rao / 2026-12-03 (plus seeded Retina / Dr. Shah from Data Pack 2) |
| 9 | Asha tries a Cataract follow-up with Dr. Iyer | `409 FOLLOW_UP_DIFFERENT_DOCTOR` (after a non-red check) |
| 10 | Asha books a follow-up with Dr. Rao at 15:00 with a reason | Inserts the next `A…`, `15:00–15:10`, `status=booked` |
| 11 | Asha cancels that follow-up (more than 2h away) | `status=cancelled`, `cancelled_at` set; 15:00 is free again |
| 12 | Asha tries to book today at 11:00 and cancel | Inside 2 hours: cancel refused `409 INSIDE_2_HOURS` — “Please contact Staff” |
| 13 | Staff cancels that appointment | `status=cancelled`; staff is exempt from the 2-hour cutoff |

If step 3’s reason were instead a current red flag (for example “I suddenly cannot see
from my left eye”), the chain before the clinic rules would commit an `urgent_case`; the
booking would then be saved with `urgent=true` and the response would include the emergency
message. If the requested slot were Dr. Rao’s Thursday morning surgery session, the booking
would be refused `409 SURGERY_SESSION` **with** the emergency message and urgent metadata,
and the `urgent_case` would remain visible to Staff.

The same data, seen as rows:

```text
patient:      P01 | Asha Verma | 9000000001 | general_health="Type 2 diabetes; high blood pressure" | allergies="None known"
appointment:  V001 | P01 | D3 | Retina   | new       | 2025-11-17 | ... | completed | reason="Sugar check referral from GP..." | note="..."
appointment:  A001 | P01 | D1 | Cataract | new       | 2026-12-03 | 14:00–14:20 | completed | reason="Glare at night" | note="..."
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
| `GET /api/doctor/patients/{id}/summary` | `routers/doctors.py` | doctor with appointment for patient; LLM or fallback | `patient`, `appointment`, `doctor`, `session` (auth) |
| `GET /api/patients/lookup` | `routers/doctors.py` | staff only | `patient` |
| `GET /api/slots` | `routers/slots.py` | `rules.list_slots` | `doctor`, `weekly_schedule`, `holiday`, `appointment` |
| `GET /api/appointments` | `routers/appointments.py` | role scoping | `appointment`, `doctor`, `patient` |
| `GET /api/appointments/{id}` | `routers/appointments.py` | ownership | `appointment`, `doctor`, `patient` |
| `POST /api/appointments` | `routers/appointments.py` | `appointment_service` → LLM red flag → `rules.book` | `doctor`, `patient`, `appointment`, `urgent_case` |
| `POST /api/appointments/{id}/cancel` | `routers/appointments.py` | `rules.cancel` | `appointment` |
| `POST /api/appointments/{id}/complete` | `routers/appointments.py` | `rules.complete` (mandatory note) | `appointment` |
| `GET /api/fact-of-the-day` | `routers/patients.py` | patient only; LLM/fact guard | none (LLM only) |
| `GET /api/urgent-cases` | `routers/urgent_cases.py` | staff only; unseen by default | `urgent_case`, `patient` |
| `POST /api/urgent-cases/{id}/seen` | `routers/urgent_cases.py` | staff only; mark seen | `urgent_case` |

### Visibility matrix

| Data | Patient | Doctor | Staff |
|---|---|---|---|
| Own appointments | yes | yes (their own) | all |
| Other patients’ appointments | no | no | yes |
| Appointment reason | own only | assigned visits only | yes |
| Doctor note | own completed visits | assigned visits | yes |
| Urgent tag | own visits | assigned visits | yes |
| Emergency / safety fields | on own booking response or refusal | only via assigned appointment | on booking response or refusal; always in urgent cases |
| Patient mobile | own only | hidden | yes |
| Doctor list / specialities | yes | yes | yes |
| Free slots | yes | yes | yes |
| Patient lookup | no | no | yes |
| Mark completed (with note) | no | own visits | no |
| Fact of the Day | yes | no (`403`) | no (`403`) |
| Urgent cases list / mark seen | no (`403`) | no (`403`) | yes |
| Patient AI summary | no (`403`) | only patients with an appointment with them | no (`403`) |

---

## 12. IDs, locks and consistency

### IDs

`ids.py` scans existing values and takes the highest number + 1:

- Patients: `P01`, `P02`, … (seeded `P01`–`P25` preserved)
- Appointments: `A001`, `A002`, … for new bookings; seeded past visits keep `V001`–`V027`
- Urgent cases: SQLite auto-increment integer `id`

There is no database sequence for patient/appointment IDs. A staff walk-in patient in a
normal booking is created while `BOOKING_LOCK` is held, so walk-in creation and booking
stay atomic. Patient self-registration at login is not under that lock; the unique
`patient.mobile` index is the backstop there. In a red-flag attempt the urgent case is
committed separately before `rules.book` acquires the lock, so `next_patient_id` for a
walk-in there is not protected by `BOOKING_LOCK`; the unique mobile index plus single-process
deployment keep the demo consistent.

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
- There is no audit table; `created_at`, `cancelled_at`, `completed_at`, `booked_by_role`
  and the urgent case’s `seen_at` / `seen_by` are the only history.
- Times are naive and do not handle daylight-saving transitions.
- LLM calls are synchronous and run in FastAPI’s thread pool. The hard timeout bounds a
  stuck call from the request’s point of view; the background worker thread may live until
  the underlying SDK call finishes. `LLM_TIMEOUT_SECONDS` is the main tuning knob.
- Red-flag and summary safety depend on the configured model; no real clinical validation
  has been performed. Missing keys or LLM failures fail closed for booking and degrade to
  fallbacks for Fact and summary.
- The simulated acceptance suite patches chain functions and therefore proves
  orchestration, not live model quality; live checks require a working key, model and quota
  (free-tier rate limits may slow repeated calls).

---

## 13. Which file do I change?

| Goal | File |
|---|---|
| Change a clinic rule | `backend/app/rules.py` |
| Change booking safety order / urgent-case persistence | `backend/app/services/appointment_service.py` |
| Change an LLM prompt, model, parser, timeout, exact message or caveat | `backend/app/services/llm.py` |
| Change LLM provider/model/key/timeout configuration | root `.env` (documented in `.env.example`) |
| Add a new endpoint | `backend/app/routers/` |
| Change request/response JSON | `backend/app/schemas.py` |
| Add a database column/table or migration | `backend/app/models.py`, `backend/app/seed.py` |
| Change how a row becomes JSON | `backend/app/serializers.py` |
| Change roles or token lifetime | `backend/app/auth.py`, `config.py` |
| Change clinic hours/window/cutoff | `backend/app/config.py` |
| Change seed data loading | `backend/app/seed.py`, files in `backend/data/` |
| Change error status/shape | `backend/app/errors.py`, `main.py` |
| Change a browser API call | `frontend/lib/api.ts`, `frontend/lib/types.ts` |
| Change a screen’s flow | `frontend/app/*/page.tsx`, `frontend/components/EmergencyAlert.tsx` |
| Change Iteration 2 styles | `frontend/app/globals.css` |

---

## 14. Quick trace recipe

When something behaves unexpectedly:

1. Find the browser call in `frontend/lib/api.ts`.
2. Follow the path to the matching router in `backend/app/routers/`.
3. For a booking, check `appointment_service.py` first (red-flag order and urgent-case
   commit), then the `rules.py` function it calls and the validation order in section 7.1.
4. Look at the response `reason_code` — it maps directly to the table in section 7.1.
   LLM-specific codes are `LLM_UNAVAILABLE` (503), `NOTE_REQUIRED` (422) and
   `NOTE_TOO_LONG` (422). A red-flag refusal also has `urgent`, `emergency_message`,
   `category` and usually `urgent_case_id`.
5. Inspect the data with:

   ```powershell
   cd backend
   .\.venv\Scripts\python.exe -c "import sqlite3; c=sqlite3.connect('netracare.db'); [print(r) for r in c.execute('select appointment_id, patient_id, doctor_id, date, start_time, end_time, status, reason, urgent from appointment order by appointment_id')]"
   .\.venv\Scripts\python.exe -c "import sqlite3; c=sqlite3.connect('netracare.db'); [print(r) for r in c.execute('select id, patient_id, category, seen_at, seen_by, reason from urgent_case order by id')]"
   ```

6. If needed, reproduce the request in <http://127.0.0.1:8000/docs> with a bearer token.
7. For LLM problems, verify the root `.env` has a working key and that `LLM_MODEL` is
   available to that key; a retired model returns `404 NOT_FOUND`, which becomes
   `LLM_UNAVAILABLE` / fallback behaviour. Constants and prompts are in
   `backend/app/services/llm.py`.
