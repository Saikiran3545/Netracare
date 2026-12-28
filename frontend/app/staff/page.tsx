"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Banner, type BannerState } from "@/components/Banner";
import { EmergencyAlert } from "@/components/EmergencyAlert";
import { Loading } from "@/components/Loading";
import { Shell } from "@/components/Shell";
import { SlotPicker } from "@/components/SlotPicker";
import { StatusPill } from "@/components/StatusPill";
import { ApiError, api } from "@/lib/api";
import { RequireRole } from "@/lib/auth";
import {
  addDaysISO,
  formatDateLong,
  formatDateShort,
  formatTime,
  todayISO,
  visitTypeLabel,
} from "@/lib/format";
import type { Appointment, Doctor, SlotsResponse, UrgentCase, VisitType } from "@/lib/types";

function formatTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function StaffPage() {
  return (
    <RequireRole role="staff">
      <StaffHome />
    </RequireRole>
  );
}

function StaffHome() {
  const [today, setToday] = useState("");
  const [date, setDate] = useState("");
  const [doctorFilter, setDoctorFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [doctors, setDoctors] = useState<Doctor[]>([]);

  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(true);
  const [banner, setBanner] = useState<BannerState>(null);
  const [emergency, setEmergency] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [urgentCases, setUrgentCases] = useState<UrgentCase[]>([]);
  const [urgentLoading, setUrgentLoading] = useState(true);
  const [markingCaseId, setMarkingCaseId] = useState<number | null>(null);
  const [reason, setReason] = useState("");

  const [bookDate, setBookDate] = useState("");
  const [visitType, setVisitType] = useState<VisitType>("new");
  const [doctorId, setDoctorId] = useState("");
  const [speciality, setSpeciality] = useState("");
  const [slots, setSlots] = useState<SlotsResponse | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsVersion, setSlotsVersion] = useState(0);
  const [selectedSlot, setSelectedSlot] = useState("");
  const [booking, setBooking] = useState(false);

  const [patientMobile, setPatientMobile] = useState("");
  const [patientName, setPatientName] = useState("");
  const [patientId, setPatientId] = useState("");
  const [lookingUp, setLookingUp] = useState(false);
  const [lookup, setLookup] = useState<{ text: string; tone: "muted" | "ok" | "error" } | null>(
    null,
  );

  const selectedDoctor = useMemo(
    () => doctors.find((item) => item.doctor_id === doctorId) ?? null,
    [doctors, doctorId],
  );

  useEffect(() => {
    const start = todayISO();
    setToday(start);
    setDate(start);
    setBookDate(start);
  }, []);

  useEffect(() => {
    let alive = true;
    api
      .doctors()
      .then((list) => {
        if (!alive) return;
        setDoctors(list);
        if (list.length > 0) setDoctorId((current) => current || list[0].doctor_id);
      })
      .catch((error) => {
        if (!alive) return;
        setBanner({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not load doctors.",
        });
      });
    return () => {
      alive = false;
    };
  }, []);

  const loadUrgentCases = useCallback(async () => {
    setUrgentLoading(true);
    try {
      setUrgentCases(await api.urgentCases());
    } catch (error) {
      setBanner({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not load urgent cases.",
      });
    } finally {
      setUrgentLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUrgentCases();
  }, [loadUrgentCases]);

  const loadAppointments = useCallback(async () => {
    if (!date) return;
    setAppointmentsLoading(true);
    try {
      setAppointments(
        await api.appointments({
          date,
          status: statusFilter || undefined,
        }),
      );
    } catch (error) {
      setBanner({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not load appointments.",
      });
    } finally {
      setAppointmentsLoading(false);
    }
  }, [date, statusFilter]);

  useEffect(() => {
    void loadAppointments();
  }, [loadAppointments]);

  useEffect(() => {
    const doctor = doctors.find((item) => item.doctor_id === doctorId);
    if (!doctor) {
      setSpeciality("");
      return;
    }
    setSpeciality((current) =>
      current && doctor.specialities.some((item) => item.toLowerCase() === current.toLowerCase())
        ? current
        : (doctor.specialities[0] ?? ""),
    );
  }, [doctorId, doctors]);

  useEffect(() => {
    if (!doctorId || !bookDate) {
      setSlots(null);
      return;
    }
    let alive = true;
    setSlotsLoading(true);
    setSelectedSlot("");
    api
      .slots(doctorId, bookDate, visitType)
      .then((data) => {
        if (alive) setSlots(data);
      })
      .catch((error) => {
        if (!alive) return;
        setSlots(null);
        setBanner({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not load free slots.",
        });
      })
      .finally(() => {
        if (alive) setSlotsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [doctorId, bookDate, visitType, slotsVersion]);

  const visibleAppointments = useMemo(() => {
    if (!doctorFilter) return appointments;
    return appointments.filter((item) => item.doctor_id === doctorFilter);
  }, [appointments, doctorFilter]);

  const bookedCount = visibleAppointments.filter((item) => item.status === "booked").length;
  const cancelledCount = visibleAppointments.filter((item) => item.status === "cancelled").length;
  const completedCount = visibleAppointments.filter((item) => item.status === "completed").length;

  const showRefusal = (error: unknown, fallback: string) => {
    setBanner({
      kind: "error",
      message: error instanceof Error ? error.message : fallback,
      code: error instanceof ApiError ? error.reasonCode : undefined,
    });
  };

  const handleLookup = async () => {
    const digits = patientMobile.replace(/\D/g, "");
    if (digits.length !== 10) {
      setLookup({ text: "Enter a 10-digit mobile number to look up a patient.", tone: "error" });
      return;
    }
    setLookingUp(true);
    try {
      const patient = await api.lookupPatient(digits);
      setPatientId(patient.patient_id);
      setPatientName(patient.name);
      setLookup({ text: `Found ${patient.name} (${patient.patient_id}).`, tone: "ok" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setPatientId("");
        setLookup({
          text: "New patient. Enter a name and the booking will register them.",
          tone: "muted",
        });
      } else {
        setLookup({
          text: error instanceof Error ? error.message : "Lookup failed.",
          tone: "error",
        });
      }
    } finally {
      setLookingUp(false);
    }
  };

  const handleBook = async () => {
    if (!selectedDoctor || !speciality || !bookDate || !selectedSlot) return;
    if (!reason.trim()) {
      setBanner({
        kind: "error",
        message: "Enter the patient's reason for the visit (up to 300 characters).",
      });
      return;
    }
    const digits = patientMobile.replace(/\D/g, "");
    if (!patientId && digits.length !== 10) {
      setBanner({
        kind: "error",
        message: "Enter the patient's 10-digit mobile number (or look them up first).",
      });
      return;
    }
    if (!patientId && !patientName.trim()) {
      setBanner({ kind: "error", message: "Enter the patient's name for a walk-in booking." });
      return;
    }

    setBooking(true);
    setBanner(null);
    setEmergency(null);
    try {
      const appointment = await api.book({
        doctor_id: selectedDoctor.doctor_id,
        speciality,
        visit_type: visitType,
        date: bookDate,
        start_time: selectedSlot,
        reason: reason.trim(),
        patient_id: patientId || undefined,
        patient_name: patientId ? undefined : patientName.trim(),
        patient_mobile: patientId ? undefined : digits,
      });
      setEmergency(appointment.emergency_message ?? null);
      setBanner({
        kind: "success",
        message: `Booked ${appointment.patient_name} with ${appointment.doctor_name} on ${formatDateLong(
          appointment.date,
        )} at ${formatTime(appointment.start_time)}.`,
      });
      setSelectedSlot("");
      setReason("");
      setSlotsVersion((value) => value + 1);
      await loadUrgentCases();
      if (appointment.date === date) {
        await loadAppointments();
      } else {
        setDate(appointment.date);
      }
    } catch (error) {
      if (error instanceof ApiError && error.reasonCode === "DOUBLE_BOOKED") {
        setSlotsVersion((value) => value + 1);
      }
      if (error instanceof ApiError && error.emergencyMessage) {
        setEmergency(error.emergencyMessage);
        await loadUrgentCases();
      }
      showRefusal(error, "Could not book that appointment.");
    } finally {
      setBooking(false);
    }
  };

  const handleMarkSeen = async (caseId: number) => {
    setMarkingCaseId(caseId);
    setBanner(null);
    try {
      await api.markUrgentCaseSeen(caseId);
      setUrgentCases((current) => current.filter((item) => item.id !== caseId));
    } catch (error) {
      setBanner({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not mark that case seen.",
      });
    } finally {
      setMarkingCaseId(null);
    }
  };

  const handleCancel = async (appointmentId: string) => {
    setCancelId(null);
    setBanner(null);
    try {
      await api.cancel(appointmentId);
      setBanner({
        kind: "success",
        message: "Appointment cancelled. The slot is free for someone else now.",
      });
      await loadAppointments();
      setSlotsVersion((value) => value + 1);
    } catch (error) {
      showRefusal(error, "Could not cancel that appointment.");
    }
  };

  return (
    <Shell
      eyebrow="Staff desk"
      title="The clinic day at a glance."
      subtitle="See every appointment by day and doctor, book for any patient, and step in when a patient cannot cancel."
    >
      <EmergencyAlert message={emergency} onDismiss={() => setEmergency(null)} />
      <Banner value={banner} onDismiss={() => setBanner(null)} />

      <section className="urgent-panel" aria-label="Unseen urgent cases">
        <div className="urgent-panel-head">
          <div>
            <h2 className="urgent-panel-title">Urgent cases</h2>
            <p className="urgent-panel-sub">
              Red-flag reasons from bookings. Unseen cases stay here until a staff member marks
              them seen.
            </p>
          </div>
          <div className="urgent-panel-actions">
            <span className="urgent-count">{urgentCases.length} unseen</span>
            <button
              type="button"
              className="btn btn-sm urgent-refresh"
              onClick={() => void loadUrgentCases()}
              disabled={urgentLoading}
            >
              {urgentLoading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>
        {urgentLoading && urgentCases.length === 0 ? (
          <p className="urgent-empty">Loading urgent cases...</p>
        ) : urgentCases.length === 0 ? (
          <p className="urgent-empty">No unseen urgent cases.</p>
        ) : (
          <div className="urgent-list">
            {urgentCases.map((item) => (
              <article className="urgent-case" key={item.id}>
                <div className="urgent-case-head">
                  <div>
                    <strong>{item.patient_name}</strong>
                    <span className="urgent-case-id">{item.patient_id}</span>
                  </div>
                  <span className="urgent-tag urgent-tag-solid">{item.category}</span>
                </div>
                <p className="urgent-reason">{item.reason}</p>
                <p className="urgent-why">
                  <strong>Why flagged:</strong> {item.explanation}
                </p>
                <div className="urgent-case-foot">
                  <span className="urgent-time">{formatTimestamp(item.created_at)}</span>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => void handleMarkSeen(item.id)}
                    disabled={markingCaseId === item.id}
                  >
                    {markingCaseId === item.id ? "Marking..." : "Mark seen"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <div className="stat-grid">
        <div className="stat">
          <span className="stat-value">{visibleAppointments.length}</span>
          <span className="stat-label">Appointments shown</span>
        </div>
        <div className="stat">
          <span className="stat-value">{bookedCount}</span>
          <span className="stat-label">Booked</span>
        </div>
        <div className="stat">
          <span className="stat-value">{completedCount}</span>
          <span className="stat-label">Completed</span>
        </div>
        <div className="stat">
          <span className="stat-value">{cancelledCount}</span>
          <span className="stat-label">Cancelled</span>
        </div>
      </div>

      <div className="filterbar" style={{ marginBottom: 18 }}>
        <div className="field">
          <label className="field-label" htmlFor="staff-date">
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
              id="staff-date"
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

        <div className="field">
          <label className="field-label" htmlFor="staff-doctor">
            Doctor
          </label>
          <select
            id="staff-doctor"
            className="select"
            value={doctorFilter}
            onChange={(event) => setDoctorFilter(event.target.value)}
          >
            <option value="">All doctors</option>
            {doctors.map((doctor) => (
              <option key={doctor.doctor_id} value={doctor.doctor_id}>
                {doctor.name}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="staff-status">
            Status
          </label>
          <select
            id="staff-status"
            className="select"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            <option value="">All statuses</option>
            <option value="booked">Booked</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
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

      <div className="dashboard-grid">
        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">{date ? formatDateLong(date) : "Appointments"}</h2>
              <p className="card-sub">
                Every patient, every doctor. Staff can cancel at any time.
              </p>
            </div>
          </div>
          <div className="card-body">
            {appointmentsLoading ? (
              <Loading label="Loading the clinic day..." />
            ) : visibleAppointments.length === 0 ? (
              <div className="empty-state">
                <strong>No appointments here</strong>
                <span>Try another day, doctor or status filter.</span>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Patient</th>
                      <th>Doctor</th>
                      <th>Visit</th>
                      <th>Reason</th>
                      <th>Status</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleAppointments.map((appointment) => (
                      <tr key={appointment.appointment_id}>
                        <td className="table-time">
                          {formatTime(appointment.start_time)}
                          <br />
                          <span className="muted small">{formatDateShort(appointment.date)}</span>
                        </td>
                        <td>
                          <div className="table-patient">
                            <strong>{appointment.patient_name}</strong>
                            <span>{appointment.patient_mobile ?? appointment.patient_id}</span>
                          </div>
                        </td>
                        <td>
                          <div className="table-patient">
                            <strong>{appointment.doctor_name}</strong>
                            <span>{appointment.speciality}</span>
                          </div>
                        </td>
                        <td>
                          <div className="table-patient">
                            <strong>{visitTypeLabel(appointment.visit_type)}</strong>
                            <span>{appointment.appointment_id}</span>
                          </div>
                        </td>
                        <td>
                          <div className="table-reason">{appointment.reason || "—"}</div>
                        </td>
                        <td>
                          <div className="tag-row">
                            {appointment.urgent ? (
                              <span className="urgent-tag">Urgent</span>
                            ) : null}
                            <StatusPill status={appointment.status} />
                          </div>
                        </td>
                        <td>
                          <div className="table-actions">
                            {appointment.status === "booked" ? (
                              cancelId === appointment.appointment_id ? (
                                <div className="inline-confirm">
                                  <span>Cancel?</span>
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    onClick={() => void handleCancel(appointment.appointment_id)}
                                  >
                                    Yes
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => setCancelId(null)}
                                  >
                                    Keep
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => setCancelId(appointment.appointment_id)}
                                >
                                  Cancel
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
            )}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title">Book for a patient</h2>
              <p className="card-sub">Existing patient or a new walk-in.</p>
            </div>
          </div>
          <div className="card-body">
            <div className="field-row">
              <div className="field">
                <label htmlFor="walkin-mobile">Patient mobile</label>
                <input
                  id="walkin-mobile"
                  className="input"
                  inputMode="numeric"
                  placeholder="9000000001"
                  value={patientMobile}
                  onChange={(event) => {
                    setPatientMobile(event.target.value);
                    setPatientId("");
                    setLookup(null);
                  }}
                  onBlur={() => {
                    if (patientMobile.replace(/\D/g, "").length === 10) void handleLookup();
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="walkin-name">Patient name</label>
                <input
                  id="walkin-name"
                  className="input"
                  placeholder="Name for a walk-in"
                  value={patientName}
                  onChange={(event) => setPatientName(event.target.value)}
                />
              </div>
            </div>

            <div className="demo-row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void handleLookup()}
                disabled={lookingUp}
              >
                {lookingUp ? "Looking up..." : "Find patient"}
              </button>
              {patientId ? <span className="hint">Booking for {patientId}</span> : null}
            </div>
            {lookup ? (
              <span
                className={lookup.tone === "error" ? "form-error" : "hint"}
                style={lookup.tone === "ok" ? { color: "var(--ok)" } : undefined}
              >
                {lookup.text}
              </span>
            ) : (
              <span className="hint">
                A new mobile number registers a walk-in patient when you book.
              </span>
            )}

            <div className="step">
              <div className="segmented">
                <button
                  type="button"
                  className={`segment${visitType === "new" ? " segment-active" : ""}`}
                  onClick={() => {
                    setVisitType("new");
                    setSelectedSlot("");
                  }}
                >
                  New consultation
                  <small>20 minutes</small>
                </button>
                <button
                  type="button"
                  className={`segment${visitType === "follow_up" ? " segment-active" : ""}`}
                  onClick={() => {
                    setVisitType("follow_up");
                    setSelectedSlot("");
                  }}
                >
                  Follow-up
                  <small>10 minutes</small>
                </button>
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label htmlFor="walkin-doctor">Doctor</label>
                <select
                  id="walkin-doctor"
                  className="select"
                  value={doctorId}
                  onChange={(event) => {
                    setDoctorId(event.target.value);
                    setSelectedSlot("");
                  }}
                >
                  {doctors.map((doctor) => (
                    <option key={doctor.doctor_id} value={doctor.doctor_id}>
                      {doctor.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="walkin-speciality">Speciality</label>
                <select
                  id="walkin-speciality"
                  className="select"
                  value={speciality}
                  onChange={(event) => {
                    setSpeciality(event.target.value);
                    setSelectedSlot("");
                  }}
                  disabled={!selectedDoctor}
                >
                  {selectedDoctor?.specialities.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label htmlFor="walkin-date">Date</label>
              <input
                id="walkin-date"
                type="date"
                className="input"
                min={today || undefined}
                max={today ? addDaysISO(today, 30) : undefined}
                value={bookDate}
                onChange={(event) => {
                  setBookDate(event.target.value);
                  setSelectedSlot("");
                }}
              />
            </div>

            <SlotPicker
              data={slots}
              loading={slotsLoading}
              selected={selectedSlot}
              onSelect={setSelectedSlot}
            />

            <div className="field">
              <label htmlFor="walkin-reason">Reason for visit</label>
              <textarea
                id="walkin-reason"
                className="input textarea"
                rows={3}
                required
                maxLength={300}
                placeholder="What the patient says is the reason for the visit."
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
              <span className="hint">{reason.trim().length}/300 characters.</span>
            </div>

            <div className="confirm-bar">
              <div className="confirm-summary">
                {selectedSlot && selectedDoctor ? (
                  <>
                    <strong>
                      {selectedDoctor.name} · {formatTime(selectedSlot)}
                    </strong>
                    <span>
                      {speciality} · {visitTypeLabel(visitType)} · {formatDateLong(bookDate)}
                    </span>
                  </>
                ) : (
                  <>
                    <strong>Pick a time to book</strong>
                    <span>Staff bookings still pass every clinic rule.</span>
                  </>
                )}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!selectedSlot || !speciality || !reason.trim() || booking}
                onClick={() => void handleBook()}
              >
                {booking ? "Booking..." : "Book appointment"}
              </button>
            </div>
          </div>
        </section>
      </div>
    </Shell>
  );
}
