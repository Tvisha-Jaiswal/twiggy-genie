export function WakingUpNotice({ visible }: { visible: boolean }) {
  if (!visible) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-900"
    >
      <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-orange-200 border-t-orange-600" />
      <span>Waking up the server, this can take up to a minute</span>
    </div>
  );
}
