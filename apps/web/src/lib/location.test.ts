import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  haversineKm,
  MAX_CITY_DISTANCE_KM,
  validateLocationNearCity,
} from "./location";

describe("location 50 km distance sanity check", () => {
  const bengaluruCentre = { lat: 12.9716, lng: 77.5946 };

  it("allows coordinates within 50 km of the city centre", () => {
    const nearby = { lat: 13.0358, lng: 77.597 }; // ~7 km north
    const km = haversineKm(nearby, bengaluruCentre);
    assert.ok(km < MAX_CITY_DISTANCE_KM);
    assert.equal(validateLocationNearCity(nearby, "Bengaluru", bengaluruCentre).ok, true);
  });

  it("rejects coordinates more than 50 km from the city centre with the exact friendly message", () => {
    const farAway = { lat: 19.076, lng: 72.8777 }; // Mumbai (~840 km away)
    const result = validateLocationNearCity(farAway, "Bengaluru", bengaluruCentre);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.distanceKm > MAX_CITY_DISTANCE_KM);
      assert.equal(
        result.message,
        "Your location looks far from Bengaluru, so delivery times would not make sense. Change your city in your profile, or keep using the city centre estimate.",
      );
    }
  });

  it("allows saving when no city centre is available", () => {
    const result = validateLocationNearCity({ lat: 12.97, lng: 77.59 }, "NewCity", null);
    assert.equal(result.ok, true);
  });
});
