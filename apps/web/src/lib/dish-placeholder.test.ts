import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getDishPlaceholder, sanitizeHttpsImageUrl } from "./dish-placeholder";

describe("dish placeholders and image URL sanitizer", () => {
  it("picks deterministic placeholders by dish name or cuisine with generic fallback", () => {
    const dosa1 = getDishPlaceholder("Mysore Masala Dosa", "South Indian");
    const dosa2 = getDishPlaceholder("Mysore Masala Dosa", "South Indian");
    assert.deepEqual(dosa1, dosa2);
    assert.equal(dosa1.emoji, "🥞");

    assert.equal(getDishPlaceholder("Hyderabadi Chicken Biryani").emoji, "🍛");
    assert.equal(getDishPlaceholder("Paneer Butter Masala").emoji, "🍲");
    assert.equal(getDishPlaceholder("Margherita Pizza").emoji, "🍕");
    assert.equal(getDishPlaceholder("Veg Crispy Burger").emoji, "🍔");
    assert.equal(getDishPlaceholder("Gulab Jamun", "Desserts").emoji, "🍰");
    assert.equal(getDishPlaceholder("Mystery Chef Special").emoji, "🍽️");
  });

  it("allows only https image URLs", () => {
    assert.equal(
      sanitizeHttpsImageUrl("https://cdn.example.com/dosa.jpg"),
      "https://cdn.example.com/dosa.jpg",
    );
    assert.equal(sanitizeHttpsImageUrl("http://cdn.example.com/dosa.jpg"), null);
    assert.equal(sanitizeHttpsImageUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeHttpsImageUrl("not-a-url"), null);
    assert.equal(sanitizeHttpsImageUrl(null), null);
  });
});
