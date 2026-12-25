import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { clientServer } from "./browser.js";

// Two people in a real browser: Asha hosts, Rahul is asked questions.
export async function participationFlow(t, apiUrl, code, expire) {
  // Passkeys need a domain name, so this run uses localhost.
  const vite = await clientServer(apiUrl, "localhost");
  const browser = await chromium.launch({ channel: process.env.TEST_BROWSER || "msedge", headless: true });
  t.after(async () => {
    await browser.close();
    await vite.close();
  });
  const root = vite.resolvedUrls.local[0];
  const errors = [];
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const shot = async (page, name) => {
    if (!process.env.MIGO_SHOTS) return;
    await page.waitForTimeout(300);
    await page.screenshot({ path: process.env.MIGO_SHOTS + "/" + name + ".png" });
  };
  async function join(name, size, button) {
    const page = await browser.newPage({ viewport: size });
    page.setDefaultTimeout(6000);
    page.on("console", (m) => m.type() === "warning" && m.text().startsWith("Device") && console.log(name, m.text()));
    page.on("pageerror", (e) => errors.push(name + ": " + e.message));
    await page.route("**/*", (route) => (route.request().url().startsWith(root) ? route.continue() : route.abort()));
    await page.addInitScript((user) => {
      sessionStorage.fixture = user;
      class Speech {
        start() {
          window.speech = this;
        }
        abort() {
          if (window.speech === this) window.speech = null;
        }
      }
      window.SpeechRecognition = window.webkitSpeechRecognition = Speech;
    }, name);
    await page.goto(root + "meeting/" + code);
    if (name === "Rahul") {
      await page.getByText("What’s recorded about questions").click();
      await page.getByText(/deleted after 30 days.*Staying quiet is never recorded/).waitFor();
    }
    await shot(page, "lobby-" + name);
    await page.getByRole("button", { name: button, exact: true }).click();
    await page.locator(".dock").waitFor();
    await page.waitForFunction(() => !!window.currentRoom && !document.querySelector(".banner"));
    return page;
  }
  // The room must never scroll as a page in either direction.
  const fits = async (page, name) =>
    assert.ok(
      await page.evaluate(() => {
        const { scrollWidth, scrollHeight } = document.documentElement;
        return scrollWidth <= innerWidth && scrollHeight <= innerHeight;
      }),
      name + " overflows",
    );

  const host = await join("Asha", { width: 1440, height: 900 }, "Join meeting");
  const rahul = await join("Rahul", { width: 390, height: 844 }, "Join meeting");
  await host.getByText("People (2)").first().waitFor({ state: "attached" });
  const card = rahul.locator(".requestCard");
  const entry = host.locator(".entryRecord").first();
  async function ask(question) {
    await button(host, "Ask someone").click();
    await host.getByLabel("Who").selectOption({ label: "Rahul" });
    await host.getByLabel("Your question").fill(question);
    await button(host, "Send").click();
    await card.getByRole("heading", { name: question }).waitFor();
    await entry.locator('.trail li[data-state="done"]').nth(2).waitFor();
  }

  // Ask from the panel, answer from the card, and compare what both people see.
  await button(host, "Questions and decisions").click();
  await shot(host, "host-empty");
  await ask("Which database should we use, and why?");
  await shot(rahul, "card-phone");
  await shot(host, "host-waiting");
  await fits(rahul, "card");
  await card.getByLabel("Your reply").fill("Yes, sure.");
  await button(card, "Reply").click();
  await card.getByText("The question is still open.").waitFor();
  await entry.getByText("The question is still open.").waitFor();
  await shot(rahul, "card-acknowledged");
  await button(card, "Add to your reply").click();
  await card.getByLabel("Your reply").fill("PostgreSQL, because our tables are linked.");
  await button(card, "Reply").click();
  await entry.getByText("A suggestion with a reason.").waitFor();
  await button(card, "Done").click();
  await card.waitFor({ state: "detached" });

  // A task is only settled once the person says it back and the host confirms.
  await button(host, "Ask someone").click();
  await host.getByLabel("Who").selectOption({ label: "Rahul" });
  await button(host, "Task").click();
  await host.getByLabel("What are they taking on?").fill("Fix the login bug by Friday");
  await shot(host, "host-task-form");
  await button(host, "Send").click();
  await card.getByRole("heading", { name: "Fix the login bug by Friday" }).waitFor();
  await shot(rahul, "card-task");
  await card.locator("textarea").fill("Login bug, fixed by Friday");
  await card.locator("form button").click();
  await button(host, "Confirm they have it").click();
  await button(host, "Confirm they have it").waitFor({ state: "detached" });
  await shot(host, "host-task-done");
  await button(card, "Done").click();

  // Speaking counts even when the card is never touched.
  await ask("Any blockers today?");
  await rahul.evaluate(() => {
    window.currentRoom.localParticipant.isSpeaking = true;
    window.currentRoom.listeners.ActiveSpeakersChanged();
  });
  await entry.getByText("Spoke after the question").waitFor();
  await rahul.evaluate(() => {
    window.currentRoom.localParticipant.isSpeaking = false;
    window.currentRoom.listeners.ActiveSpeakersChanged();
  });
  await button(card, "Done").click();

  // Naming someone in chat offers to track the question.
  await host.getByRole("button", { name: "Toggle In-Meeting Chat", exact: true }).click();
  const chat = host.getByPlaceholder("Type a message...");
  await chat.fill("Rahul, can you share the login page status?");
  await chat.press("Enter");
  await host.getByRole("heading", { name: "Can you share the login page status?" }).waitFor();
  await shot(host, "host-suggestion");
  await button(host, "Send to Rahul").click();
  await card.getByRole("heading", { name: "Can you share the login page status?" }).waitFor();
  await button(card, "Need more time").click();
  await card.getByText("Asked for more time").waitFor();
  await button(card, "Done").click();

  // Speech pick-up starts only after everyone agrees.
  await button(host, "Questions and decisions").click();
  await host.getByText("Pick up questions I say out loud").click();
  assert.equal(await host.evaluate(() => !!window.speech), false);
  await card.getByText("Is that okay with you?").waitFor();
  await shot(rahul, "consent");
  await button(card, "Yes, that’s okay").click();
  await host.getByText("Paused while you are muted or alone.").waitFor();
  assert.equal(await host.evaluate(() => !!window.speech), false, "a muted host is never transcribed");
  await button(host, "Unmute Microphone").click();
  await host.waitForFunction(() => !!window.speech);
  await host.evaluate(() => {
    const result = Object.assign([{ transcript: "okay so rahul which page is left" }], { isFinal: true });
    window.speech.onresult({ resultIndex: 0, results: [result] });
  });
  await button(host, "Send to Rahul").click();
  await card.getByRole("heading", { name: "Which page is left?" }).waitFor();
  // The fixture reports no audio statistics, so a spoken question stays uncertain.
  await entry.locator('.trail li[data-state="done"]').nth(2).waitFor();
  await expire();
  await entry.getByText("Delivery uncertain").waitFor();
  await entry.getByText(/audio may not have been clear/).waitFor();
  await shot(host, "host-uncertain");
  await fits(host, "host record");
  await button(card, "Hide question").click();

  // A changed decision and an out-of-date message.
  await button(host, "Decisions").click();
  for (const choice of ["MongoDB", "PostgreSQL"]) {
    await host.getByLabel("Topic").fill("Database");
    await host.getByLabel("What the team agreed").fill(choice);
    await button(host, "Record decision").click();
    await host.locator(".decision strong").getByText(choice).waitFor();
  }
  await shot(host, "host-decisions");
  await rahul.getByRole("button", { name: "Toggle In-Meeting Chat", exact: true }).click();
  const reply = rahul.getByPlaceholder("Type a message...");
  await reply.fill("I'll start setting up MongoDB.");
  await reply.press("Enter");
  await card.getByText(/The team switched to PostgreSQL/).waitFor();
  await shot(rahul, "nudge");
  await button(card, "Got it").click();
  await button(rahul, "Close chat").click();
  await button(host, "Questions").first().click();

  // Three delivered questions without a reply, then an optional device check.
  for (const [i, question] of ["Where is the report?", "Is the demo ready?", "Who tests on Friday?"].entries()) {
    await ask(question);
    await expire();
    await entry.getByText("No response recorded").waitFor();
    await card.getByText(i ? "A quick recap, if it helps" : "Asha is still hoping for a reply").waitFor();
    if (i === 1) {
      await card.getByText("PostgreSQL").waitFor();
      await shot(rahul, "recap");
    }
  }
  await host.getByText("3 delivered questions to Rahul have no recorded reply.").waitFor();
  await shot(host, "host-review");
  const cdp = await rahul.context().newCDPSession(rahul);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  for (const round of ["enroll", "return"]) {
    if (round === "return") await expire.offerCheck();
    else await button(host, "Offer a device check").click();
    await card.getByText("Asha asks for a quick device check").waitFor();
    if (round === "enroll") await shot(rahul, "device-check");
    await button(card, "Confirm on this device").click();
    await card.getByText("Device unlock confirmed").waitFor();
    await entry.getByText(/does not show who/).waitFor();
    assert.equal(await entry.locator('.trail li[data-state="done"]').count(), 4);
    await button(card, "Done").click();
  }

  // The person asked can correct the shared record and declare an assistant.
  await button(rahul, "More options").click();
  await rahul.getByRole("dialog").getByRole("button", { name: "Questions" }).click();
  const own = rahul.locator(".entryRecord");
  await own.filter({ hasText: "Who tests on Friday?" }).getByRole("button", { name: "Correct this record" }).click();
  await rahul.getByLabel("What should this say?").fill("I answered this in the group chat");
  await button(rahul, "Save correction").click();
  await host.getByText("Correction from Rahul").waitFor();
  await host.getByText("3 delivered questions to Rahul have no recorded reply.").waitFor({ state: "detached" });
  await shot(rahul, "own-record");
  await shot(host, "host-corrected");
  await fits(rahul, "record");
  await rahul.getByText("An AI assistant is answering for me").click();
  await host.locator(".tile .tag").getByText("Rahul · AI assistant").waitFor();
  for (const [width, height] of [[320, 568], [768, 1024], [1024, 768], [1280, 720], [844, 390]]) {
    await host.setViewportSize({ width, height });
    await host.waitForTimeout(60);
    await fits(host, "host panel at " + width);
    await shot(host, "host" + width);
  }

  // Session history shows each person their own view.
  for (const [page, name] of [[host, "history-host"], [rahul, "history-own"]]) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(root + "sessions?meeting=" + code);
    await button(page, "Questions").click();
    await page.locator(".entryRecord").first().waitFor();
    await shot(page, name);
  }
  assert.equal(await host.getByRole("button", { name: "Correct this record" }).count(), 0);
  assert.ok((await rahul.getByRole("button", { name: "Correct this record" }).count()) > 0);
  assert.deepEqual(errors, []);
}
