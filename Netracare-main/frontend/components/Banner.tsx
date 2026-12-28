"use client";

export type BannerState =
  | { kind: "error"; message: string; code?: string }
  | { kind: "success"; message: string; code?: string }
  | null;

export function Banner({
  value,
  onDismiss,
}: {
  value: BannerState;
  onDismiss?: () => void;
}) {
  if (!value) return null;

  return (
    <div
      className={`banner banner-${value.kind}`}
      role={value.kind === "error" ? "alert" : "status"}
    >
      <span className="banner-mark" aria-hidden="true">
        {value.kind === "error" ? "!" : "✓"}
      </span>
      <div className="banner-body">
        <p>{value.message}</p>
        {value.code ? <span className="reason-code">{value.code}</span> : null}
      </div>
      {onDismiss ? (
        <button type="button" className="banner-close" onClick={onDismiss} aria-label="Dismiss message">
          ×
        </button>
      ) : null}
    </div>
  );
}
