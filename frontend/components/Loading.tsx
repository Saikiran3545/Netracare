export function Loading({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="loading-row" role="status">
      <span className="spinner" />
      <span>{label}</span>
    </div>
  );
}
