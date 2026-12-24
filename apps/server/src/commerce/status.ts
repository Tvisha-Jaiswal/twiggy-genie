import { now as clockNow } from "../clock.js";

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

// Assumption: time-based order lifecycle thresholds (in minutes since placed_at).
export const ORDER_STATUS_MINUTES = {
  ACCEPTED: 1,
  PREPARING: 3,
  OUT_FOR_DELIVERY: 8,
  DELIVERED: 15,
} as const;

const MS_PER_MINUTE = 60 * 1000;

export function computeOrderStatus(
  order: { placed_at: Date; cancelled_at: Date | null },
  now: Date = clockNow(),
): OrderStatus {
  if (order.cancelled_at !== null) {
    return "CANCELLED";
  }

  const elapsedMinutes = (now.getTime() - order.placed_at.getTime()) / MS_PER_MINUTE;

  if (elapsedMinutes >= ORDER_STATUS_MINUTES.DELIVERED) {
    return "DELIVERED";
  }
  if (elapsedMinutes >= ORDER_STATUS_MINUTES.OUT_FOR_DELIVERY) {
    return "OUT_FOR_DELIVERY";
  }
  if (elapsedMinutes >= ORDER_STATUS_MINUTES.PREPARING) {
    return "PREPARING";
  }
  if (elapsedMinutes >= ORDER_STATUS_MINUTES.ACCEPTED) {
    return "ACCEPTED";
  }

  return "PLACED";
}

export function canCancelOrderStatus(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}
