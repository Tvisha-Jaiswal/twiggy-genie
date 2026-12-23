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
  const [menuOpen, setMenuOpen] = useState(false);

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
    setMenuOpen(false);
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

  const navLinkClass = (active: boolean) =>
    `inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-sm font-medium transition ${
      active
        ? "bg-orange-100 text-orange-800"
        : "text-gray-700 hover:bg-orange-50 hover:text-orange-700"
    }`;

  return (
    <header className="sticky top-0 z-20 shrink-0 border-b border-orange-100 bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur">
      <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-3 py-2 sm:px-4 sm:py-2.5">
        <Link
          href="/"
          className="flex min-h-11 min-w-0 items-center gap-2 font-bold text-gray-900"
        >
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#fc8019] text-sm font-extrabold text-white">
            TG
          </span>
          <span className="truncate text-base tracking-tight sm:text-lg">
            Twiggy Genie
          </span>
        </Link>

        <nav className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {userEmail ? (
            <>
              <div className="hidden items-center gap-1.5 sm:flex">
                <Link href="/" className={navLinkClass(pathname === "/")}>
                  Chat
                </Link>
                <Link
                  href="/orders"
                  className={navLinkClass(pathname === "/orders")}
                >
                  Orders
                </Link>
                <Link
                  href="/profile"
                  className={navLinkClass(pathname === "/profile")}
                >
                  Profile
                </Link>
              </div>

              {showCart && openDrawer ? (
                <button
                  type="button"
                  onClick={openDrawer}
                  aria-label={`Open cart (${itemCount} items)`}
                  className="relative inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-2.5 text-sm font-semibold text-orange-800 transition hover:bg-orange-100"
                >
                  <svg
                    aria-hidden="true"
                    className="h-5 w-5 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="9" cy="21" r="1" />
                    <circle cx="20" cy="21" r="1" />
                    <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                  </svg>
                  <span className="hidden sm:inline">Cart</span>
                  {itemCount > 0 ? (
                    <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-[#fc8019] px-1.5 py-0.5 text-[11px] font-bold leading-none text-white">
                      {itemCount}
                    </span>
                  ) : null}
                </button>
              ) : null}

              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="hidden min-h-11 items-center rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 transition hover:border-orange-300 hover:text-orange-700 disabled:opacity-60 sm:inline-flex"
              >
                {loggingOut ? "..." : "Log out"}
              </button>

              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-label={menuOpen ? "Close menu" : "Open menu"}
                aria-expanded={menuOpen}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 transition hover:border-orange-300 hover:text-orange-700 sm:hidden"
              >
                {menuOpen ? (
                  <svg
                    aria-hidden="true"
                    className="h-5 w-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                ) : (
                  <svg
                    aria-hidden="true"
                    className="h-5 w-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="3" y1="6" x2="21" y2="6" />
                    <line x1="3" y1="12" x2="21" y2="12" />
                    <line x1="3" y1="18" x2="21" y2="18" />
                  </svg>
                )}
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium text-gray-700 hover:bg-orange-50 hover:text-orange-700"
              >
                Log in
              </Link>
              <Link
                href="/signup"
                className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg bg-[#fc8019] px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#e06a0a]"
              >
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>

      {userEmail && menuOpen ? (
        <div className="border-t border-orange-100 bg-white px-3 py-2 sm:hidden">
          <div className="flex flex-col gap-1">
            <Link
              href="/"
              onClick={() => setMenuOpen(false)}
              className={navLinkClass(pathname === "/")}
            >
              Chat
            </Link>
            <Link
              href="/orders"
              onClick={() => setMenuOpen(false)}
              className={navLinkClass(pathname === "/orders")}
            >
              Orders
            </Link>
            <Link
              href="/profile"
              onClick={() => setMenuOpen(false)}
              className={navLinkClass(pathname === "/profile")}
            >
              Profile
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="inline-flex min-h-11 w-full items-center rounded-lg border border-gray-200 px-3 py-2 text-left text-sm font-medium text-gray-700 transition hover:border-orange-300 hover:text-orange-700 disabled:opacity-60"
            >
              {loggingOut ? "Logging out..." : "Log out"}
            </button>
          </div>
        </div>
      ) : null}
    </header>
  );
}
