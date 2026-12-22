"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  getTotalCartItemCount,
  type CartResponse,
} from "@/lib/cart-types";

export interface CartActionResult {
  ok: boolean;
  code?: string;
  message?: string;
}

interface CartContextValue {
  cart: CartResponse | null;
  itemCount: number;
  loading: boolean;
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  refreshCart: () => Promise<void>;
  addItem: (dishId: string, quantity?: number) => Promise<CartActionResult>;
  updateItem: (dishId: string, quantity: number) => Promise<CartActionResult>;
  removeItem: (dishId: string) => Promise<CartActionResult>;
}

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<CartResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const refreshCart = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/cart", { cache: "no-store" });
      if (!response.ok) {
        if (response.status === 401) {
          setCart(null);
        }
        return;
      }
      const data = (await response.json()) as CartResponse;
      setCart(data);
    } catch {
      // Keep last known cart state on transient network failure.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCart();
  }, [refreshCart]);

  const mutateCart = useCallback(
    async (url: string, init: RequestInit): Promise<CartActionResult> => {
      try {
        const response = await fetch(url, init);
        const data = (await response.json()) as CartResponse & {
          error?: { code?: string; message?: string };
        };

        if (!response.ok) {
          return {
            ok: false,
            code: data.error?.code,
            message:
              data.error?.message ?? "Could not update your cart. Please try again.",
          };
        }

        setCart(data);
        return { ok: true };
      } catch {
        return {
          ok: false,
          code: "BACKEND_UNAVAILABLE",
          message: "Could not reach the server. Please try again shortly.",
        };
      }
    },
    [],
  );

  const addItem = useCallback(
    async (dishId: string, quantity = 1) =>
      mutateCart("/api/cart/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dish_id: dishId, quantity }),
      }),
    [mutateCart],
  );

  const updateItem = useCallback(
    async (dishId: string, quantity: number) => {
      if (quantity <= 0) {
        return mutateCart(`/api/cart/items/${encodeURIComponent(dishId)}`, {
          method: "DELETE",
        });
      }
      return mutateCart(`/api/cart/items/${encodeURIComponent(dishId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quantity }),
      });
    },
    [mutateCart],
  );

  const removeItem = useCallback(
    async (dishId: string) =>
      mutateCart(`/api/cart/items/${encodeURIComponent(dishId)}`, {
        method: "DELETE",
      }),
    [mutateCart],
  );

  const itemCount = useMemo(() => getTotalCartItemCount(cart), [cart]);

  const value = useMemo<CartContextValue>(
    () => ({
      cart,
      itemCount,
      loading,
      drawerOpen,
      openDrawer: () => {
        setDrawerOpen(true);
        void refreshCart();
      },
      closeDrawer: () => setDrawerOpen(false),
      refreshCart,
      addItem,
      updateItem,
      removeItem,
    }),
    [cart, itemCount, loading, drawerOpen, refreshCart, addItem, updateItem, removeItem],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error("useCart must be used within CartProvider");
  }
  return ctx;
}
