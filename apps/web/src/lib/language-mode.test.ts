import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  detectLanguageMode,
  getLanguageInstruction,
  isHinglishMessage,
} from "./language-mode";

describe("language-mode detection", () => {
  it("keeps ambiguous English sentences as English", () => {
    assert.equal(isHinglishMessage("do you have biryani under 300"), false);
    assert.equal(isHinglishMessage("please add it to my cart"), false);
    assert.equal(isHinglishMessage("hi tell me what is good"), false);
    assert.equal(isHinglishMessage("ha ha nice"), false);
    assert.equal(isHinglishMessage("veg biryani chahiye"), false);

    assert.equal(
      detectLanguageMode([
        { role: "user", parts: [{ type: "text", text: "do you have biryani under 300" }] },
        { role: "user", parts: [{ type: "text", text: "please show me something spicy" }] },
      ]),
      "english",
    );
  });

  it("uses Hinglish only when at least the last 2 user messages are Hinglish", () => {
    // English first message
    assert.equal(
      detectLanguageMode([
        { role: "user", parts: [{ type: "text", text: "show me veg biryani" }] },
      ]),
      "english",
    );

    // One Hinglish message -> still English
    assert.equal(
      detectLanguageMode([
        { role: "user", parts: [{ type: "text", text: "show me veg biryani" }] },
        { role: "user", parts: [{ type: "text", text: "bhai kuch acha batao" }] },
      ]),
      "english",
    );

    // Two Hinglish messages in a row -> Hinglish
    assert.equal(
      detectLanguageMode([
        { role: "user", parts: [{ type: "text", text: "bhai kuch acha batao" }] },
        { role: "user", parts: [{ type: "text", text: "mujhe teekha biryani chahiye" }] },
      ]),
      "hinglish",
    );

    // Short unambiguous Hinglish counts (> 50% of words)
    assert.equal(isHinglishMessage("haan"), true);
    assert.equal(
      detectLanguageMode([
        { role: "user", parts: [{ type: "text", text: "kya hai menu mein" }] },
        { role: "user", parts: [{ type: "text", text: "haan" }] },
      ]),
      "hinglish",
    );

    // Back to English immediately switches back
    assert.equal(
      detectLanguageMode([
        { role: "user", parts: [{ type: "text", text: "bhai kuch acha batao" }] },
        { role: "user", parts: [{ type: "text", text: "mujhe teekha biryani chahiye" }] },
        { role: "user", parts: [{ type: "text", text: "show me South Indian options under 250" }] },
      ]),
      "english",
    );
  });

  it("returns exact system instructions", () => {
    assert.equal(getLanguageInstruction("english"), "Reply in English.");
    assert.equal(getLanguageInstruction("hinglish"), "Reply in Hinglish.");
  });
});
