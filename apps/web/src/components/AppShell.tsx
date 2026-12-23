"use client";

import type { ReactNode } from "react";
import { CartProvider } from "./CartContext";
import { CartDrawer } from "./CartDrawer";
import { Navbar } from "./Navbar";

export function AppShell({
  userEmail,
  hasLocation = false,
  fillViewport = false,
  children,
}: {
  userEmail?: string;
  hasLocation?: boolean;
  fillViewport?: boolean;
  children: ReactNode;
}) {
  return (
    <CartProvider initialHasLocation={hasLocation}>
      <div
        className={`flex min-w-0 flex-col overflow-x-clip px-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] ${
          fillViewport ? "h-dvh overflow-hidden" : "min-h-dvh"
        }`}
      >
        <Navbar userEmail={userEmail} showCart={Boolean(userEmail)} />
        {children}
        <CartDrawer />
      </div>
    </CartProvider>
  );
}
