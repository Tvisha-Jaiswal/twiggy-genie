import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  shouldOpenProceedModal,
  toFriendlyMessage,
} from "./friendly-messages";

describe("friendly messages and proceed modal", () => {
  it("maps raw backend warnings and never leaks internal flag or parameter names", () => {
    const highValue = toFriendlyMessage(
      "Grand total (2200) is above 2000. Set confirm_high_value to true when placing this order.",
    );
    assert.equal(
      highValue,
      "This order is above ₹2,000. You will be asked to confirm before it is placed.",
    );
    assert.doesNotMatch(highValue, /confirm_high_value/);

    const allergen = toFriendlyMessage(
      "Resend with acknowledge_unverified_allergens set to true.",
      "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED",
    );
    assert.doesNotMatch(allergen, /acknowledge_unverified_allergens/);

    const addr = toFriendlyMessage(
      "Add your address via PUT /api/profile, then try again.",
      "ADDRESS_REQUIRED",
    );
    assert.doesNotMatch(addr, /PUT \/api\/profile/);

    const expired = toFriendlyMessage(
      "This confirmation_id has expired (5-minute limit).",
      "CONFIRMATION_EXPIRED",
    );
    assert.doesNotMatch(expired, /confirmation_id/);
  });

  it("opens Proceed modal for orders above 2000 or with unverified allergens", () => {
    assert.equal(
      shouldOpenProceedModal({
        requires_high_value_confirmation: false,
        requires_allergen_acknowledgement: false,
      }),
      false,
    );
    assert.equal(
      shouldOpenProceedModal({
        requires_high_value_confirmation: true,
        requires_allergen_acknowledgement: false,
      }),
      true,
    );
    assert.equal(
      shouldOpenProceedModal({
        requires_high_value_confirmation: false,
        requires_allergen_acknowledgement: true,
      }),
      true,
    );
  });
});
