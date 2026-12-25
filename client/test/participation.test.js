import assert from "node:assert/strict";
import test from "node:test";
import { describe, stages, spotQuestion, staleDecision } from "../src/lib/participation.js";
import { audioQuality, readSample } from "../src/lib/deliveryStats.js";

const people = [
  { userId: "r", userName: "Rahul Sharma" },
  { userId: "p", userName: "Priya N" },
  { userId: "p2", userName: "Priya K" },
  { userId: "w", userName: "Will Smith" },
];
const spot = (text) => spotQuestion(text, people);

test("direct questions are picked up from typed and unpunctuated speech", () => {
  assert.deepEqual(spot("Rahul, which database should we use and why?"), {
    targets: ["r"],
    question: "Which database should we use and why?",
  });
  assert.deepEqual(spot("okay lets move on rahul which database should we use"), {
    targets: ["r"],
    question: "Which database should we use?",
  });
  assert.deepEqual(spot("What do you think, Rahul?"), { targets: ["r"], question: "What do you think?" });
  assert.equal(spot("Rahul can you share your update").question, "Can you share your update?");
  assert.deepEqual(spot("rahull what is left").targets, ["r"], "one letter off in a transcript");
});

test("a shared first name is left for the host to resolve", () => {
  assert.deepEqual(spot("Priya, are the slides ready?").targets, ["p", "p2"]);
});

test("mentions and ordinary sentences are not questions to someone", () => {
  for (const text of [
    "Rahul finished the login page.",
    "I spoke to Rahul yesterday",
    "Will you all be here tomorrow?",
    "Which database should we use?",
    "Thanks Rahul!",
    "",
  ])
    assert.equal(spot(text), null, text);
});

const decisions = [
  { id: "1", topic: "Database", choice: "MongoDB", at: "2026-01-01T10:00:00Z" },
  { id: "2", topic: "Hosting", choice: "Render", at: "2026-01-01T10:05:00Z" },
  { id: "3", topic: "database", choice: "PostgreSQL", at: "2026-01-01T10:15:00Z" },
];
test("a message about a replaced decision is noticed", () => {
  const found = staleDecision("I'll start setting up MongoDB.", decisions);
  assert.equal(found.old, "MongoDB");
  assert.equal(found.current.choice, "PostgreSQL");
  assert.equal(staleDecision("Moving data from MongoDB to PostgreSQL", decisions), null);
  assert.equal(staleDecision("Render is slow today", decisions), null);
  assert.equal(staleDecision("I like mongodbish names", decisions), null);
  const back = [...decisions, { id: "4", topic: "Database", choice: "MongoDB", at: "2026-01-01T10:20:00Z" }];
  assert.equal(staleDecision("I'll set up MongoDB", back), null, "the team switched back");
});

test("audio quality matches the report and ignores natural silence", () => {
  const start = { total: 0, concealed: 0, silent: 0 };
  assert.equal(audioQuality(start, { total: 240000, concealed: 4800, silent: 0 }), 0.98);
  assert.equal(audioQuality(start, { total: 240000, concealed: 96000, silent: 0 }), 0.6);
  assert.equal(audioQuality(start, { total: 240000, concealed: 100000, silent: 100000 }), 1);
  assert.equal(audioQuality(start, start), null, "no audio arrived in the window");
  assert.equal(audioQuality(null, start), null);
  const report = (extra) =>
    new Map([
      ["a", { type: "candidate-pair" }],
      ["b", { type: "inbound-rtp", kind: "audio", totalSamplesReceived: 9, concealedSamples: 2, ...extra }],
    ]);
  assert.deepEqual(readSample(report({ silentConcealedSamples: 1 })), { total: 9, concealed: 2, silent: 1 });
  assert.equal(readSample(report()), null, "a browser that omits a field gives no reading");
});

const base = { kind: "answer", state: "open", evidence: {}, events: [], targetName: "Rahul", askedAt: "t0" };
test("host wording states facts and never a verdict about the person", () => {
  const text = (patch) => Object.values(describe({ ...base, ...patch })).join(" ");
  assert.match(text({ state: "responded", response: { label: "acknowledged" } }), /Acknowledged.*still open/);
  assert.match(text({ state: "responded", response: { label: "reasoned" } }), /suggestion with a reason/);
  assert.match(text({ state: "no_response" }), /No response recorded.*reason is unknown/);
  assert.match(text({ state: "unreachable", evidence: { reason: "not_received" } }), /Delivery uncertain/);
  assert.match(text({ state: "uncertain", evidence: { reason: "dropped" } }), /Delivery uncertain.*not counted/i);
  for (const state of ["no_response", "unreachable", "uncertain", "declared", "assistant"])
    assert.doesNotMatch(text({ state, response: { label: "away" } }), /absent|asleep|ignored|fake|inattentive/i);
});

test("the delivery trail shows how far a question got", () => {
  const trail = (patch) => stages({ ...base, ...patch }).map((s) => [s.label, s.state]);
  assert.deepEqual(trail({ state: "uncertain", evidence: { ack: "t1" } }), [
    ["Asked", "done"],
    ["Delivered", "done"],
    ["On screen", "missing"],
    ["Replied", "missing"],
  ]);
  assert.deepEqual(trail({ spoken: true, evidence: { ack: "t1", shown: "t2", audio: 0.6 } })[3], ["Clear audio", "missing"]);
  assert.deepEqual(trail({ evidence: { ack: "t1" } })[2], ["On screen", "waiting"]);
});
