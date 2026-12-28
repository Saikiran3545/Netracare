# NetraCare — Iteration 1 Build Plan

**Project:** NetraCare clinic booking website (fictional clinic, synthetic data)
**Stack:** Python 3.12 · FastAPI · Pydantic · SQLModel + SQLite · Next.js (App Router) + TypeScript
**Scope:** Iteration 1 brief (R1–R6), all clinic rules enforced in the backend
**Status:** Built — see `README.md` for run steps and the manual check walkthrough.

---

## 0. Confirmed decisions

| Decision | Choice |
|---|---|
| Frontend | **Next.js (App Router) + TypeScript** |
| Testing | **Manual checks only** — no automated test suite |
| Completed visits | Doctor may mark any of their booked appointments completed at any time (no "start time" gate) |
| Not included | Doctor leave, rescheduling, staff approval queue, schedule/holiday editing, AI features |
| Data | Only the synthetic data pack; appointments start empty |

---

## 1. What we are building

A three-role clinic site backed by FastAPI:

- **Patient** — logs in with mobile + name, sees doctors and specialities, sees free slots, books and cancels, sees only their own appointments.
- **Staff** — sees every appointment by day and doctor, books for any patient including walk-ins, cancels any appointment even inside 2 hours.
- **Doctor** — picks their name to log in, sees their own schedule for a chosen day with patient names, marks visits completed.

The backend is the single source of truth. The UI may explain why an option is unavailable, but every booking, cancellation and completion is validated again by the API. A later iteration's AI agent will call the same API with no screen in between, so no rule may live only in the browser.

**Data pack:** `C:\Users\saiki\Downloads\netracare-data-pack-01\data-pack-01\`
It will be copied into `backend/data/` so the project is self-contained. Appointments are **never** seeded (R1); only doctors, schedules, holidays and patients are loaded.

---

## 2. Repository layout

```
NetraCare/
├─ README.md                      # setup, run steps, API map, rule table, manual checklist
├─ plan.md                        # this file
├─ .gitignore
├─ backend/
│  ├─ requirements.txt
│  ├─ data/                       # copied data pack (CSV files)
│  └─ app/
│     ├─ __init__.py
│     ├─ main.py                  # FastAPI app, lifespan (init + seed), CORS, error handlers
│     ├─ config.py                # clinic clock/tz, durations, booking window, paths
│     ├─ db.py                    # engine, session dependency, SQLite PRAGMAs
│     ├─ models.py                # SQLModel tables
│     ├─ schemas.py               # request/response Pydantic models
│     ├─ seed.py                  # idempotent CSV loader + CLI
│     ├─ auth.py                  # session tokens, get_actor, require_role
│     ├─ rules.py                 # ★ ALL clinic rules + slot generation
│     └─ routers/
│        ├─ auth.py
│        ├─ doctors.py
│        ├─ slots.py
│        └─ appointments.py
└─ frontend/
   ├─ package.json / next.config.ts / tsconfig.json / next-env.d.ts
   ├─ app/
   │  ├─ layout.tsx               # shell + AuthProvider
   │  ├─ globals.css              # theme, components, responsive layout
   │  ├─ page.tsx                 # login (three tabs)
   │  ├─ patient/page.tsx
   │  ├─ staff/page.tsx
   │  └─ doctor/page.tsx
   ├─ components/                 # Header, Banner, SlotGrid, AppointmentTable, DoctorPicker…
   └─ lib/
      ├─ api.ts                   # fetch wrapper, Bearer token, error parsing
      ├─ auth.tsx                 # context, localStorage, route guard
      └─ types.ts
```

---

## 3. Data model (7 tables)

| Table | Columns / notes |
|---|---|
| `doctor` | `doctor_id` TEXT PK (D1…D5), `name` |
| `doctor_speciality` | `doctor_id` FK, `speciality`; unique pair. Loaded from `Cataract;General` |
| `weekly_schedule` | `id`, `doctor_id` FK, `day` (Mon…Sat), `session` (AM/PM), `status` (OPD/SURGERY/OFF); unique `(doctor_id, day, session)` |
| `holiday` | `date` DATE PK, `name` |
| `patient` | `patient_id` TEXT PK (P01…; generated P26+), `name`, `mobile` UNIQUE (digits), `year_of_birth` nullable |
| `appointment` | `appointment_id` TEXT PK (A001…; generated), `patient_id` FK, `doctor_id` FK, `speciality` snapshot, `visit_type` (`new`/`follow_up`), `date` DATE, `start_time` TIME, `end_time` TIME, `status` (`booked`/`cancelled`/`completed`), `created_at`, `cancelled_at`, `completed_at`, `booked_by_role` |
| `session` | `token` PK, `role` (`patient`/`doctor`/`staff`), `patient_id` / `doctor_id` nullable, `staff_name` nullable, `created_at`, `expires_at` (12 h) |

**Why snapshot `speciality` on the appointment:** the active-booking and follow-up rules must keep working even if a doctor's speciality list is edited later.

**Slot integrity:** dates and times stored as canonical ISO strings (`YYYY-MM-DD`, `HH:MM`) and combined into Python `datetime` for comparisons. Duration comes from `visit_type` (new 20 min, follow-up 10 min) and `end_time` is stored for overlap checks and display.

**Double-booking guard:** validation and insert happen inside one serialized transaction (process lock + SQLite write transaction), with a partial unique index on `(doctor_id, date, start_time) WHERE status = 'booked'` as a backstop. Overlap, not just equal start, is checked in code.

**Constants** (`config.py`): AM 09:00–13:00, PM 14:00–18:00, slot step 10 min, new 20 min, follow-up 10 min, booking window 30 days, cancel cut-off 2 h.

---

## 4. Authentication and roles

No passwords. `POST /api/login/{patient|doctor|staff}` returns:

```json
{ "token": "…", "role": "patient",
  "user": { "patient_id": "P01", "name": "Asha Verma", "mobile": "9000000001" } }
```

- The Next.js client stores `{token, role, user}` in `localStorage` and sends `Authorization: Bearer <token>` on every request.
- `get_actor` resolves the token → `session` row → actor. Unknown/expired token = 401.
- `require_role(...)` guards each route. **The client never sends a role or user id that is trusted.**
- Patient booking ignores any `patient_id` in the body; it always comes from the session.
- Patient reads/writes are filtered by the session's `patient_id`; touching another id → `NOT_YOUR_APPOINTMENT`.

**Login rules**
- Patient: mobile normalized to digits. Unknown mobile + valid name → create a patient. Known mobile + matching name (case/space-insensitive) → login. Known mobile + wrong name → 401 "That mobile number is registered to a different name."
- Doctor: `doctor_id` must exist (picked from the public doctor list) → 404 otherwise.
- Staff: non-empty name (trimmed, ≤ 80 chars) → session; no persistent staff record.

`GET /api/doctors` is public read-only so both the login screen and patient screens can list the 5 doctors and their specialities.

**Permission matrix**

| Action | Patient | Doctor | Staff |
|---|---|---|---|
| List doctors / specialities | yes | yes | yes |
| List free slots | yes | yes | yes |
| Book appointment | own only | no | any patient / walk-in |
| List appointments | own only | own schedule only | all |
| Cancel appointment | own, ≥ 2 h before | no | any |
| Mark completed | no | own appointments | no |

---

## 5. The rules engine — one place (`app/rules.py`)

Every mutation goes through **one dispatcher** used by the routers:

```python
# app/rules.py
def check_and_execute(db, req: RuleRequest) -> RuleResult:
    """The only place clinic rules are evaluated and appointments mutate."""
    # req.action: "book" | "cancel" | "complete"
    # returns RuleResult(allowed, reason_code, message, appointment)
```

- Routers do parsing and role authentication, then call this function. There is no second booking path.
- A refusal returns HTTP **409** with `{ "reason_code": "...", "message": "..." }`. The message is plain English and names the broken rule.
- `GET /slots` uses the same primitives (`session_status`, `is_closed`, `overlaps`, `window`) so the slot list and the booking check can never disagree.

### 5.1 Booking checks, in order

Order matters for clear reasons. The data pack's reason-code vocabulary is used verbatim so the API is testable later.

| # | Check | `reason_code` | Example message |
|---|---|---|---|
| 1 | Start minute is a multiple of 10 (seconds 0) | `INVALID_START_TIME` | "Start times must be on 10-minute marks (09:00, 09:10, …)." |
| 2 | Not Sunday | `CLINIC_CLOSED` | "The clinic is closed on Sundays." |
| 3 | Not in `holiday` | `HOLIDAY` | "The clinic is closed on 12 Dec 2026 (Clinic maintenance day)." |
| 4 | Start inside 09:00–13:00 or 14:00–18:00 | `OUTSIDE_SESSION` | "The clinic runs 9 AM–1 PM and 2–6 PM; that time is outside clinic hours." |
| 5 | Start not before the clinic clock | `IN_PAST` | "That time has already passed." |
| 6 | Date ≤ today + 30 days | `BEYOND_30_DAYS` | "Appointments can be booked at most 30 days ahead." |
| 7 | Doctor's session status not `OFF` | `DOCTOR_OFF` | "Dr. Iyer is not at the clinic on Thursdays." |
| 8 | Doctor's session status not `SURGERY` | `SURGERY_SESSION` | "Dr. Rao is in surgery on Thursday morning." |
| 9 | `start + duration` ≤ session end | `ENDS_AFTER_SESSION` | "That appointment would run past 1 PM." |
| 10 | Speciality is one the doctor covers | `SPECIALITY_MISMATCH` | "Dr. Khan does not treat Glaucoma." |
| 11 | No overlap with that doctor's `booked` appointments | `DOUBLE_BOOKED` | "That slot is already taken. Please choose another time." |
| 12 | Patient has no other `booked` appointment in this speciality | `ACTIVE_BOOKING_EXISTS` | "You already have a Cataract appointment booked." |
| 13a | If `follow_up`: patient has a completed visit in this speciality | `NO_PREVIOUS_VISIT` | "Follow-ups are only for patients who have completed a Cataract visit." |
| 13b | If `follow_up`: latest completed visit was with this doctor | `FOLLOW_UP_DIFFERENT_DOCTOR` | "Follow-ups for Cataract must be with Dr. Rao, who completed your last visit." |
| — | Doctor role tries to book | `ROLE_NOT_ALLOWED` | "Doctors cannot book appointments in this iteration." |

Notes:
- Checks 2–4 are calendar/session facts; 5–6 are the booking window; 7–9 are the doctor's schedule; 10–13 are clinical.
- `cancelled` and `completed` appointments never block a slot.
- 13b compares against `MAX(date, start_time)` over completed visits for that `(patient_id, speciality)`.
- One active booking per speciality is **per patient per speciality**, regardless of doctor or visit type.
- All times are compared in clinic-local time; the clock is injectable via `CLINIC_NOW` for manual demos.

### 5.2 Cancel

| # | Check | `reason_code` |
|---|---|---|
| 1 | Appointment exists | 404 `NOT_FOUND` |
| 2 | Patient actor owns it (Staff skips) | `NOT_YOUR_APPOINTMENT` |
| 3 | Status is `booked` | `NOT_ACTIVE` |
| 4 | Patient only: now ≤ start − 2 h | `INSIDE_2_HOURS` → **"Please contact Staff — appointments can only be cancelled by the patient up to 2 hours before the visit."** |

On success: `status = cancelled`, `cancelled_at = now`; the slot instantly becomes bookable (availability is derived from `booked` appointments, so there is no slot table to clean up).

Doctors cannot cancel. Staff bypasses check 4.

### 5.3 Complete

| # | Check | `reason_code` |
|---|---|---|
| 1 | Actor is a doctor | `ROLE_NOT_ALLOWED` |
| 2 | Actor doctor matches the appointment | `NOT_YOUR_APPOINTMENT` |
| 3 | Status is `booked` | `NOT_ACTIVE` |

On success: `status = completed`, `completed_at = now`. Follow-up eligibility for that patient + speciality changes immediately.

### 5.4 Free slots

`GET /api/slots?doctor_id=D1&date=2026-12-03&visit_type=new`

- Build candidate starts every 10 minutes inside each **OPD** session.
- Discard starts that are past, outside the window, would end after the session, or overlap a `booked` appointment.
- Return an empty list plus a `notice` when a session is unavailable, e.g. `SURGERY_SESSION` for Rao Thursday morning.
- Mixed day (Rao Thursday: AM surgery, PM OPD) returns PM slots **and** an AM notice.
- Slot listing is patient-agnostic; eligibility (active booking, follow-up) is still enforced at booking time.

Example response:
```json
{ "doctor_id": "D1", "date": "2026-12-03", "visit_type": "new",
  "duration_minutes": 20,
  "slots": ["14:00", "14:10", "14:20"],
  "notices": [{ "reason_code": "SURGERY_SESSION",
                "message": "Dr. Rao is in surgery on Thursday morning." }] }
```

---

## 6. API surface (`/api`)

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/health` | public | liveness + seeded flag |
| GET | `/doctors` | public | 5 doctors + specialities |
| POST | `/login/patient` | public | `{mobile, name}` → token |
| POST | `/login/doctor` | public | `{doctor_id}` → token |
| POST | `/login/staff` | public | `{name}` → token |
| GET | `/me` | any | current session profile |
| POST | `/logout` | any | delete token |
| GET | `/slots` | any | `doctor_id, date, visit_type` |
| POST | `/appointments` | patient, staff | book (staff may add walk-in name + mobile) |
| GET | `/appointments` | any | role-scoped; optional `date`, `doctor_id`, `status` |
| GET | `/appointments/{id}` | any | role-scoped; other patient's id → 409 `NOT_YOUR_APPOINTMENT` |
| POST | `/appointments/{id}/cancel` | patient, staff | rules above |
| POST | `/appointments/{id}/complete` | doctor | own appointment only |
| GET | `/me/follow-up-options` | patient | completed specialities + last doctor/date (helps the UI pre-fill) |
| GET | `/patients/lookup?mobile=` | staff | find a patient for booking |

**Booking body**

```json
{ "doctor_id": "D1", "speciality": "Cataract", "visit_type": "new",
  "date": "2026-12-03", "start_time": "14:00" }
```

Staff may add `"patient_id": "P01"` **or** `"patient_name": "...", "patient_mobile": "..."` (walk-in; creates the patient if the mobile is new). For patients, any patient fields are ignored and the session user is used.

**Appointment DTO:** id, date, start/end, doctor (id + name), patient (id + name + mobile), speciality, visit type, status, `can_cancel` as a display hint only (the server stays authoritative).

**Status codes:** 400/422 malformed input · 401 bad/expired token · 403 wrong role · 404 unknown id · 409 clinic-rule refusal (with `reason_code`) · 201 created.

---

## 7. Frontend (Next.js App Router)

All interactive pages are client components. The app uses the Next.js rewrite proxy so the browser calls relative `/api/...` and never needs CORS:

```ts
// next.config.ts
async rewrites() {
  return [{ source: "/api/:path*", destination: "http://127.0.0.1:8000/api/:path*" }];
}
```

- `lib/auth.tsx` — `AuthProvider` + `useAuth`, localStorage persistence, `<RoleGuard role="…">`, logout.
- `lib/api.ts` — typed fetch wrapper that attaches the bearer token and parses `{reason_code, message}` refusals into a typed error.
- Styling — global CSS with variables: calm teal/slate clinic theme, cards, rounded corners, tabular times, high contrast, responsive; status pills; refusal banners with the plain-English message and the reason code in small mono text.
- No extra UI libraries; only `next`, `react`, `react-dom` and TypeScript types.

### Login (`/`)
Three tabs:
- **Patient** — mobile + name. Hint: "New here? Enter your name and mobile to register."
- **Doctor** — select from the 5 names (loaded from `/api/doctors`).
- **Staff** — name.

On success store the token/profile and route to the role home. Unknown or expired token → back to login.

### Patient (`/patient`)
1. **Doctors** grid: name, specialities, "Book" button.
2. **Book a visit** panel:
   - Visit type: New consultation (20 min) / Follow-up (10 min).
   - Doctor and speciality (speciality list filtered to that doctor); for follow-ups, pre-filled from `/me/follow-up-options` with a line like "Last Cataract visit: 12 Oct 2026 with Dr. Rao".
   - Date picker (min today, max today + 30) and slot grid grouped by morning/afternoon.
   - Empty slot lists show the reason notice.
   - Confirm → success toast; slots and appointments refresh.
3. **My appointments**: date/time, doctor, speciality, type, status pill; **Cancel** always visible (so the 2-hour refusal can be demonstrated), with a confirm step and an inline refusal message.
4. Follow-up helper cards: specialities with a completed visit and the doctor who must be used.

### Staff (`/staff`)
- Date picker, doctor filter, status filter.
- Table of all appointments: time, patient (name + mobile), doctor, speciality, type, status, actions.
- **Cancel** on any `booked` row (works inside 2 h).
- **New booking** form: look up a patient by mobile **or** enter walk-in name + mobile; doctor, speciality, type, date, slots; book.
- Refusal banner on any 409.

### Doctor (`/doctor`)
- Date picker (default today).
- Own schedule only, grouped AM/PM: time, patient name, speciality, type, status.
- **Mark completed** on `booked` rows; cancels are not offered.
- A short "completed visits unlock follow-ups" note so the R2 behaviour is clear during the demo.

**Client-side guards are convenience only.** Every refusal shown in the UI comes from the API; the frontend never decides whether a booking is legal.

---

## 8. Data loading and running

**Loader (`app/seed.py`)**
- Creates tables, then loads `doctors.csv`, `weekly_schedule.csv`, `holidays.csv`, `patients.csv` **only if empty** (idempotent; safe on every startup).
- Splits doctor specialities on `;`, trims whitespace/BOM, normalizes mobile to digits.
- Never inserts appointments.
- Runs automatically from the FastAPI lifespan and can be run manually:
  - `python -m app.seed` — create + seed if empty
  - `python -m app.seed --reset` — drop everything and reload the pack
  - `python -m app.seed --clear-appointments` — wipe appointments only (repeat demos)

**Run**
```powershell
# backend
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000     # /docs for the API

# frontend (second terminal)
cd frontend
npm install
npm run dev                                   # http://localhost:3000
```

`README.md` will document these steps, the rule order, the API map and a curl tour.

**Config env vars:** `CLINIC_TZ` (optional, default machine local), `CLINIC_NOW` (optional fixed clock for manual demos), `DATABASE_URL` (default `sqlite:///./netracare.db`).

---

## 9. Manual acceptance checklist (brief section 09)

"API" means forcing the same action through `/docs` or curl, proving the server refuses even when the UI does not offer it.

| # | Try this | Expected | How to demo |
|---|---|---|---|
| 1 | New consult, free OPD slot | Booked, 20 min | Patient books Rao in a Wed/Thu PM slot |
| 2 | Same doctor/time, another patient | 409 `DOUBLE_BOOKED` | Second browser/incognito |
| 3 | Rao Thursday morning | No AM slots; `SURGERY_SESSION` | Date picker → next Thursday; API force → 409 |
| 4 | Iyer on a Thursday | Empty + "not at the clinic on Thursdays" | Iyer card → Thursday |
| 5 | 13:00 / Sunday / holiday | `OUTSIDE_SESSION` / `CLINIC_CLOSED` / `HOLIDAY` | API + date picker; next Sunday; 12 Dec 2026 |
| 6 | New consult at 12:50 | `ENDS_AFTER_SESSION` | Not offered; API force → 409 |
| 7 | > 30 days ahead or past | `BEYOND_30_DAYS` / `IN_PAST` | Date input max + API |
| 8 | Khan + Glaucoma | `SPECIALITY_MISMATCH` | UI doesn't offer Glaucoma for Khan; API → 409 |
| 9 | Second Cataract booking | `ACTIVE_BOOKING_EXISTS` | Book one, try another (any doctor) |
| 10 | Follow-up never seen / different doctor | `NO_PREVIOUS_VISIT` / `FOLLOW_UP_DIFFERENT_DOCTOR` | R2 demo below |
| 11 | Patient cancels < 2 h before | `INSIDE_2_HOURS` with "Please contact Staff" | Book a slot under 2 h away today, then cancel |
| 12 | Staff cancels the same one | Cancelled | Staff view |
| 13 | Cancel, then rebook that slot as someone else | Booked | Rebook immediately |

**R1 check:** log in as Asha Verma / 9000000001 → all 5 doctors visible.
**R2 check (one-minute demo):** Asha books a Cataract **new** consult with Dr. Rao (today, future slot) → Dr. Rao marks it completed → Asha books a Cataract **follow-up** with Dr. Rao (allowed) → tries Dr. Iyer (409 `FOLLOW_UP_DIFFERENT_DOCTOR`).
**R3 check:** with Asha's token, `GET /api/appointments` returns only Asha's; `POST /api/appointments/{Rohan's id}/cancel` → 409 `NOT_YOUR_APPOINTMENT`.
**R4 check:** Rao next Thursday → PM slots only + surgery notice; book a slot, refetch → it is gone.
**R6 check:** all of section 03 works from the browser for all three roles, with refusals in plain words.

---

## 10. Build phases

1. **Scaffold + data** — backend package, config, DB, models, copy data pack, loader; verify R1 in `/docs`.
2. **Auth** — three logins, sessions, `get_actor`, `require_role`.
3. **Rules engine** — `rules.py` with booking, cancel, complete, slots; sanity-check the tricky cases (overlap, 12:50, 30 days, follow-up) before wiring the UI.
4. **Endpoints** — routers, error shape, role scoping; full `/docs` smoke run.
5. **Next.js foundation** — app scaffold, API client, auth context, login screen, layout/styles.
6. **Patient screen** — doctors, slots, booking, my appointments, cancels, follow-up hints.
7. **Staff screen** — day/doctor table, walk-in booking, cancels.
8. **Doctor screen** — own day, patient names, complete.
9. **Verification** — run all 13 manual checks and the R1–R4 checks; fix; write README.

**Definition of done**
- Every row in section 9 passes, including forced-API refusals.
- Zero booking paths outside `rules.py`.
- A patient cannot read or cancel another patient's appointment with a direct API call.
- The app starts from a clean clone with two commands (backend + frontend) and seeds itself.
- README explains the data model, rule order, and how to run/reset.
- All names, numbers and histories remain the synthetic data pack only.

---

## 11. Risks and how the plan handles them

| Risk | Mitigation |
|---|---|
| Frontend and backend disagree about a slot | Slot generation and booking share the same rule helpers; booking re-checks |
| Double booking under simultaneous requests | Serialized booking transaction + partial unique index backstop; single-worker demo setup documented |
| Timezone/clock confusion during evaluation | Default to machine local; `CLINIC_TZ` / `CLINIC_NOW` overrides; one clock source throughout |
| SQLite date/time comparison quirks | Canonical ISO storage; combine into Python `datetime` for all comparisons |
| 2-hour cancel test is hard to stage | Same-day future slots make it easy; `--clear-appointments` resets repeat demos |
| Follow-up demo blocked with no completed visit | Doctor can complete any of their booked visits immediately |
| Next.js rewrite/CORS confusion | Browser uses relative `/api` via Next rewrite; CORS still allows `localhost:3000` |
| Scope creep into later iterations | Explicit out-of-scope list below |

---

## 12. Out of scope (unchanged from the brief)

Doctor leave, rescheduling, Staff approval queue, adding holidays / editing schedules, week calendar, Docker, AI features, real authentication, SMS/notifications, automated tests.

---

## 13. Approval

Confirmed: **Next.js**, **manual checks only**, **no D11/D12**, **doctor completion anytime**.

Reply "build it" and I will implement the phases above, starting with the backend and data loader.
