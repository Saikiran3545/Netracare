export type Role = "patient" | "doctor" | "staff";
export type VisitType = "new" | "follow_up";
export type AppointmentStatus = "booked" | "cancelled" | "completed";

export interface User {
  role: Role;
  name: string;
  patient_id?: string | null;
  doctor_id?: string | null;
  staff_name?: string | null;
  mobile?: string | null;
  year_of_birth?: number | null;
}

export interface AuthState {
  token: string;
  role: Role;
  user: User;
}

export type LoginResponse = AuthState;

export interface Doctor {
  doctor_id: string;
  name: string;
  specialities: string[];
}

export interface Notice {
  reason_code: string;
  message: string;
  session?: string | null;
}

export interface SlotsResponse {
  doctor_id: string;
  date: string;
  visit_type: VisitType;
  duration_minutes: number;
  slots: string[];
  notices: Notice[];
}

export interface Appointment {
  appointment_id: string;
  date: string;
  start_time: string;
  end_time: string;
  doctor_id: string;
  doctor_name: string;
  patient_id: string;
  patient_name: string;
  patient_mobile?: string | null;
  speciality: string;
  visit_type: VisitType;
  status: AppointmentStatus;
  reason: string;
  doctor_note?: string | null;
  urgent: boolean;
  can_cancel: boolean;
  can_complete: boolean;
  emergency_message?: string | null;
}

export interface UrgentCase {
  id: number;
  patient_id: string;
  patient_name: string;
  reason: string;
  category: string;
  explanation: string;
  created_at: string;
  seen_at?: string | null;
  seen_by?: string | null;
}

export interface FactOfTheDay {
  fact: string;
  caveat: string;
  source: "llm" | "fallback";
}

export interface SummaryVisit {
  appointment_id: string;
  date: string;
  doctor_id: string;
  doctor_name: string;
  speciality: string;
  doctor_note?: string | null;
}

export interface DoctorSummary {
  patient_id: string;
  patient_name: string;
  appointment_id?: string | null;
  appointment_reason?: string | null;
  summary_label: string;
  summary: string;
  fallback: boolean;
  visits: SummaryVisit[];
}

export interface FollowUpOption {
  speciality: string;
  doctor_id: string;
  doctor_name: string;
  last_date: string;
  last_start_time: string;
}

export interface PatientLookup {
  patient_id: string;
  name: string;
  mobile: string;
  year_of_birth?: number | null;
}

export interface BookPayload {
  doctor_id: string;
  speciality: string;
  visit_type: VisitType;
  date: string;
  start_time: string;
  reason: string;
  patient_id?: string | null;
  patient_name?: string | null;
  patient_mobile?: string | null;
}
