# NetraCare — clinic booking app (Iteration 1)

A three-role clinic booking site for the fictional NetraCare eye clinic. Patients book
and cancel their own visits, Staff run the front desk for every patient, and Doctors see
their own day list and mark visits completed.

The backend is the single source of truth. The browser never decides whether a booking is
allowed — every slot, booking, cancellation and completion is checked again by the API,
and a refusal names the clinic rule that was broken.

> All doctors, patients, schedules and holidays are synthetic data from the supplied data
> pack. Appointments start empty and are created only through the app.

For a step-by-step trace of how a request moves through FastAPI, the rules module,
SQLModel and SQLite, see **[DATA_FLOW.md](DATA_FLOW.md)**.

---

## Stack

| Layer | Choice |
|---|---|
| Backend | Python 3.12, FastAPI, Pydantic, SQLModel + SQLite |
| Frontend | Next.js 16 (App Router) + TypeScript, plain CSS with light/dark themes |
| Auth | Opaque bearer tokens in a `session` table (no passwords) |
| Clock | Naive clinic-local times; optional `CLINIC_TZ` / `CLINIC_NOW` |
| Tests | Manual checks only (no automated suite, per the agreed plan) |

---

## Run it locally

You need **two terminals**: one for the API, one for the website.

### 1. Backend (port 8000)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m app.seed
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

- `app.seed` loads doctors, weekly schedules, holidays and patients. Running it again is
  safe; it only fills empty reference tables.
- Startup also seeds automatically if the database is empty.
- API docs: <http://127.0.0.1:8000/docs>
- Health check: <http://127.0.0.1:8000/api/health>

### 2. Frontend (port 3000)

```powershell
cd frontend
npm install
npm run dev
```

Open <http://localhost:3000>. The Next.js dev server proxies `/api/*` to
`http://127.0.0.1:8000/api/*`, so the browser only talks to port 3000.

Production build:

```powershell
cd frontend
npm run build
npm start
```

---

## Demo logins

| Role | How to sign in |
|---|---|
| Patient | Mobile `9000000001` + name `Asha Verma` (from the data pack) |
| New patient | Any unused 10-digit mobile + a name creates a new patient record |
| Doctor | Pick one of the five doctors (Dr. Anand Rao, Dr. Meera Iyer, Dr. Kiran Shah, Dr. Fatima Khan, Dr. Vikram Menon) |
| Staff | Any name, e.g. `Front Desk` |

There are no passwords. A wrong name for an existing mobile is refused
(`LOGIN_NAME_MISMATCH`) so one patient cannot sign in as another.

---

## What each role can do

### Patient
- See all five doctors and their specialities.
- Pick a doctor, speciality, date and visit type; see only genuinely free start times.
- Book a new consultation (20 min) or an eligible follow-up (10 min).
- See **only their own** appointments, with status and a cancel action.
- Cancel up to 2 hours before the start. Inside 2 hours the app says
  **“Please contact Staff”**.
- See “Follow-up ready” suggestions after a completed visit.

### Staff
- See every appointment for a chosen day, filtered by doctor or status.
- Book for an existing patient (mobile lookup) or create a walk-in patient.
- Cancel any booked appointment, including one inside the 2-hour patient cutoff.
- Cancelled slots become bookable again immediately.

### Doctor
- Pick their name; see only their own appointments for the chosen day, split into
  morning and afternoon.
- Mark any of their booked visits completed, at any time.
- Completion unlocks a follow-up with **that doctor** in **that speciality**.

---

## Clinic rules enforced by the API

All checks live in [`backend/app/rules.py`](backend/app/rules.py). Routers only parse
input and authenticate the actor; they do not re-implement rules.

| Rule | Behaviour | Refusal code |
|---|---|---|
| Clinic days | Closed on Sundays | `CLINIC_CLOSED` |
| Holidays | Closed on dates in `holidays.csv`, with the holiday name | `HOLIDAY` |
| Clinic hours | 9:00–13:00 and 14:00–18:00 only | `OUTSIDE_SESSION` |
| 10-minute grid | Start times must be on :00, :10, :20 … | `INVALID_START_TIME` |
| Session fit | A visit may not run past 1 PM or 6 PM | `ENDS_AFTER_SESSION` |
| Durations | New 20 min, follow-up 10 min | (applied automatically) |
| Booking window | Today through 30 days ahead | `IN_PAST`, `BEYOND_30_DAYS` |
| Doctor schedule | `OFF` / `SURGERY` come from `weekly_schedule.csv` | `DOCTOR_OFF`, `SURGERY_SESSION` |
| Speciality match | Doctor must treat the requested speciality | `SPECIALITY_MISMATCH` |
| No double booking | A doctor’s time cannot overlap another active booking | `DOUBLE_BOOKED` |
| One active visit per speciality | A patient may hold only one active booking per speciality, across all doctors | `ACTIVE_BOOKING_EXISTS` |
| Follow-up doctor | Follow-up must be with the doctor who completed the patient’s latest visit in that speciality | `NO_PREVIOUS_VISIT`, `FOLLOW_UP_DIFFERENT_DOCTOR` |
| Patient cancellation | Allowed only until 2 hours before start; otherwise “Please contact Staff” | `INSIDE_2_HOURS` |
| Ownership | Patients can only see/cancel their own appointments; doctors only their own | `NOT_YOUR_APPOINTMENT` |
| Roles | Doctors complete; patients/staff book and cancel; staff book for anyone | `ROLE_NOT_ALLOWED` |
| Patient identity | Existing mobile + different name is refused for staff walk-ins | `PATIENT_MISMATCH` |

A refusal always returns `{ "reason_code": "...", "message": "..." }` with a plain-language
message, and the UI shows both.

### Data-pack specifics

- **Dr. Anand Rao (D1)** — Cataract, General. Thursday morning is surgery.
- **Dr. Meera Iyer (D2)** — Glaucoma, Cataract. Not at the clinic on Thursdays; Tuesday is surgery.
- **Dr. Kiran Shah (D3)** — Retina, General. Wednesday afternoon is surgery; Saturday off.
- **Dr. Fatima Khan (D4)** — Cornea, Refractive, Dry eye. Monday is surgery.
- **Dr. Vikram Menon (D5)** — Paediatric, Squint, General. Wednesday and Friday off.

---

## API map

| Method | Path | Who | Purpose |
|---|---|---|---|
| `POST` | `/api/login/patient` | public | `{ mobile, name }` → token; unknown mobile creates a patient |
| `POST` | `/api/login/doctor` | public | `{ doctor_id }` → token |
| `POST` | `/api/login/staff` | public | `{ name }` → token |
| `GET` | `/api/me` | any signed-in | Current user |
| `POST` | `/api/logout` | any signed-in | Delete the session |
| `GET` | `/api/doctors` | public | Doctors and specialities |
| `GET` | `/api/slots?doctor_id=&date=&visit_type=` | any signed-in | Free start times + notices (surgery, off, holiday…) |
| `GET` | `/api/appointments?date=&status=` | any signed-in | Scoped list: own for patient, own for doctor, all for staff |
| `GET` | `/api/appointments/{id}` | any signed-in | One appointment, ownership enforced |
| `POST` | `/api/appointments` | patient / staff | Book; staff may pass `patient_id`, or `patient_name` + `patient_mobile` |
| `POST` | `/api/appointments/{id}/cancel` | patient / staff | Cancel with role-specific cutoff |
| `POST` | `/api/appointments/{id}/complete` | doctor | Mark completed |
| `GET` | `/api/me/follow-up-options` | patient | Doctors/specialities unlocked by completed visits |
| `GET` | `/api/patients/lookup?mobile=` | staff | Find an existing patient for a walk-in |

---

## Project structure

```
NetraCare/
├─ README.md
├─ DATA_FLOW.md                # backend request/data-flow guide
├─ plan.md                     # approved build plan
├─ req.html                    # original brief
├─ backend/
│  ├─ requirements.txt
│  ├─ netracare.db             # created at runtime (SQLite)
│  ├─ data/                    # doctors, weekly_schedule, holidays, patients CSVs
│  └─ app/
│     ├─ main.py               # FastAPI app, lifespan seeding, CORS, error shape
│     ├─ config.py             # clinic clock, hours, durations, window, paths
│     ├─ db.py                 # engine + session dependency
│     ├─ models.py             # SQLModel tables
│     ├─ schemas.py            # request/response models
│     ├─ seed.py               # idempotent CSV loader, --reset / --clear-appointments
│     ├─ auth.py               # bearer sessions, Actor, role dependencies
│     ├─ rules.py              # ★ every clinic rule + free-slot generation
│     ├─ serializers.py        # DTOs incl. can_cancel / can_complete
│     ├─ ids.py                # A001… / P01… sequences, name + mobile normalising
│     └─ routers/              # auth, doctors, slots, appointments
└─ frontend/
   ├─ next.config.ts           # /api rewrite to the FastAPI server
   ├─ app/
   │  ├─ layout.tsx            # fonts, theme bootstrap, AuthProvider
   │  ├─ globals.css           # light/dark theme tokens, components, responsive rules
   │  ├─ page.tsx              # role-tabbed login
   │  ├─ patient/page.tsx
   │  ├─ staff/page.tsx
   │  └─ doctor/page.tsx
   ├─ components/              # Header, ThemeToggle, Shell, Banner, SlotPicker, StatusPill, Loading
   └─ lib/                     # api client, auth context + route guard, format, types
```

---

## Manual checks (section 09)

These were exercised by hand against the running app and API. Dates assume the demo clock
`CLINIC_NOW=2026-12-02T10:08:00` (a Wednesday); with a live clock, pick equivalent dates.

| Check | Result |
|---|---|
| Book a new consultation with a free doctor in OPD | Booked, 20 minutes (`09:00`–`09:20`) |
| Book the same doctor and time for another patient | Refused `DOUBLE_BOOKED` |
| Book Dr. Rao on a Thursday morning | Refused `SURGERY_SESSION` |
| Book Dr. Iyer on any Thursday | Refused `DOCTOR_OFF` |
| Book at 1:30 PM, on a Sunday, or on a holiday | Refused `OUTSIDE_SESSION`, `CLINIC_CLOSED`, `HOLIDAY` |
| Book a new consultation at 12:50 PM | Refused `ENDS_AFTER_SESSION` |
| Book more than 30 days ahead, or in the past | Refused `BEYOND_30_DAYS`, `IN_PAST` |
| Book Dr. Khan for Glaucoma | Refused `SPECIALITY_MISMATCH` |
| Book a second Cataract appointment for a patient who has one | Refused `ACTIVE_BOOKING_EXISTS` (even with a different doctor) |
| Follow-up for a patient never seen | Refused `NO_PREVIOUS_VISIT` |
| Follow-up with a different doctor | Refused `FOLLOW_UP_DIFFERENT_DOCTOR` |
| Patient cancels inside 2 hours | Refused `INSIDE_2_HOURS` — “Please contact Staff” |
| Staff cancels that same appointment | Cancelled |
| Cancel a booking, then book the slot as someone else | Booked — the slot is free again |
| Patient uses the API directly on another patient’s appointment | Refused / hidden (`NOT_YOUR_APPOINTMENT`) |
| Doctor completes another doctor’s visit | Refused `NOT_YOUR_APPOINTMENT` |

To freeze the clock for a demo, start the API with:

```powershell
$env:CLINIC_NOW = "2026-12-02T10:08:00"
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Remove the variable (or open a new terminal) to use the real clock again.

---

## Resetting data

```powershell
cd backend

# Keep reference data, delete every appointment
.\.venv\Scripts\python.exe -m app.seed --clear-appointments

# Drop all tables, recreate, reload the data pack (appointments stay empty)
.\.venv\Scripts\python.exe -m app.seed --reset
```

Stop the API before `--reset` if SQLite reports the file is in use.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Login page says “Could not load doctors” | Start the backend on port 8000; the frontend proxies `/api` there |
| `Address already in use` | Another server is on 8000 or 3000; stop it or use a different port |
| `CLINIC_NOW` left over from a demo | Remove the environment variable and restart the API |
| Database locked during reset | Stop uvicorn, then run `python -m app.seed --reset` |
| Sessions stop working after a reset | Sign in again; `--reset` drops the `session` table |

---

## Scope notes

This is Iteration 1 only. Doctor leave, rescheduling, staff approval queues,
schedule/holiday editing and the Iteration 2 AI features are intentionally out of scope.
The API is designed so a later agent can call the same endpoints without a browser, with
every rule still enforced server-side.
