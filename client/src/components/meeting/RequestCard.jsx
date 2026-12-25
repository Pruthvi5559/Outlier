import { useEffect, useRef, useState } from "react";
import { Clock, Mic, RotateCcw, TriangleAlert, DoorOpen, X } from "lucide-react";
import { Icon } from "../UI";
import { byTopic, describe } from "../../lib/participation";
import { time } from "../../utils";
import "./participation.css";

// "Shown" means the card was really visible: tab in front, nothing covering it.
function useShown(ref, id, shown) {
  useEffect(() => {
    if (!id) return;
    const timer = setInterval(() => {
      const box = ref.current;
      const full = document.fullscreenElement;
      if (!box || document.visibilityState !== "visible" || (full && !full.contains(box))) return;
      if (document.querySelector("dialog[open]")) return;
      clearInterval(timer);
      shown(id);
    }, 500);
    return () => clearInterval(timer);
  }, [ref, id, shown]);
}

const minutes = (seconds) => (seconds === 60 ? "1 minute" : seconds / 60 + " minutes");

function DeviceCheck({ request: r, act, done }) {
  const [state, set] = useState("");
  async function confirm(enroll) {
    set("busy");
    try {
      const begin = await act("device", { id: r.id, action: "begin", enroll, origin: location.origin });
      if (!begin) return set("failed");
      const { startAuthentication, startRegistration } = await import("@simplewebauthn/browser");
      const credential = await (begin.enroll ? startRegistration : startAuthentication)({ optionsJSON: begin.options });
      set((await act("device", { id: r.id, action: "finish", credential, origin: location.origin })) ? "" : "failed");
    } catch (error) {
      console.warn("Device check:", error.name, error.message);
      set("failed");
    }
  }
  return (
    <>
      <p>
        Unlock with your fingerprint, face or PIN, here or on your phone. It shows that someone used this device now, not
        who. Your biometrics stay on the device.
      </p>
      {state === "failed" && <p role="alert">That did not go through. Try again, or set up a new passkey.</p>}
      <div className="row flow">
        <button className="blue" disabled={state === "busy"} onClick={() => confirm(false)}>
          {state === "busy" ? "Waiting for your device…" : "Confirm on this device"}
        </button>
        {state === "failed" && <button onClick={() => confirm(true)}>Use a new passkey</button>}
        <button disabled={state === "busy"} onClick={async () => (await act("device", { id: r.id, action: "decline" })) && done()}>
          No thanks
        </button>
      </div>
    </>
  );
}

function heading(r, host) {
  if (r.kind === "device") return `${host} asks for a quick device check`;
  if (r.state === "no_response") return r.step > 1 ? "A quick recap, if it helps" : `${host} is still hoping for a reply`;
  if (r.state !== "open") return `You may have missed this from ${host}`;
  return { answer: `${host} has a question for you`, update: `${host} would like an update`, task: `${host} asked you to take this on` }[r.kind];
}

export default function RequestCard({ participation: p, hostName, rtc }) {
  const r = p.card;
  const ref = useRef(null);
  const [text, write] = useState(""),
    [busy, wait] = useState(false),
    [again, reopen] = useState(false);
  useShown(ref, r.state === "open" ? r.id : null, p.shown);
  const waiting = ["open", "no_response", "unreachable", "uncertain"].includes(r.state);
  const { title, detail } = describe(r);
  async function send(type, value) {
    wait(true);
    if (await p.respond(r.id, type, value)) {
      write("");
      reopen(false);
    }
    wait(false);
  }
  const aloud = p.aloud === r.id;
  const recap = r.state === "no_response" && r.step > 1 ? byTopic(p.decisions).slice(-3) : [];
  return (
    <section ref={ref} className="requestCard" aria-label="Question for you" data-kind={waiting ? "open" : "sent"}>
      <div className="row spread">
        <span role="status">{waiting ? heading(r, hostName) : `${hostName} sees`}</span>
        <Icon label="Hide question" onClick={() => p.hide(r.id)}>
          <X size={18} />
        </Icon>
      </div>
      {waiting || again ? (
        <>
          {recap.length > 0 && (
            <ul className="recap">
              {recap.map(({ current: d }) => (
                <li key={d.id}>
                  {d.topic}: <strong>{d.choice}</strong> <time>{time(d.at)}</time>
                </li>
              ))}
            </ul>
          )}
          {r.kind !== "device" && <h2 className="copy">{r.question || "They just asked you out loud."}</h2>}
          {r.kind === "device" ? (
            <DeviceCheck request={r} act={p.act} done={() => p.hide(r.id)} />
          ) : (
            <>
              <form onSubmit={(e) => { e.preventDefault(); send("text", text); }}>
                <textarea rows={2} maxLength={1000} aria-label="Your reply" value={text} onChange={(e) => write(e.target.value)}
                  placeholder={r.kind === "task" ? "Say it back in your own words" : "Type a reply"}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && text.trim()) { e.preventDefault(); send("text", text); }
                  }} />
                <button className="blue" disabled={busy || !text.trim()}>
                  Reply
                </button>
              </form>
              <div className="ways">
                <button aria-pressed={aloud} disabled={rtc.audioLocked}
                  onClick={() => { p.answerAloud(r.id); if (!rtc.audioEnabled) rtc.toggleAudio(); }}>
                  <Mic size={17} />
                  {aloud ? "Go ahead, speak" : "Answer out loud"}
                </button>
                <button disabled={busy} onClick={() => send("clarify")}>
                  <RotateCcw size={17} />
                  Please repeat
                </button>
                <button disabled={busy} onClick={() => send("more_time")}>
                  <Clock size={17} />
                  Need more time
                </button>
                <button disabled={busy} onClick={() => send("technical")}>
                  <TriangleAlert size={17} />
                  Tech problem
                </button>
                <button disabled={busy} onClick={() => send("away")}>
                  <DoorOpen size={17} />
                  Stepping away
                </button>
              </div>
              <small>
                {r.state === "open" && `Take up to ${minutes(r.seconds)}. `}Every option counts as a reply. Only {hostName} sees
                it.
              </small>
            </>
          )}
        </>
      ) : (
        <>
          <h2>{title}</h2>
          {detail && <p>{detail}</p>}
          <div className="row flow">
            {r.kind !== "device" && <button onClick={() => reopen(true)}>Add to your reply</button>}
            <button className="blue" onClick={() => p.hide(r.id)}>
              Done
            </button>
          </div>
        </>
      )}
    </section>
  );
}
