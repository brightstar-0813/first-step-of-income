import test from "node:test";
import assert from "node:assert/strict";
import "../codex-stream.js"; // classic script: publishes globalThis.__brightstarCodexStream
import {
  coverLetterCompleteness,
  coverLetterEndsMidSentence,
  isCompleteCoverLetter,
  looksLikeCoverLetterBody
} from "../cover-letter-harvest.js";

const { createAccumulator } = globalThis.__brightstarCodexStream;

const para = (n, last) =>
  `${Array.from({ length: n }, (_, i) => `Sentence ${i + 1} explains Salesforce delivery work with Apex, Flows and integrations.`).join(" ")}${last || ""}`;

const fullLetter = [
  "Dear Marlabs Hiring Team,",
  para(6),
  para(6),
  para(5),
  "I would welcome the opportunity to discuss how this experience could contribute to your team. Thank you for your time and consideration."
].join("\n\n");

// Row #92 Marlabs, 2026-11-29: the saved PDF stopped here.
const marlabsCut = [
  "Dear Hiring Manager,",
  "Marlabs' focus on enterprise modernization and digital solutions makes this opportunity particularly interesting. The Salesforce Solution Architect position aligns with the work I have been doing across complex Salesforce implementations, where architecture decisions, hands-on engineering, integration reliability, and long-term platform maintainability all matter. I would welcome the opportunity to bring that combination to Marlabs' enterprise consulting engagements.",
  "At Attain Partners, I have led end-to-end Salesforce implementations across five higher-education institutions, designing scalable data models, guided user experiences, and automated business processes"
].join("\n\n");

test("a cut-off letter is not complete, even with a closing phrase earlier (#92)", () => {
  assert.equal(coverLetterEndsMidSentence(marlabsCut), true);
  const check = coverLetterCompleteness(marlabsCut);
  assert.equal(check.ok, false);
  assert.equal(check.endsMidSentence, true);
  assert.equal(looksLikeCoverLetterBody(marlabsCut), false);
});

test("a letter cut in its last sentence is not complete (#38 Exavalu)", () => {
  const cut = fullLetter.replace(
    /I would welcome the opportunity.*$/,
    "I would welcome the opportunity to discuss how my Salesforce development background, integration"
  );
  assert.equal(isCompleteCoverLetter(cut), false);
  assert.equal(looksLikeCoverLetterBody(cut), false);
});

test("a finished letter passes, with or without a sign-off block and chips", () => {
  assert.equal(isCompleteCoverLetter(fullLetter), true);
  assert.equal(looksLikeCoverLetterBody(fullLetter), true);
  const signed = `${fullLetter}\n\nSincerely,\nAvash Avery\navash@example.com\nMake it shorter`;
  assert.equal(isCompleteCoverLetter(signed), true);
  const joined = fullLetter.replace(/consideration\.$/, "consideration. Sincerely, Jordan Avery");
  assert.equal(coverLetterEndsMidSentence(joined), false);
  assert.equal(isCompleteCoverLetter(`${fullLetter}\n:::`), true);
  const titled = `${fullLetter}\n\nBest regards,\nAvash Avery\nSenior Salesforce Engineer | Administrator | Certified Data Architect`;
  assert.equal(isCompleteCoverLetter(titled), true);
  assert.equal(looksLikeCoverLetterBody(titled), true);
  // A body line that merely starts with "Best" is prose, not a sign-off.
  const bestPractices = `${fullLetter}\n\nBest practices in Salesforce DevOps, release management and code review shaped how I`;
  assert.equal(coverLetterEndsMidSentence(bestPractices), true);
});

test("a short complete letter fails the minimum length", () => {
  const short = "Dear Team,\n\nI build Salesforce solutions for enterprise teams every day.\n\nThank you for your consideration.";
  const check = coverLetterCompleteness(short);
  assert.equal(check.endsMidSentence, false);
  assert.equal(check.ok, false);
  assert.match(check.reason, /only \d+ words/);
});

test("codex stream: bare deltas and batched patches keep the whole letter", () => {
  const acc = createAccumulator();
  const events = [
    { p: "", o: "add", v: { message: { id: "u1", author: { role: "user" }, content: { content_type: "text", parts: ["prompt"] } }, conversation_id: "c1" } },
    { p: "", o: "add", v: { message: { id: "a1", author: { role: "assistant" }, content: { content_type: "text", parts: [""] }, status: "in_progress" }, conversation_id: "c1" } },
    { p: "/message/content/parts/0", o: "append", v: "Dear Hiring Manager,\n\nAt Attain Partners, I have led " },
    { v: "end-to-end Salesforce implementations, " },
    { v: "designing scalable data models" },
    {
      p: "",
      o: "patch",
      v: [
        { p: "/message/content/parts/0", o: "append", v: " and automated business processes. Thank you for your consideration." },
        { p: "/message/status", o: "replace", v: "finished_successfully" },
        { p: "/message/end_turn", o: "replace", v: true }
      ]
    },
    { type: "message_stream_complete" }
  ];
  for (const e of events) acc.takeData(JSON.stringify(e));
  acc.takeData("[DONE]");
  const out = acc.result();
  assert.equal(
    out.text,
    "Dear Hiring Manager,\n\nAt Attain Partners, I have led end-to-end Salesforce implementations, designing scalable data models and automated business processes. Thank you for your consideration."
  );
  assert.equal(out.conversationId, "c1");
  assert.equal(out.messageId, "a1");
  assert.equal(out.complete, true);
});

test("codex stream: thinking messages and full snapshots", () => {
  const acc = createAccumulator();
  acc.take({ p: "", o: "add", v: { message: { id: "t1", author: { role: "assistant" }, content: { content_type: "thoughts", thoughts: [] } } } });
  acc.take({ p: "/message/content/parts/0", o: "append", v: "should not leak" });
  acc.take({ message: { id: "a2", author: { role: "assistant" }, content: { content_type: "text", parts: ["Dear Team, full text."] }, status: "finished_successfully" } });
  const out = acc.result();
  assert.equal(out.text, "Dear Team, full text.");
  assert.equal(out.complete, true);
});

test("codex stream: a stream that stops early is not complete", () => {
  const acc = createAccumulator();
  acc.take({ p: "", o: "add", v: { message: { id: "a1", author: { role: "assistant" }, content: { content_type: "text", parts: [""] }, status: "in_progress" } } });
  acc.take({ p: "/message/content/parts/0", o: "append", v: "Dear Team, I have led" });
  const out = acc.result();
  assert.equal(out.text, "Dear Team, I have led");
  assert.equal(out.complete, false);
});
