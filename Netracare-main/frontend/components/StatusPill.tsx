import type { AppointmentStatus } from "@/lib/types";

const LABELS: Record<AppointmentStatus, string> = {
  booked: "Booked",
  completed: "Completed",
  cancelled: "Cancelled",
};

export function StatusPill({ status }: { status: AppointmentStatus }) {
  return <span className={`status status-${status}`}>{LABELS[status] ?? status}</span>;
}
