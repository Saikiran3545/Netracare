"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Logo } from "@/components/Header";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ApiError, api } from "@/lib/api";
import { roleHome, useAuth } from "@/lib/auth";
import type { Doctor } from "@/lib/types";

type Tab = "patient" | "doctor" | "staff";

const TAB_LABEL: Record<Tab, string> = {
  patient: "Patient",
  doctor: "Doctor",
  staff: "Staff",
};

export default function LoginPage() {
  const router = useRouter();
  const { auth, ready, signIn } = useAuth();

  const [tab, setTab] = useState<Tab>("patient");
  const [mobile, setMobile] = useState("");
  const [name, setName] = useState("");
  const [doctorId, setDoctorId] = useState("");
  const [staffName, setStaffName] = useState("");
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorsFailed, setDoctorsFailed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (ready && auth) router.replace(roleHome(auth.role));
  }, [ready, auth, router]);

  useEffect(() => {
    api
      .doctors()
      .then((list) => {
        setDoctors(list);
        setDoctorsFailed(false);
      })
      .catch(() => setDoctorsFailed(true));
  }, []);

  if (!ready) {
    return (
      <div className="fullscreen-loading">
        <span className="spinner" />
        <span>Loading NetraCare...</span>
      </div>
    );
  }

  if (auth) {
    return (
      <div className="fullscreen-loading">
        <span className="spinner" />
        <span>Taking you to your dashboard...</span>
      </div>
    );
  }

  const switchTab = (next: Tab) => {
    setTab(next);
    setError("");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);

    try {
      if (tab === "patient") {
        const digits = mobile.replace(/\D/g, "");
        if (digits.length !== 10) throw new Error("Enter a 10-digit mobile number.");
        if (!name.trim()) throw new Error("Please enter your name.");
        const data = await api.loginPatient(digits, name.trim());
        signIn(data);
        router.replace(roleHome(data.role));
        return;
      }

      if (tab === "doctor") {
        if (!doctorId) throw new Error("Pick your name from the list.");
        const data = await api.loginDoctor(doctorId);
        signIn(data);
        router.replace(roleHome(data.role));
        return;
      }

      if (!staffName.trim()) throw new Error("Please enter your name.");
      const data = await api.loginStaff(staffName.trim());
      signIn(data);
      router.replace(roleHome(data.role));
    } catch (err) {
      if (err instanceof ApiError) setError(err.message);
      else if (err instanceof Error) setError(err.message);
      else setError("Could not sign in. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="theme-toggle-corner">
        <ThemeToggle />
      </div>
      <section className="login-hero">
        <div className="login-brand">
          <Logo />
          <strong>NetraCare</strong>
        </div>

        <span className="login-overline">Fictional eye clinic · Iteration 2</span>

        <h1 className="login-title">Clear appointments. Calm clinic.</h1>

        <p className="login-sub">
          Book, change or cancel eye clinic visits. Every slot is checked by the clinic server
          against the weekly schedule, holidays and visit rules.
        </p>

        <div className="eye-chart" aria-hidden="true">
          <div className="eye-chart-row">N</div>
          <div className="eye-chart-row">E T</div>
          <div className="eye-chart-row">R A C</div>
          <div className="eye-chart-row">A R E</div>
        </div>

        <ul className="login-points">
          <li>
            <span className="point-dot">P</span>
            <span>
              <b>Patients</b> see doctors, free slots, a daily eye fact and only their own
              appointments.
            </span>
          </li>
          <li>
            <span className="point-dot">S</span>
            <span>
              <b>Staff</b> see the whole day, triage urgent cases, book walk-ins and can cancel
              inside two hours.
            </span>
          </li>
          <li>
            <span className="point-dot">D</span>
            <span>
              <b>Doctors</b> see their own day list, save notes when completing a visit and open an
              AI patient summary.
            </span>
          </li>
        </ul>
      </section>

      <section className="login-card">
        <div>
          <h2>Sign in</h2>
          <p className="muted">No passwords. Pick your role to continue.</p>
        </div>

        <div className="tabs" role="tablist" aria-label="Choose your role">
          {(Object.keys(TAB_LABEL) as Tab[]).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`tab${tab === key ? " tab-active" : ""}`}
              onClick={() => switchTab(key)}
            >
              {TAB_LABEL[key]}
            </button>
          ))}
        </div>

        <form className="form" onSubmit={submit}>
          {tab === "patient" ? (
            <>
              <div className="field">
                <label htmlFor="patient-mobile">Mobile number</label>
                <input
                  id="patient-mobile"
                  className="input"
                  inputMode="numeric"
                  autoComplete="tel"
                  placeholder="9000000001"
                  value={mobile}
                  onChange={(event) => setMobile(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="patient-name">Your name</label>
                <input
                  id="patient-name"
                  className="input"
                  autoComplete="name"
                  placeholder="Asha Verma"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
                <span className="hint">
                  A mobile number we do not know creates a new patient record.
                </span>
              </div>
            </>
          ) : null}

          {tab === "doctor" ? (
            <div className="field">
              <label htmlFor="doctor-select">Your name</label>
              <select
                id="doctor-select"
                className="select"
                value={doctorId}
                onChange={(event) => setDoctorId(event.target.value)}
              >
                <option value="">Select a doctor...</option>
                {doctors.map((doctor) => (
                  <option key={doctor.doctor_id} value={doctor.doctor_id}>
                    {doctor.name}
                  </option>
                ))}
              </select>
              {doctorsFailed ? (
                <span className="hint">
                  Could not load doctors. Check that the API is running on port 8000.
                </span>
              ) : (
                <span className="hint">{doctors.length} doctors loaded from the data pack.</span>
              )}
            </div>
          ) : null}

          {tab === "staff" ? (
            <div className="field">
              <label htmlFor="staff-name">Your name</label>
              <input
                id="staff-name"
                className="input"
                autoComplete="name"
                placeholder="e.g. Front Desk"
                value={staffName}
                onChange={(event) => setStaffName(event.target.value)}
              />
              <span className="hint">Staff logins are name-only in this iteration.</span>
            </div>
          ) : null}

          {error ? (
            <div className="form-error" role="alert">
              {error}
            </div>
          ) : null}

          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? "Signing in..." : `Sign in as ${TAB_LABEL[tab].toLowerCase()}`}
          </button>
        </form>

        {tab === "patient" ? (
          <div className="demo-box">
            <span>Synthetic data-pack patient for a quick try</span>
            <div className="demo-row">
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setMobile("9000000001");
                  setName("Asha Verma");
                }}
              >
                Asha Verma · 9000000001
              </button>
            </div>
          </div>
        ) : null}

        {tab === "doctor" && doctors.length > 0 ? (
          <div className="demo-box">
            <span>Synthetic data-pack doctors</span>
            <div className="demo-row">
              {doctors.slice(0, 3).map((doctor) => (
                <button
                  key={doctor.doctor_id}
                  type="button"
                  className="link-button"
                  onClick={() => setDoctorId(doctor.doctor_id)}
                >
                  {doctor.name}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
