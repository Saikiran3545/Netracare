"use client";

import { formatTime } from "@/lib/format";
import type { SlotsResponse } from "@/lib/types";

import { Loading } from "./Loading";

interface SlotPickerProps {
  data: SlotsResponse | null;
  loading: boolean;
  selected: string;
  onSelect: (slot: string) => void;
}

function SlotGroup({
  label,
  slots,
  selected,
  onSelect,
}: {
  label: string;
  slots: string[];
  selected: string;
  onSelect: (slot: string) => void;
}) {
  if (slots.length === 0) return null;
  return (
    <div className="slot-group">
      <span className="slot-label">{label}</span>
      <div className="slot-grid">
        {slots.map((slot) => (
          <button
            key={slot}
            type="button"
            className={`slot${selected === slot ? " slot-selected" : ""}`}
            aria-pressed={selected === slot}
            onClick={() => onSelect(slot)}
          >
            {formatTime(slot)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SlotPicker({ data, loading, selected, onSelect }: SlotPickerProps) {
  if (loading) return <Loading label="Finding free slots..." />;
  if (!data) {
    return <p className="muted small">Choose a doctor and date to see free times.</p>;
  }

  const morning = data.slots.filter((slot) => slot < "13:00");
  const afternoon = data.slots.filter((slot) => slot >= "13:00");

  return (
    <div
      className="slot-area"
      data-date={data.date}
      data-doctor={data.doctor_id}
      data-visit-type={data.visit_type}
    >
      {data.notices.map((notice, index) => (
        <div className="notice" key={`${notice.reason_code}-${index}`}>
          <span className="notice-mark" aria-hidden="true">
            i
          </span>
          <div>
            <p>{notice.message}</p>
            <span className="reason-code">{notice.reason_code}</span>
          </div>
        </div>
      ))}

      {data.slots.length === 0 ? (
        <div className="empty-slots">
          <strong>
            No free {data.visit_type === "new" ? "consultation" : "follow-up"} slots here.
          </strong>
          <span>Try another date or doctor. The server will re-check every booking.</span>
        </div>
      ) : (
        <>
          <SlotGroup
            label="Morning · 9 AM to 1 PM"
            slots={morning}
            selected={selected}
            onSelect={onSelect}
          />
          <SlotGroup
            label="Afternoon · 2 PM to 6 PM"
            slots={afternoon}
            selected={selected}
            onSelect={onSelect}
          />
        </>
      )}

      <p className="slot-hint">
        {data.duration_minutes} minutes per appointment · start times on 10-minute marks
      </p>
    </div>
  );
}
