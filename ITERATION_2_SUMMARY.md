# NetraCare Iteration 2 — Completion Report

All three LangChain features are implemented, integrated into the existing Iteration 1 application, and verified with simulated checks, real Gemini checks, and a headless-Chrome UI run. Servers are stopped and the project database is intact.

---

## 1. Implementation summary

| Area | Result |
|---|---|
| Iteration 1 preserved | Existing auth, rules, endpoints, login flows, slot logic, follow-up logic and UI remain in place. `A001` is intact. |
| Data Pack 2 | 27 completed visits (`V001`–`V027`), 25 profiles, 35 labelled reason samples imported/loaded. Re-import is idempotent. |
| Fact of the Day | LangChain chain with prompt/output guards and safe fallback; exact backend caveat always appended. Patient card displays it with **Refresh** passing the current fact. |
| Red-flag safety check | Every booking reason is checked before clinic rules. Red flags always create a persisted urgent case, set `urgent` on successful bookings, and return the exact emergency message on both success and refusal. LLM failure refuses booking with the exact failure message. |
| Urgent cases | Staff-only list and mark-seen endpoints. Staff UI shows an unseen panel at the top with red styling; unseen cases are removed by **Mark seen**. Staff and assigned doctors see the Urgent tag and reason. |
| Doctor completion | `POST /api/appointments/{id}/complete` requires a non-empty trimmed `doctor_note`. Notes appear in patient history and feed future AI summaries. |
| Doctor AI summary | Doctor-only endpoint with existing-authorization checks, full completed-visit history newest first, exact UI label and fallback text. |
| LLM architecture | Exactly three chains, all in `backend/app/services/llm.py`, built as `prompt \| chat model \| output parser`, each created per call with timeout handling. No agents, memory, or RAG. |

Exact constants live only in `llm.py`: `EMERGENCY_MESSAGE`, `LLM_FAILURE_MESSAGE`, `FACT_CAVEAT`, `SUMMARY_LABEL`, `SUMMARY_FALLBACK`.

---

## 2. Project structure

```text
NetraCare/
├─ README.md                       # updated for Iteration 2
├─ DATA_FLOW.md                    # finished end-to-end data-flow guide
├─ ITERATION_2_SUMMARY.md          # this report
├─ .env.example                    # blank key template
├─ .env                            # local config (gitignored; real key present)
├─ backend/
│  ├─ requirements.txt
│  ├─ data/                        # Data Pack 1 + 2
│  │  ├─ past_visits.csv
│  │  ├─ patient_profiles.csv
│  │  ├─ reason_samples.csv
│  │  └─ DATA_PACK_02_README.md
│  └─ app/
│     ├─ services/
│     │  ├─ llm.py                 # all three chains + prompts + validators
│     │  └─ appointment_service.py # safety-check order + urgent-case commit
│     ├─ routers/
│     │  ├─ urgent_cases.py        # new
│     │  ├─ appointments.py        # booking/complete updates
│     │  ├─ patients.py            # Fact endpoint
│     │  └─ doctors.py             # summary endpoint
│     ├─ models.py                 # new columns + UrgentCase
│     ├─ schemas.py
│     ├─ serializers.py
│     ├─ seed.py                   # migration + idempotent imports
│     ├─ errors.py                 # extra error fields
│     ├─ rules.py
│     └─ main.py
└─ frontend/
   ├─ app/
   │  ├─ page.tsx                  # login page updated to Iteration 2
   │  ├─ globals.css               # Iteration 2 styles
   │  ├─ patient/page.tsx          # Fact card, reason, alerts, notes
   │  ├─ staff/page.tsx            # urgent panel, reasons, tags
   │  └─ doctor/page.tsx           # note modal, summary + history panel
   ├─ components/EmergencyAlert.tsx
   └─ lib/{api.ts,types.ts}
```

---

## 3. Dependencies added

Installed in `backend/.venv` and pinned in `backend/requirements.txt`:

```text
langchain==1.7.1
langchain-core==1.9.7
langchain-google-genai==4.6.1
langchain-openai==1.8.11
python-dotenv==1.2.4
```

`python-dotenv` loads the project-root `.env` without overriding existing environment variables.

---

## 4. Environment variables

Configured in root `.env`; blank-key template in `.env.example`; `.env` is in `.gitignore`.

| Variable | Purpose |
|---|---|
| `LLM_PROVIDER` | `google` (Gemini) or `openai` |
| `LLM_MODEL` | Active model; current value `gemini-3.5-flash-lite` |
| `GOOGLE_API_KEY` | Gemini key; real value set locally in `.env`, blank in `.env.example` |
| `OPENAI_API_KEY` | Used only when provider is `openai`; blank |
| `LLM_TIMEOUT_SECONDS` | Per-chain timeout, current value `20` |
| `DATABASE_URL` | Existing optional SQLite override |
| `CLINIC_NOW` | Existing optional clock override |

`gemini-2.5-flash` returned a 404 retired-model error for the configured key, so the working current model was selected.

---

## 5. API changes

### New endpoints

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/fact-of-the-day?previous_fact=` | Patient only | One fact ≤2 sentences plus exact caveat; safe fallback, never blank/error |
| `GET` | `/api/urgent-cases?include_seen=true` | Staff only | Unseen urgent cases newest first; `include_seen` returns resolved cases too |
| `POST` | `/api/urgent-cases/{id}/seen` | Staff only | Marks case seen and records `seen_at` / `seen_by` |
| `GET` | `/api/doctor/patients/{id}/summary?appointment_id=` | Doctor with an appointment for that patient | AI summary, label, fallback flag, full completed history |

### Changed endpoints

| Method | Path | Changes |
|---|---|---|
| `POST` | `/api/appointments` | `reason` required, 1–300 chars after trimming. Red-flag attempts add `urgent`, `emergency_message`, `category`, and `urgent_case_id` on success or refusal. |
| `POST` | `/api/appointments/{id}/complete` | Requires JSON body `{ "doctor_note": "..." }`; non-empty after trimming. |
| `GET` | `/api/appointments`, `GET /api/appointments/{id}` | Return `reason`, `doctor_note`, `urgent`; `emergency_message` appears on the booking response for urgent cases. |

Role checks remain `403 ROLE_NOT_ALLOWED`; summary authorization failure is `403 NOT_YOUR_PATIENT`. New validation codes include `LLM_UNAVAILABLE` (503), `NOTE_REQUIRED` (422), and `NOTE_TOO_LONG` (422).

---

## 6. Phase-by-phase work

### Phase 1 — Data Pack 2, schema, migration, seeding

**Changed files:** `backend/data/*`, `backend/app/models.py`, `schemas.py`, `serializers.py`, `seed.py`.

- Added appointment fields `reason`, `doctor_note`, `urgent`; patient fields `general_health`, `allergies`; new `UrgentCase` table.
- Added a forward-only SQLite migration that adds missing columns/tables without deleting existing rows.
- Imported all 27 past visits with preserved IDs, 25 profiles and lookup data; re-running seed does not duplicate visits.
- **Verified:** 27 `V…` visits, 25 patients, profiles for P01–P25, existing `A001` preserved.

### Phase 2 — LLM service

**Changed files:** `backend/app/services/llm.py`, `backend/app/services/__init__.py`, root `.env`, `.env.example`, `backend/requirements.txt`.

- Three chains: `_build_fact_chain`, `_build_red_flag_chain`, `_build_summary_chain`.
- `RedFlagResult` uses `Literal` categories plus validators: `red_flag=true` cannot be `none`; `red_flag=false` must be `none`; `why` is one line, 1–300 chars.
- `_invoke_chain` enforces a hard deadline (`LLM_TIMEOUT_SECONDS + 2`), with SDK timeout and zero retries.
- Fact prompt plus `_valid_fact` reject >2 sentences, >320 chars, and advice/diagnosis/treatment/product/reader-directed wording.
- Prompt-only inputs for summary: age from birth year, general health, allergies, selected reason, completed visits. Patient name, ID, mobile, appointment IDs, doctor IDs do not enter the prompt.
- **Error checks verified:** missing key, invalid schema, timeout and API failure become `LLMUnavailable`; Fact falls back; summary returns fallback text; booking fails closed with zero writes.

### Phase 3 — Backend integration

**Changed files:** `backend/app/services/appointment_service.py`, `backend/app/routers/{appointments,patients,doctors,urgent_cases}.py`, `backend/app/rules.py`, `backend/app/errors.py`, `backend/app/main.py`, `schemas.py`, `serializers.py`.

- Booking order: Pydantic reason validation → `check_red_flags(reason)` → red-flag path resolves patient and commits urgent case → `rules.book()` → clinic rules.
- Urgent-case commit is independent of the later booking transaction, so clinic refusal or later rollback cannot erase it.
- Successful red-flag booking stores `urgent=true`; refused red-flag bookings return the original rule error code/message **plus** emergency metadata and retain the urgent case.
- Red-flag LLM failure returns `503 LLM_UNAVAILABLE` and writes nothing.
- Staff summary/urgent endpoints enforce role and clinic authorization. `appointment_id` must belong to the requesting doctor and patient.
- Completion trims and requires the note; failed completion changes nothing.
- **Verified:** Dr. Rao Thursday morning red flag → `409 SURGERY_SESSION` + exact emergency message + retained urgent case; non-red refusals have no emergency extras; cross-patient/cross-doctor summary access denied.

### Phase 4 — Frontend

**Changed files:** `frontend/lib/{api.ts,types.ts}`, `frontend/components/EmergencyAlert.tsx`, `frontend/app/{patient,staff,doctor}/page.tsx`, `frontend/app/{globals.css,page.tsx}`.

- **Patient:** Fact card with caveat and Refresh, required reason on booking, emergency alert, history with reasons, doctor notes and Urgent tags.
- **Staff:** Top unseen urgent-case panel with red styling, patient/reason/category/explanation/timestamp, **Mark seen** removal, reason column and Urgent tags, emergency alerts on red-flag bookings and refusals.
- **Doctor:** Urgent tag and reason on schedule, completion modal requiring a note, AI summary panel with exact label and full history below, fallback label/text.
- **Late fixes from browser verification:** removed CSS uppercase transform from `.summary-label` so the exact required wording is displayed literally; updated the login page overline to “Iteration 2”.
- **Verified:** `npm run build` passes; headless Chrome check found no uncaught page errors.

### Phase 5 — Documentation and final verification

**Changed files:** `README.md`, `DATA_FLOW.md`.

- `README.md` rewritten for Iteration 2: setup, env vars, logins, role capabilities, clinic/safety order, AI features, API map, data pack, structure, test results, reset, troubleshooting, limitations.
- `DATA_FLOW.md` completed through all sections: architecture, migration/seeding, tables, request/response/error shapes, Fact/urgent/summary read flows, booking write flow with safety ordering, urgent-case commit behavior, completion note requirement, LLM service overview, status rules, visibility matrix, endpoint map, limits, change guide and trace recipe.

---

## 7. Test results

All automated scripts ran against isolated temporary SQLite databases; the project database was not mutated by them.

| Suite | Result | Notes |
|---|---|---|
| Backend compile check | Passed | `compileall` on `backend/app` |
| Frontend production build | Passed | Next.js 16.4.6 + TypeScript, all routes compiled |
| Simulated API acceptance | **150 passed, 0 failed** | No live key; orchestration paths patched; explicitly simulated for red-flag/summary paths |
| Live Gemini acceptance | **50 passed, 0 failed** | Real `gemini-3.5-flash-lite` via local `.env`; isolated DB |
| Live classifier sample test | **35/35 matched** | All 20 red-flag and 15 non-red samples from `reason_samples.csv`, including negations, gradual/chronic examples and paraphrase |
| Headless Chrome UI click-through | **36 passed, 0 failed** | Production Next server + FastAPI + isolated DB + real Gemini; no uncaught page errors |
| Proxy smoke | Passed | `/api/health` via ports 8000 and 3000; `/patient`, `/staff`, `/doctor` returned HTTP 200 |

Live checks confirmed:

- Fact initial + Refresh return distinct real LLM facts (`source: llm`) with the exact caveat.
- Asha’s 3 completed seeded visits (Dr. Shah Retina and Dr. Rao Cataract) are present; her Retina follow-up with Dr. Shah is accepted after a real non-red classification.
- Red flag + Dr. Rao Thursday morning returns `409 SURGERY_SESSION` with the exact emergency message and keeps the urgent case for Staff.
- Successful red-flag booking returns `201`, `urgent=true`, exact emergency message, and is tagged for Staff and the assigned doctor.
- P05 blank-note completion is refused, then succeeds with a note; the note is visible to the patient.
- Real summaries for P03, P15 and P20: P03 has three visits newest first and attributes notes to the recording doctors; P15 uses `V023`; P20 returns `No previous visits on record.`.
- Summary/fact role restrictions return `403` directly.
- Temporarily removing the key yields Fact fallback, summary fallback with full history, and `503` booking refusal with no appointment created.

Evidence paths in the temp directory:

- `C:\Users\saiki\AppData\Local\Temp\opencode\netracare_acceptance.py`
- `C:\Users\saiki\AppData\Local\Temp\opencode\netracare_live_llm_checks.py`
- `C:\Users\saiki\AppData\Local\Temp\opencode\netracare_live_llm_final.log`
- `C:\Users\saiki\AppData\Local\Temp\opencode\e2e\ui_smoke.js`
- `C:\Users\saiki\AppData\Local\Temp\opencode\e2e\ui_smoke_final.log`
- Screenshots: `patient_fact.png`, `staff_urgent_success.png`, `staff_urgent_refusal.png`, `doctor_schedule_completed.png`, `doctor_summary_p03.png`, `patient_p02_completed.png`

Project DB final state:

```text
appointments total: 28   (27 seeded V001–V027 + A001)
A001: P01, booked, urgent=0, reason='' (legacy Iteration 1 row)
urgent cases: 0
patients: 25
```

---

## 8. Remaining notes and known limitations

1. **Legacy `A001`** has a blank reason because it predates Iteration 2; new bookings always require a reason.
2. **Free-tier rate limits** can slow bulk LLM tests; spacing calls avoids 429s. Model output is inherently variable, and Gemini warns that `temperature` is ignored for `gemini-3.5-flash-lite`; Pydantic validation still enforces red-flag structure.
3. **Timeout behavior:** the request returns promptly after the hard timeout, but the underlying SDK worker thread may finish in the background.
4. **No clinical validation:** the red-flag prompt and schema were tested against the supplied labelled samples only.
5. **No git repository** existed during the build, so no commits/branches were created then. `.env` holds a real local key and is excluded by `.gitignore`; do not commit it.
6. **Browser verification** was performed with headless Chrome at desktop viewport; a manual mobile/visual polish pass was not performed.
7. Background servers on ports 3000 and 8000 were stopped after testing.

---

*Generated for Iteration 2. See `README.md` for setup/run instructions and `DATA_FLOW.md` for request/data flows.*
