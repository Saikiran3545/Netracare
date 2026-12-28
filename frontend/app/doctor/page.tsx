"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Banner, type BannerState } from "@/components/Banner";
import { Loading } from "@/components/Loading";
import { Shell } from "@/components/Shell";
import { StatusPill } from "@/components/StatusPill";
import { ApiError, api } from "@/lib/api";
import { RequireRole, useAuth } from "@/lib/auth";
import {
  addDaysISO,
  formatDateLong,
  formatTime,
  todayISO,
  visitTypeLabel,
} from "@/lib/format";
import type { Appointment } from "@/lib/types";

export default function DoctorPage() {
  return (
    <RequireRole role="doctor">
      <DoctorHome />
    </RequireRole>
  );
}

function DoctorHome() {
  const { auth } = useAuth();
  const [today, setToday] = useState("");
  const [date, setDate] = useState("");
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<BannerState>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  useEffect(() => {
    const start = todayISO();
    setToday(start);
    setDate(start);
  }, []);

  const loadAppointments = useCallback(async () => {
    if (!date) return;
    setLoading(true);
    try {
      setAppointments(await api.appointments({ date }));
    } catch (error) {
      setBanner({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not load your schedule.",
      });
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    void loadAppointments();
  }, [loadAppointments]);

  const morning = useMemo(
    () => appointments.filter((item) => item.start_time < "13:00"),
    [appointments],
  );
  const afternoon = useMemo(
    () => appointments.filter((item) => item.start_time >= "13:00"),
    [appointments],
  );

  const bookedCount = appointments.filter((item) => item.status === "booked").length;
  const completedCount = appointments.filter((item) => item.status === "completed").length;

  const handleComplete = async (appointment: Appointment) => {
    setConfirmId(null);
    setBanner(null);
    try {
      await api.complete(appointment.appointment_id);
      setBanner({
        kind: "success",
        message: `Visit completed. ${appointment.patient_name} can now book a ${appointment.speciality} follow-up with you.`,
      });
      await loadAppointments();
    } catch (error) {
      setBanner({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not complete that visit.",
        code: error instanceof ApiError ? error.reasonCode : undefined,
      });
    }
  };

  const renderTable = (rows: Appointment[], sessionLabel: string) => {
    if (rows.length === 0) {
      return (
        <div className="empty-state">
          <strong>No appointments in the {sessionLabel}</strong>
          <span>This session is clear.</span>
        </div>
      );
    }
    return (
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Patient</th>
              <th>Visit</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((appointment) => (
              <tr key={appointment.appointment_id}>
                <td className="table-time">
                  {formatTime(appointment.start_time)}
                  <br />
                  <span className="muted small">{formatTime(appointment.end_time)}</span>
                </td>
                <td>
                  <div className="table-patient">
                    <strong>{appointment.patient_name}</strong>
                    <span>{appointment.appointment_id}</span>
                  </div>
                </td>
                <td>
                  <div className="table-patient">
                    <strong>{appointment.speciality}</strong>
                    <span>{visitTypeLabel(appointment.visit_type)}</span>
                  </div>
                </td>
                <td>
                  <StatusPill status={appointment.status} />
                </td>
                <td>
                  <div className="table-actions">
                    {appointment.can_complete ? (
                      confirmId === appointment.appointment_id ? (
                        <div className="inline-confirm">
                          <span>Completed?</span>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void handleComplete(appointment)}
                          >
                            Yes
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setConfirmId(null)}
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setConfirmId(appointment.appointment_id)}
                        >
                          Mark completed
                        </button>
                      )
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const doctorName = auth?.user.name ?? "Doctor";

  return (
    <Shell
      eyebrow="Doctor schedule"
      title={`Your clinic day, ${doctorName.replace(/^Dr\.?\s*/i, "Dr. ")}.`}
      subtitle="Only your own appointments appear here. Mark a visit completed once the patient has been seen."
    >
      <Banner value={banner} onDismiss={() => setBanner(null)} />

      <div className="stat-grid">
        <div className="stat">
          <span className="stat-value">{appointments.length}</span>
          <span className="stat-label">Appointments on this day</span>
        </div>
        <div className="stat">
          <span className="stat-value">{bookedCount}</span>
          <span className="stat-label">Still booked</span>
        </div>
        <div className="stat">
          <span className="stat-value">{completedCount}</span>
          <span className="stat-label">Completed</span>
        </div>
      </div>

      <div className="filterbar" style={{ marginBottom: 18 }}>
        <div className="field">
          <label className="field-label" htmlFor="doctor-date">
            Day
          </label>
          <div className="date-nav">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setDate((current) => addDaysISO(current, -1))}
              aria-label="Previous day"
            >
              ←
            </button>
            <input
              id="doctor-date"
              type="date"
              className="input"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setDate((current) => addDaysISO(current, 1))}
              aria-label="Next day"
            >
              →
            </button>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setDate(today || todayISO())}
        >
          Today
        </button>
        <span className="spacer" />
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadAppointments()}>
          Refresh
        </button>
      </div>

      <div className="stack">
        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">{date ? formatDateLong(date) : "Schedule"}</h2>
              <p className="card-sub">Morning · 9 AM to 1 PM</p>
            </div>
          </div>
          <div className="card-body">
            {loading ? <Loading label="Loading your morning..." /> : renderTable(morning, "morning")}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Afternoon</h2>
              <p className="card-sub">2 PM to 6 PM</p>
            </div>
          </div>
          <div className="card-body">
            {loading ? (
              <Loading label="Loading your afternoon..." />
            ) : (
              renderTable(afternoon, "afternoon")
            )}
          </div>
        </section>

        <div className="card">
          <div className="card-body">
            <p className="card-note">
              <strong>How follow-ups work:</strong> when you mark a visit completed, that patient
              can book a follow-up in the same speciality with you — and only with you — until
              another doctor completes a visit for them in that speciality.
            </p>
          </div>
        </div>
      </div>
    </Shell>
  );
}
