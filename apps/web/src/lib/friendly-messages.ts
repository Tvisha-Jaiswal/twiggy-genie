const INTERNAL_JARGON_PATTERN =
  /confirm_high_value|acknowledge_unverified_allergens|confirmation_id|PUT\s+\/api\/profile|unverified_allergens|is_test_user|checkout_id|dish_id|restaurant_id/gi;

function sanitizeFallbackText(raw: string): string {
  return raw
    .replace(INTERNAL_JARGON_PATTERN, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function toFriendlyMessage(
  rawMessage: string | null | undefined,
  code?: string | null,
): string {
  const normalizedCode = code?.trim().toUpperCase() ?? "";
  const raw = rawMessage?.trim() ?? "";

  if (
    normalizedCode === "HIGH_VALUE_CONFIRMATION_REQUIRED" ||
    /confirm_high_value/i.test(raw) ||
    (/above\s*₹?\s*2,?000/i.test(raw) && /confirm/i.test(raw))
  ) {
    return "This order is above ₹2,000. You will be asked to confirm before it is placed.";
  }

  if (
    normalizedCode === "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED" ||
    /acknowledge_unverified_allergens/i.test(raw)
  ) {
    return "Some allergies cannot be confirmed from the menu data. Please review and confirm before placing your order.";
  }

  if (
    normalizedCode === "ADDRESS_REQUIRED" ||
    /PUT\s+\/api\/profile/i.test(raw)
  ) {
    return "Please add a delivery address on your Profile page before placing an order.";
  }

  if (
    normalizedCode === "CONFIRMATION_EXPIRED" ||
    normalizedCode === "CONFIRMATION_MISMATCH" ||
    normalizedCode === "INVALID_CONFIRMATION" ||
    /confirmation_id/i.test(raw)
  ) {
    return "Your order summary expired or changed. Please review it again before placing the order.";
  }

  if (normalizedCode === "CONFIRMATION_ALREADY_USED") {
    return "This order was already placed. Check your Orders page to track it.";
  }

  if (normalizedCode === "CONFIRMATION_REQUIRED") {
    return "Please review the order summary and confirm before placing it.";
  }

  if (normalizedCode === "TOO_MANY_RESTAURANTS") {
    return "Your cart can hold dishes from up to 5 restaurants. Remove items from one restaurant before adding another.";
  }

  if (normalizedCode === "CANNOT_CANCEL") {
    return "This order has already started preparing and can no longer be cancelled.";
  }

  if (normalizedCode === "ALREADY_CANCELLED") {
    return "This order has already been cancelled.";
  }

  if (normalizedCode === "ORDER_SELECTION_REQUIRED") {
    return "You have multiple orders in your latest checkout. Please pick which one to cancel.";
  }

  if (normalizedCode === "BACKEND_UNAVAILABLE") {
    return "The ordering server is temporarily unavailable. Please try again shortly.";
  }

  if (normalizedCode === "TIMEOUT") {
    return "The request took too long. Please try again.";
  }

  if (normalizedCode === "FORBIDDEN_ORIGIN") {
    return "This action was blocked for security reasons. Please refresh the page and try again.";
  }

  if (raw) {
    const cleaned = sanitizeFallbackText(raw);
    if (cleaned.length > 0) {
      return cleaned;
    }
  }

  return "Something went wrong. Please try again.";
}

export function shouldOpenProceedModal(preview: {
  requires_high_value_confirmation?: boolean;
  requires_allergen_acknowledgement?: boolean;
}): boolean {
  return Boolean(
    preview.requires_high_value_confirmation ||
      preview.requires_allergen_acknowledgement,
  );
}
