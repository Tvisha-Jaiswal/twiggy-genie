"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { clearAllChatHistory } from "@/lib/chat-storage";
import { useCart } from "./CartContext";

export function Navbar({
  userEmail,
  showCart = false,
}: {
  userEmail?: string;
  showCart?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  let itemCount = 0;
  let openDrawer: (() => void) | undefined;
  try {
    const cartCtx = useCart();
    itemCount = cartCtx.itemCount;
    openDrawer = cartCtx.openDrawer;
  } catch {
    // Public pages (/login, /signup) render Navbar without CartProvider.
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      clearAllChatHistory();
      await fetch("/api/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <header className="sticky top-0 z-20 border-b border-orange-100 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-bold text-gray-900">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#fc8019] text-sm font-extrabold text-white">
            TG
          </span>
          <span className="text-base tracking-tight sm:text-lg">Twiggy Genie</span>
        </Link>

        <nav className="flex items-center gap-1.5 sm:gap-3">
          {userEmail ? (
            <>
              <Link
                href="/"
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3 sm:text-sm ${
                  pathname === "/"
                    ? "bg-orange-100 text-orange-800"
                    : "text-gray-700 hover:bg-orange-50 hover:text-orange-700"
                }`}
              >
                Chat
              </Link>
              <Link
                href="/orders"
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3 sm:text-sm ${
                  pathname === "/orders"
                    ? "bg-orange-100 text-orange-800"
                    : "text-gray-700 hover:bg-orange-50 hover:text-orange-700"
                }`}
              >
                Orders
              </Link>
              <Link
                href="/profile"
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:px-3 sm:text-sm ${
                  pathname === "/profile"
                    ? "bg-orange-100 text-orange-800"
                    : "text-gray-700 hover:bg-orange-50 hover:text-orange-700"
                }`}
              >
                Profile
              </Link>
              {showCart && openDrawer ? (
                <button
                  type="button"
                  onClick={openDrawer}
                  aria-label={`Open cart (${itemCount} items)`}
                  className="relative inline-flex items-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1.5 text-xs font-semibold text-orange-800 transition hover:bg-orange-100 sm:text-sm"
                >
                  <span aria-hidden="true">🛒</span>
                  <span className="hidden sm:inline">Cart</span>
                  {itemCount > 0 ? (
                    <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-[#fc8019] px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {itemCount}
                    </span>
                  ) : null}
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 transition hover:border-orange-300 hover:text-orange-700 disabled:opacity-60 sm:px-3 sm:text-sm"
              >
                {loggingOut ? "..." : "Log out"}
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
