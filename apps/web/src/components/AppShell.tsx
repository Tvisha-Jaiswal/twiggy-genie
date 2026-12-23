"use client";

import type { ReactNode } from "react";
import { CartProvider } from "./CartContext";
import { CartDrawer } from "./CartDrawer";
import { Navbar } from "./Navbar";

export function AppShell({
  userEmail,
  hasLocation = false,
  children,
}: {
  userEmail?: string;
  hasLocation?: boolean;
  children: ReactNode;
}) {
  return (
    <CartProvider initialHasLocation={hasLocation}>
      <div className="min-h-screen">
        <Navbar userEmail={userEmail} showCart={Boolean(userEmail)} />
        {children}
        <CartDrawer />
      </div>
    </CartProvider>
  );
}
