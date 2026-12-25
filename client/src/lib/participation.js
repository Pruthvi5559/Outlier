const words = (text) => [...text.matchAll(/[\p{L}\p{N}']+/gu)];
const plain = (text) => words(text.toLowerCase()).map(([word]) => word).join(" ");

const questionWords = "what what's which who who's where where's when when's why how how's".split(" ");
const helpers = "can could would should do does did is are was were have has any will".split(" ");
const openers = new Set([...questionWords, ...helpers, "please", "your", "tell", "give"]);
const interrogative = new Set([...questionWords, ...helpers]);

// Speech engines often miss a letter in names. Short names must match exactly.
function sameName(word, name) {
  if (word === name) return true;
  if (name.length < 5 || Math.abs(word.length - name.length) > 1) return false;
  let row = Array.from({ length: name.length + 1 }, (_, i) => i);
  for (let i = 1; i <= word.length; i++) {
    const next = [i];
    for (let j = 1; j <= name.length; j++)
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (word[i - 1] === name[j - 1] ? 0 : 1));
    row = next;
  }
  return row[name.length] <= 1;
}

function tidy(question) {
  const text = question.replace(/^[\s,.:;!-]+|[\s,.:;!-]+$/g, "");
  const ends = /\?$/.test(text) || !interrogative.has(words(text.toLowerCase())[0]?.[0]);
  return (text[0]?.toUpperCase() || "") + text.slice(1) + (ends ? "" : "?");
}

// Finds a question put to someone by name. The result is only ever a
// suggestion: the host checks the name and wording before it is sent.
export function spotQuestion(text, people) {
  for (const sentence of text.match(/[^.?!]+[.?!]*/g) || []) {
    const found = words(sentence);
    for (const [i, match] of found.entries()) {
      const word = match[0].toLowerCase();
      const targets = people.filter((p) => sameName(word, plain(p.userName).split(" ")[0])).map((p) => p.userId);
      if (!targets.length) continue;
      const after = sentence.slice(match.index + match[0].length);
      if (openers.has(found[i + 1]?.[0].toLowerCase())) return { targets, question: tidy(after) };
      const before = sentence.slice(0, match.index);
      if (i === found.length - 1 && i > 1 && interrogative.has(found[0][0].toLowerCase()))
        return { targets, question: tidy(before) };
    }
  }
  return null;
}

export function byTopic(decisions) {
  const topics = new Map();
  for (const decision of decisions) {
    const key = plain(decision.topic);
    topics.set(key, [...(topics.get(key) || []), decision]);
  }
  return [...topics.values()].map((history) => ({ current: history.at(-1), earlier: history.slice(0, -1).reverse() }));
}

// Spots a message that names a choice the team has since replaced.
export function staleDecision(text, decisions) {
  const message = ` ${plain(text)} `;
  const names = (choice) => message.includes(` ${plain(choice)} `);
  for (const { current, earlier } of byTopic(decisions)) {
    if (names(current.choice)) continue;
    const old = earlier.find((d) => plain(d.choice) && plain(d.choice) !== plain(current.choice) && names(d.choice));
    if (old) return { old: old.choice, current };
  }
  return null;
}

export const kinds = { answer: "Question", update: "Update", task: "Task", device: "Device check" };

const replies = {
  acknowledged: ["Acknowledged", "The question is still open."],
  reasoned: ["Answered", "A suggestion with a reason."],
  clarification: ["Asked for clarification", "Asking for help counts as a reply."],
  answered: ["Answered", ""],
  readback: ["Said it back", "Confirm it if they have it right."],
  confirmed: ["Confirmed", "The task was said back correctly."],
  spoke: ["Spoke after the question", "What they said is not recorded or judged."],
  device: ["Device unlock confirmed", "Someone unlocked their device at that moment. It does not show who."],
  declined: ["Chose not to confirm", "The device check is optional."],
  more_time: ["Asked for more time", "This counts as a reply."],
  technical: ["Reported a technical problem", "This counts as a reply."],
  away: ["Stepped away", "They said so. This counts as a reply."],
};
const doubts = {
  not_received: "It did not reach their device.",
  not_shown: "It reached their device but may not have been on screen.",
  audio: "The audio may not have been clear on their side.",
  dropped: "Their connection dropped while it was open.",
};

// The host and the person asked see these same words.
export function describe({ kind, state, evidence, response, targetName }) {
  if (state === "open") return { tone: "waiting", title: "Waiting for a reply", detail: "" };
  if (state === "withdrawn") return { tone: "muted", title: "Withdrawn", detail: "Not counted." };
  if (state === "no_response")
    return kind === "device"
      ? { tone: "muted", title: "Not confirmed", detail: "The device check is optional. The reason is unknown." }
      : { tone: "quiet", title: "No response recorded", detail: "The reason is unknown." };
  if (state === "unreachable" || state === "uncertain")
    return {
      tone: "doubt",
      title: "Delivery uncertain",
      detail: (doubts[evidence.reason] || "Delivery could not be confirmed.") + " Not counted as a missed reply.",
    };
  if (state === "assistant")
    return { tone: "doubt", title: "AI assistant replied", detail: `${targetName} has not replied in person.` };
  const [title, detail] = replies[response?.label] || replies.answered;
  return { tone: response?.label === "acknowledged" ? "waiting" : "good", title, detail };
}

export function stages({ state, spoken, evidence, events, askedAt }) {
  const replied = events.findLast((e) => e.type === "replied")?.at;
  const pending = state === "open" ? "waiting" : "missing";
  const mark = (label, at) => ({ label, at, state: at ? "done" : pending });
  const audio = evidence.audio === undefined ? pending : evidence.audio >= 0.9 ? "done" : "missing";
  return [
    mark("Asked", askedAt),
    mark("Delivered", evidence.ack),
    mark("On screen", evidence.shown),
    ...(spoken ? [{ label: "Clear audio", state: audio }] : []),
    mark("Replied", replied),
  ];
}
