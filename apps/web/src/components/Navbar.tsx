"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

export function Navbar({ userEmail }: { userEmail?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <header className="sticky top-0 z-20 border-b border-orange-100 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-bold text-gray-900">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#fc8019] text-sm font-extrabold text-white">
            TG
          </span>
          <span className="text-lg tracking-tight">Twiggy Genie</span>
        </Link>

        <nav className="flex items-center gap-2 sm:gap-4">
          {userEmail ? (
            <>
              <Link
                href="/"
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  pathname === "/"
                    ? "bg-orange-100 text-orange-800"
                    : "text-gray-700 hover:bg-orange-50 hover:text-orange-700"
                }`}
              >
                Chat
              </Link>
              <Link
                href="/profile"
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  pathname === "/profile"
                    ? "bg-orange-100 text-orange-800"
                    : "text-gray-700 hover:bg-orange-50 hover:text-orange-700"
                }`}
              >
                Profile
              </Link>
              <span className="hidden text-xs text-gray-500 sm:inline">{userEmail}</span>
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-gray-700 transition hover:border-orange-300 hover:text-orange-700 disabled:opacity-60"
              >
                {loggingOut ? "Signing out..." : "Log out"}
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-orange-50 hover:text-orange-700"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="rounded-lg bg-[#fc8019] px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a]"
              >
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
