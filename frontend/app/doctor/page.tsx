"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Banner, type BannerState } from "@/components/Banner";
import { Loading } from "@/components/Loading";
import { Shell } from "@/components/Shell";
import { StatusPill } from "@/components/StatusPill";
import { api } from "@/lib/api";
import { RequireRole, useAuth } from "@/lib/auth";
import {
  addDaysISO,
  formatDateLong,
  formatDateOnly,
  formatTime,
  todayISO,
  visitTypeLabel,
} from "@/lib/format";
import type { Appointment, DoctorSummary } from "@/lib/types";

const SUMMARY_LABEL = "AI summary of recorded notes. Check the notes below.";
const SUMMARY_FALLBACK = "Summary unavailable. See the notes below.";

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

  const [completeTarget, setCompleteTarget] = useState<Appointment | null>(null);
  const [completeNote, setCompleteNote] = useState("");
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);

  const [summaryTarget, setSummaryTarget] = useState<Appointment | null>(null);
  const [summary, setSummary] = useState<DoctorSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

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

  const loadSummary = useCallback(async (appointment: Appointment) => {
    setSummaryTarget(appointment);
    setSummary(null);
    setSummaryError(null);
    setSummaryLoading(true);
    try {
      const data = await api.patientSummary(
        appointment.patient_id,
        appointment.appointment_id,
      );
      setSummary(data);
    } catch (error) {
      setSummaryError(
        error instanceof Error ? error.message : "Could not load the patient summary.",
      );
    } finally {
      setSummaryLoading(false);
    }
  }, []);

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

  const openComplete = (appointment: Appointment) => {
    setCompleteTarget(appointment);
    setCompleteNote("");
    setCompleteError(null);
  };

  const closeComplete = () => {
    if (completing) return;
    setCompleteTarget(null);
    setCompleteNote("");
    setCompleteError(null);
  };

  const handleComplete = async () => {
    if (!completeTarget) return;
    const note = completeNote.trim();
    if (!note) {
      setCompleteError("Please enter a doctor note before completing the visit.");
      return;
    }
    setCompleting(true);
    setCompleteError(null);
    setBanner(null);
    try {
      await api.complete(completeTarget.appointment_id, note);
      setBanner({
        kind: "success",
        message: `Visit completed and note saved. ${completeTarget.patient_name} can now book a ${completeTarget.speciality} follow-up with you.`,
      });
      const patientId = completeTarget.patient_id;
      setCompleteTarget(null);
      setCompleteNote("");
      await loadAppointments();
      if (summaryTarget && summaryTarget.patient_id === patientId) {
        await loadSummary(summaryTarget);
      }
    } catch (error) {
      setCompleteError(
        error instanceof Error ? error.message : "Could not complete that visit.",
      );
    } finally {
      setCompleting(false);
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
        <table className="data-table doctor-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Patient</th>
              <th>Reason</th>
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
                  <div className="table-reason">
                    {appointment.reason || "—"}
                    {appointment.urgent ? (
                      <span className="urgent-tag urgent-tag-block">Urgent</span>
                    ) : null}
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
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void loadSummary(appointment)}
                      disabled={summaryLoading}
                    >
                      Patient summary
                    </button>
                    {appointment.can_complete ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => openComplete(appointment)}
                      >
                        Complete visit
                      </button>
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
      subtitle="Only your own appointments appear here. Read each reason, open the patient summary, and save a note when you complete a visit."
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
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void loadAppointments()}
        >
          Refresh
        </button>
      </div>

      <div className="stack">
        {summaryTarget ? (
          <section className="card summary-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">
                  Patient summary · {summary?.patient_name ?? summaryTarget.patient_name}
                </h2>
                <p className="card-sub">
                  {summaryTarget.patient_id} · opened from appointment{" "}
                  {summaryTarget.appointment_id}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setSummaryTarget(null);
                  setSummary(null);
                  setSummaryError(null);
                }}
              >
                Close
              </button>
            </div>
            <div className="card-body">
              {summaryLoading ? (
                <Loading label="Reading recorded notes and preparing the summary..." />
              ) : summary ? (
                <>
                  <div className="summary-meta">
                    <span>
                      <strong>Today&apos;s reason:</strong>{" "}
                      {summary.appointment_reason || summaryTarget.reason || "Not recorded"}
                    </span>
                    {summaryTarget.urgent ? (
                      <span className="urgent-tag">Urgent</span>
                    ) : null}
                  </div>
                  <div className="summary-block">
                    <p className="summary-label">{summary.summary_label}</p>
                    <p className="summary-text">{summary.summary}</p>
                  </div>
                  <div className="history-block">
                    <h3 className="history-title">Past visit history</h3>
                    {summary.visits.length === 0 ? (
                      <p className="history-empty">No completed visits on record.</p>
                    ) : (
                      <div className="history-list">
                        {summary.visits.map((visit) => (
                          <article className="history-item" key={visit.appointment_id}>
                            <div className="history-head">
                              <strong>
                                {formatDateOnly(visit.date)} · {visit.doctor_name}
                              </strong>
                              <span className="history-speciality">{visit.speciality}</span>
                            </div>
                            <p className="history-note">
                              {visit.doctor_note || "No note recorded."}
                            </p>
                            <span className="history-id">{visit.appointment_id}</span>
                          </article>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="summary-block">
                    <p className="summary-label">{SUMMARY_LABEL}</p>
                    <p className="summary-text">{SUMMARY_FALLBACK}</p>
                  </div>
                  {summaryError ? <p className="form-error">{summaryError}</p> : null}
                </>
              )}
            </div>
          </section>
        ) : null}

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

      {completeTarget ? (
        <div className="modal-backdrop">
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="complete-visit-title"
          >
            <div className="modal-head">
              <div>
                <h2 className="card-title" id="complete-visit-title">
                  Complete visit
                </h2>
                <p className="card-sub">
                  {completeTarget.patient_name} · {completeTarget.speciality} ·{" "}
                  {formatDateLong(completeTarget.date)} at {formatTime(completeTarget.start_time)}
                </p>
              </div>
              <button
                type="button"
                className="banner-close"
                onClick={closeComplete}
                aria-label="Close complete visit dialog"
                disabled={completing}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="modal-reason">
                <span className="note-label">Patient&apos;s reason</span>
                <p>{completeTarget.reason || "Not recorded"}</p>
              </div>
              <div className="field">
                <label htmlFor="doctor-note">Doctor note (required)</label>
                <textarea
                  id="doctor-note"
                  className="input textarea"
                  rows={6}
                  required
                  maxLength={5000}
                  autoFocus
                  placeholder="Record findings, assessment and plan for this visit."
                  value={completeNote}
                  onChange={(event) => setCompleteNote(event.target.value)}
                />
                <span className="hint">
                  {completeNote.trim().length}/5000 characters. This note appears in the patient&apos;s
                  visit history and in future AI summaries.
                </span>
              </div>
              {completeError ? <p className="form-error">{completeError}</p> : null}
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={closeComplete}
                  disabled={completing}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleComplete()}
                  disabled={completing || !completeNote.trim()}
                >
                  {completing ? "Saving note..." : "Save note & complete"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </Shell>
  );
}
