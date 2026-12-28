"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Banner, type BannerState } from "@/components/Banner";
import { EmergencyAlert } from "@/components/EmergencyAlert";
import { Loading } from "@/components/Loading";
import { Shell } from "@/components/Shell";
import { SlotPicker } from "@/components/SlotPicker";
import { StatusPill } from "@/components/StatusPill";
import { ApiError, api } from "@/lib/api";
import { RequireRole, useAuth } from "@/lib/auth";
import {
  addDaysISO,
  formatDateLong,
  formatDateOnly,
  formatDateShort,
  formatTime,
  todayISO,
  visitTypeLabel,
} from "@/lib/format";
import type {
  Appointment,
  Doctor,
  FollowUpOption,
  SlotsResponse,
  VisitType,
} from "@/lib/types";

const FACT_CAVEAT = "General information, not medical advice";
const FALLBACK_FACT =
  "The eyes work with the brain to turn light into the pictures we see.";

export default function PatientPage() {
  return (
    <RequireRole role="patient">
      <PatientHome />
    </RequireRole>
  );
}

function PatientHome() {
  const { auth } = useAuth();

  const [today, setToday] = useState("");
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorsLoading, setDoctorsLoading] = useState(true);
  const [doctorId, setDoctorId] = useState("");
  const [speciality, setSpeciality] = useState("");
  const [visitType, setVisitType] = useState<VisitType>("new");
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<SlotsResponse | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsVersion, setSlotsVersion] = useState(0);
  const [selectedSlot, setSelectedSlot] = useState("");
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(true);
  const [followUps, setFollowUps] = useState<FollowUpOption[]>([]);
  const [banner, setBanner] = useState<BannerState>(null);
  const [emergency, setEmergency] = useState<string | null>(null);
  const [booking, setBooking] = useState(false);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [fact, setFact] = useState(FALLBACK_FACT);
  const [factCaveat, setFactCaveat] = useState(FACT_CAVEAT);
  const [factLoading, setFactLoading] = useState(false);

  const selectedDoctor = useMemo(
    () => doctors.find((doctor) => doctor.doctor_id === doctorId) ?? null,
    [doctors, doctorId],
  );

  useEffect(() => {
    const start = todayISO();
    setToday(start);
    setDate(start);
  }, []);

  useEffect(() => {
    let alive = true;
    api
      .doctors()
      .then((list) => {
        if (!alive) return;
        setDoctors(list);
        setDoctorsLoading(false);
        if (list.length > 0) setDoctorId((current) => current || list[0].doctor_id);
      })
      .catch((error) => {
        if (!alive) return;
        setDoctorsLoading(false);
        setBanner({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Could not load the doctor list.",
        });
      });
    return () => {
      alive = false;
    };
  }, []);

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
    if (!doctorId || !date) {
      setSlots(null);
      return;
    }
    let alive = true;
    setSlotsLoading(true);
    setSelectedSlot("");
    api
      .slots(doctorId, date, visitType)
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
  }, [doctorId, date, visitType, slotsVersion]);

  const loadAppointments = useCallback(async () => {
    setAppointmentsLoading(true);
    try {
      setAppointments(await api.appointments());
    } catch (error) {
      setBanner({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not load your appointments.",
      });
    } finally {
      setAppointmentsLoading(false);
    }
  }, []);

  const loadFollowUps = useCallback(async () => {
    try {
      setFollowUps(await api.followUps());
    } catch {
      // A follow-up hint is a convenience; failures should not block the page.
    }
  }, []);

  useEffect(() => {
    void loadAppointments();
    void loadFollowUps();
  }, [loadAppointments, loadFollowUps]);

  const loadFact = useCallback(async (previousFact?: string) => {
    setFactLoading(true);
    try {
      const data = await api.factOfTheDay(previousFact);
      setFact(data.fact);
      setFactCaveat(data.caveat);
    } catch {
      // The card must never be blank, even if the request itself fails.
      setFact(
        previousFact && previousFact !== FALLBACK_FACT
          ? FALLBACK_FACT
          : "The eyes blink automatically to help keep their surface moist and comfortable.",
      );
      setFactCaveat(FACT_CAVEAT);
    } finally {
      setFactLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFact();
  }, [loadFact]);

  const sortedAppointments = useMemo(() => {
    return [...appointments].sort((a, b) => {
      const rank = (item: Appointment) => (item.status === "booked" ? 0 : 1);
      const difference = rank(a) - rank(b);
      if (difference !== 0) return difference;
      const keyA = `${a.date}T${a.start_time}`;
      const keyB = `${b.date}T${b.start_time}`;
      return a.status === "booked" ? keyA.localeCompare(keyB) : keyB.localeCompare(keyA);
    });
  }, [appointments]);

  const upcomingCount = appointments.filter((item) => item.status === "booked").length;
  const completedCount = appointments.filter((item) => item.status === "completed").length;

  const showRefusal = (error: unknown, fallback: string) => {
    setBanner({
      kind: "error",
      message: error instanceof Error ? error.message : fallback,
      code: error instanceof ApiError ? error.reasonCode : undefined,
    });
  };

  const handleBook = async () => {
    if (!selectedDoctor || !speciality || !date || !selectedSlot) return;
    if (!reason.trim()) {
      setBanner({
        kind: "error",
        message: "Please enter a reason for your visit (up to 300 characters).",
      });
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
        date,
        start_time: selectedSlot,
        reason: reason.trim(),
      });
      setEmergency(appointment.emergency_message ?? null);
      setBanner({
        kind: "success",
        message: `Booked ${appointment.speciality} with ${appointment.doctor_name} on ${formatDateLong(
          appointment.date,
        )} at ${formatTime(appointment.start_time)}.`,
      });
      setSelectedSlot("");
      setReason("");
      setSlotsVersion((value) => value + 1);
      await Promise.all([loadAppointments(), loadFollowUps()]);
    } catch (error) {
      if (error instanceof ApiError && error.reasonCode === "DOUBLE_BOOKED") {
        setSlotsVersion((value) => value + 1);
      }
      if (error instanceof ApiError && error.emergencyMessage) {
        setEmergency(error.emergencyMessage);
      }
      showRefusal(error, "Could not book that appointment.");
    } finally {
      setBooking(false);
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
      setSlotsVersion((value) => value + 1);
      await loadAppointments();
    } catch (error) {
      showRefusal(error, "Could not cancel that appointment.");
    }
  };

  const useFollowUpOption = (option: FollowUpOption) => {
    setVisitType("follow_up");
    setDoctorId(option.doctor_id);
    setSpeciality(option.speciality);
    setSelectedSlot("");
    document.getElementById("book-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const firstName = auth?.user.name.split(" ")[0] ?? "there";

  return (
    <Shell
      eyebrow="Patient portal"
      title={`Hello, ${firstName}.`}
      subtitle="Find a doctor, choose a free slot, and keep track of your own visits."
    >
      <EmergencyAlert message={emergency} onDismiss={() => setEmergency(null)} />
      <Banner value={banner} onDismiss={() => setBanner(null)} />

      <div className="stat-grid">
        <div className="stat">
          <span className="stat-value">{upcomingCount}</span>
          <span className="stat-label">Upcoming appointments</span>
        </div>
        <div className="stat">
          <span className="stat-value">{completedCount}</span>
          <span className="stat-label">Completed visits</span>
        </div>
        <div className="stat">
          <span className="stat-value">{followUps.length}</span>
          <span className="stat-label">Follow-ups ready</span>
        </div>
      </div>

      <div className="dashboard-grid">
        <div className="stack">
          <section className="card">
            <div className="card-head">
              <div>
                <h2 className="card-title">Doctors &amp; specialities</h2>
                <p className="card-sub">Five doctors from the clinic data pack.</p>
              </div>
            </div>
            <div className="card-body">
              {doctorsLoading ? (
                <Loading label="Loading doctors..." />
              ) : (
                <div className="doctor-grid">
                  {doctors.map((doctor) => (
                    <button
                      type="button"
                      key={doctor.doctor_id}
                      className={`doctor-card${
                        doctor.doctor_id === doctorId ? " doctor-card-active" : ""
                      }`}
                      onClick={() => {
                        setDoctorId(doctor.doctor_id);
                        document
                          .getElementById("book-panel")
                          ?.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}
                    >
                      <span className="doctor-name">{doctor.name}</span>
                      <span className="spec-list">
                        {doctor.specialities.map((item) => (
                          <span className="spec-chip" key={item}>
                            {item}
                          </span>
                        ))}
                      </span>
                      <span className="doctor-meta">
                        <span>{doctor.doctor_id}</span>
                        <span aria-hidden="true">Choose →</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="card" id="book-panel">
            <div className="card-head">
              <div>
                <h2 className="card-title">Book a visit</h2>
                <p className="card-sub">Free slots come straight from the clinic schedule.</p>
              </div>
            </div>
            <div className="card-body">
              <div className="booking-steps">
                <div className="step">
                  <div className="step-head">
                    <span className="step-num">1</span>
                    <span className="step-label">Visit type</span>
                  </div>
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

                <div className="step">
                  <div className="step-head">
                    <span className="step-num">2</span>
                    <span className="step-label">Doctor and speciality</span>
                  </div>
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="booking-doctor">Doctor</label>
                      <select
                        id="booking-doctor"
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
                      <label htmlFor="booking-speciality">Speciality</label>
                      <select
                        id="booking-speciality"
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
                  {visitType === "follow_up" ? (
                    <span className="hint">
                      Follow-ups must be with the doctor who completed your last visit in that
                      speciality.
                    </span>
                  ) : null}
                </div>

                <div className="step">
                  <div className="step-head">
                    <span className="step-num">3</span>
                    <span className="step-label">Date and time</span>
                  </div>
                  <div className="field">
                    <label htmlFor="booking-date">Date</label>
                    <input
                      id="booking-date"
                      type="date"
                      className="input"
                      min={today || undefined}
                      max={today ? addDaysISO(today, 30) : undefined}
                      value={date}
                      onChange={(event) => {
                        setDate(event.target.value);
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
                </div>

                <div className="step">
                  <div className="step-head">
                    <span className="step-num">4</span>
                    <span className="step-label">Reason for your visit</span>
                  </div>
                  <div className="field">
                    <label htmlFor="booking-reason">What brings you in?</label>
                    <textarea
                      id="booking-reason"
                      className="input textarea"
                      rows={3}
                      required
                      maxLength={300}
                      placeholder="Describe your eye symptoms or reason for the visit."
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                    />
                    <span className="hint">
                      {reason.trim().length}/300 characters. This is shared with clinic staff and
                      your assigned doctor only.
                    </span>
                  </div>
                </div>
              </div>

              <div className="confirm-bar">
                <div className="confirm-summary">
                  {selectedSlot && selectedDoctor ? (
                    <>
                      <strong>
                        {selectedDoctor.name} · {formatTime(selectedSlot)}
                      </strong>
                      <span>
                        {speciality} · {visitTypeLabel(visitType)} · {formatDateLong(date)}
                      </span>
                    </>
                  ) : (
                    <>
                      <strong>Pick a time to continue</strong>
                      <span>The server checks every rule again when you confirm.</span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!selectedSlot || !speciality || !reason.trim() || booking}
                  onClick={handleBook}
                >
                  {booking ? "Booking..." : "Confirm booking"}
                </button>
              </div>
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="card fact-card">
            <div className="card-head">
              <div>
                <h2 className="card-title">Fact of the Day</h2>
                <p className="card-sub">A little general eye-health knowledge for today.</p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void loadFact(fact)}
                disabled={factLoading}
              >
                {factLoading ? "Refreshing..." : "Refresh"}
              </button>
            </div>
            <div className="card-body">
              <p className="fact-text">{fact}</p>
              <p className="fact-caveat">{factCaveat}</p>
            </div>
          </section>

          {followUps.length > 0 ? (
            <section className="card">
              <div className="card-head">
                <div>
                  <h2 className="card-title">Follow-up ready</h2>
                  <p className="card-sub">Completed visits unlock a follow-up with the same doctor.</p>
                </div>
              </div>
              <div className="card-body">
                <div className="followup-list">
                  {followUps.map((option) => (
                    <div
                      className="followup-item"
                      key={`${option.speciality}-${option.doctor_id}`}
                    >
                      <div className="followup-main">
                        <strong>{option.speciality}</strong>
                        <span>
                          Last visit {formatDateOnly(option.last_date)} with {option.doctor_name}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => useFollowUpOption(option)}
                      >
                        Book follow-up
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          ) : null}

          <section className="card">
            <div className="card-head">
              <div>
                <h2 className="card-title">My appointments</h2>
                <p className="card-sub">Only your own bookings are shown.</p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  void loadAppointments();
                  void loadFollowUps();
                }}
              >
                Refresh
              </button>
            </div>
            <div className="card-body">
              {appointmentsLoading ? (
                <Loading label="Loading your appointments..." />
              ) : sortedAppointments.length === 0 ? (
                <div className="empty-state">
                  <strong>No appointments yet</strong>
                  <span>Pick a doctor and a free slot to book your first visit.</span>
                </div>
              ) : (
                <div className="appt-list">
                  {sortedAppointments.map((appointment) => (
                    <div className="appt-row" key={appointment.appointment_id}>
                      <div className="appt-main">
                        <span className="appt-time">
                          {formatDateShort(appointment.date)} · {formatTime(appointment.start_time)}
                          –{formatTime(appointment.end_time)}
                        </span>
                        <span className="appt-title">
                          {appointment.doctor_name} · {appointment.speciality}
                        </span>
                        <span className="appt-meta">
                          {visitTypeLabel(appointment.visit_type)} · {appointment.appointment_id}
                        </span>
                        {appointment.reason ? (
                          <span className="appt-reason">
                            <strong>Reason:</strong> {appointment.reason}
                          </span>
                        ) : null}
                        {appointment.status === "completed" && appointment.doctor_note ? (
                          <div className="note-box">
                            <span className="note-label">Doctor&apos;s note</span>
                            <p>{appointment.doctor_note}</p>
                          </div>
                        ) : null}
                      </div>
                      <div className="appt-actions">
                        {appointment.urgent ? <span className="urgent-tag">Urgent</span> : null}
                        <StatusPill status={appointment.status} />
                        {appointment.status === "booked" ? (
                          cancelId === appointment.appointment_id ? (
                            <div className="inline-confirm">
                              <span>Cancel?</span>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => void handleCancel(appointment.appointment_id)}
                              >
                                Yes, cancel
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
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </Shell>
  );
}
