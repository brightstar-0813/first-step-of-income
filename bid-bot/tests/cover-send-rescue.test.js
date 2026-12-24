import assert from "node:assert/strict";
import test from "node:test";
import { coverSendRescueStep } from "../cover-letter-harvest.js";

const stuck = { composerChars: 900, generating: false, stuck: true };
const empty = { composerChars: 0, generating: false, stuck: false };
const streaming = { composerChars: 0, generating: true, stuck: false };

test("cover Send rescue: streaming reply → wait, never re-paste", () => {
  assert.equal(coverSendRescueStep(streaming, { nudges: 0 }), "wait");
  assert.equal(coverSendRescueStep(streaming, { nudges: 3, finalRescueDone: true }), "wait");
});

test("cover Send rescue: prompt left in the composer → press Send again", () => {
  assert.equal(coverSendRescueStep(stuck, { nudges: 0 }), "nudge");
  assert.equal(coverSendRescueStep(stuck, { nudges: 2 }), "nudge");
});

test("cover Send rescue: one final Send click after the nudges, then give up", () => {
  assert.equal(coverSendRescueStep(stuck, { nudges: 3, finalRescueDone: false }), "final");
  assert.equal(coverSendRescueStep(stuck, { nudges: 3, finalRescueDone: true }), "give-up");
});

test("cover Send rescue: empty composer and nothing streaming → nothing to press", () => {
  assert.equal(coverSendRescueStep(empty, { nudges: 0 }), "empty");
  assert.equal(coverSendRescueStep({}, {}), "empty");
});
