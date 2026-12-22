import Link from "next/link";

export function AddressRequiredBanner({ showProfileLink = true }: { showProfileLink?: boolean }) {
  return (
    <div
      role="alert"
      className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          A delivery address is required before ordering. Please add your address to place orders.
        </p>
        {showProfileLink ? (
          <Link
            href="/profile"
            className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700"
          >
            Add address
          </Link>
        ) : null}
      </div>
    </div>
  );
}
