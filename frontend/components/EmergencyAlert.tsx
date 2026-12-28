"use client";

export function EmergencyAlert({
  message,
  onDismiss,
}: {
  message: string | null;
  onDismiss?: () => void;
}) {
  if (!message) return null;

  return (
    <div className="emergency-alert" role="alert">
      <span className="emergency-alert-mark" aria-hidden="true">
        !
      </span>
      <p>{message}</p>
      {onDismiss ? (
        <button
          type="button"
          className="emergency-alert-close"
          onClick={onDismiss}
          aria-label="Dismiss emergency message"
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
