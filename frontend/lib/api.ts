import type {
  Appointment,
  BookPayload,
  Doctor,
  DoctorSummary,
  FactOfTheDay,
  FollowUpOption,
  LoginResponse,
  PatientLookup,
  SlotsResponse,
  UrgentCase,
  User,
} from "./types";

const TOKEN_KEY = "netracare.token";

export class ApiError extends Error {
  status: number;
  reasonCode?: string;
  emergencyMessage?: string;
  category?: string;
  urgentCaseId?: number;

  constructor(
    status: number,
    message: string,
    reasonCode?: string,
    extra: { emergencyMessage?: string; category?: string; urgentCaseId?: number } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.reasonCode = reasonCode;
    this.emergencyMessage = extra.emergencyMessage;
    this.category = extra.category;
    this.urgentCaseId = extra.urgentCaseId;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function storeToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function readToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const token = readToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`/api${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: "no-store",
  });

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    const body = data as
      | {
          message?: string;
          reason_code?: string;
          emergency_message?: string;
          category?: string;
          urgent_case_id?: number;
          detail?: { message?: string; reason_code?: string } | string;
        }
      | null;
    const message =
      body?.message ??
      (body && typeof body.detail === "object" ? body.detail?.message : undefined) ??
      (typeof body?.detail === "string" ? body.detail : undefined) ??
      "Something went wrong. Please try again.";
    const reasonCode =
      body?.reason_code ??
      (body && typeof body.detail === "object" ? body.detail?.reason_code : undefined);

    if (response.status === 401 && unauthorizedHandler) unauthorizedHandler();
    throw new ApiError(response.status, message, reasonCode, {
      emergencyMessage: body?.emergency_message,
      category: body?.category,
      urgentCaseId: body?.urgent_case_id,
    });
  }

  return data as T;
}

export const api = {
  doctors: () => request<Doctor[]>("/doctors"),

  loginPatient: (mobile: string, name: string) =>
    request<LoginResponse>("/login/patient", { method: "POST", body: { mobile, name } }),

  loginDoctor: (doctorId: string) =>
    request<LoginResponse>("/login/doctor", { method: "POST", body: { doctor_id: doctorId } }),

  loginStaff: (name: string) =>
    request<LoginResponse>("/login/staff", { method: "POST", body: { name } }),

  me: () => request<User>("/me"),

  logout: () => request<{ message: string }>("/logout", { method: "POST" }),

  slots: (doctorId: string, date: string, visitType: string) =>
    request<SlotsResponse>(
      `/slots?doctor_id=${encodeURIComponent(doctorId)}&date=${encodeURIComponent(date)}&visit_type=${visitType}`,
    ),

  appointments: (params: { date?: string; status?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.date) search.set("date", params.date);
    if (params.status) search.set("status", params.status);
    const suffix = search.toString() ? `?${search.toString()}` : "";
    return request<Appointment[]>(`/appointments${suffix}`);
  },

  book: (payload: BookPayload) =>
    request<Appointment>("/appointments", { method: "POST", body: payload }),

  cancel: (appointmentId: string) =>
    request<Appointment>(`/appointments/${encodeURIComponent(appointmentId)}/cancel`, {
      method: "POST",
    }),

  complete: (appointmentId: string, doctorNote: string) =>
    request<Appointment>(`/appointments/${encodeURIComponent(appointmentId)}/complete`, {
      method: "POST",
      body: { doctor_note: doctorNote },
    }),

  followUps: () => request<FollowUpOption[]>("/me/follow-up-options"),

  lookupPatient: (mobile: string) =>
    request<PatientLookup>(`/patients/lookup?mobile=${encodeURIComponent(mobile)}`),

  urgentCases: () => request<UrgentCase[]>("/urgent-cases"),

  markUrgentCaseSeen: (caseId: number) =>
    request<UrgentCase>(`/urgent-cases/${caseId}/seen`, { method: "POST" }),

  factOfTheDay: (previousFact?: string) =>
    request<FactOfTheDay>(
      previousFact
        ? `/fact-of-the-day?previous_fact=${encodeURIComponent(previousFact)}`
        : "/fact-of-the-day",
    ),

  patientSummary: (patientId: string, appointmentId?: string) => {
    const query = appointmentId
      ? `?appointment_id=${encodeURIComponent(appointmentId)}`
      : "";
    return request<DoctorSummary>(
      `/doctor/patients/${encodeURIComponent(patientId)}/summary${query}`,
    );
  },
};
