import { useState } from "react";
import { X } from "lucide-react";
import { Icon } from "../UI";
import DecisionLog from "./DecisionLog";
import HostLedger from "./HostLedger";
import MyRecord from "./MyRecord";
import "./participation.css";

function ListeningOption({ listening: l, setFlag }) {
  const status = !l.wanted
    ? "Your browser listens to your microphone only, and suggests a question when you ask someone by name. Everyone must agree first."
    : l.blocked
      ? "Your browser blocked speech recognition. Check microphone permission."
      : l.agreed < l.total
        ? `${l.agreed} of ${l.total} people have agreed. It starts when everyone does.`
        : l.running
          ? "Listening to your microphone. Ask someone by name to try it."
          : "Paused while you are muted or alone.";
  return (
    <label className="check">
      <input type="checkbox" disabled={!l.supported} checked={l.wanted}
        onChange={(e) => {
          l.retry();
          setFlag({ listening: e.target.checked });
        }} />
      <span>
        Pick up questions I say out loud
        <small>{l.supported ? status : "This browser has no speech recognition. Questions you type in chat are still picked up."}</small>
      </span>
    </label>
  );
}

export default function QuestionsPanel({ participation: p, host, hostName, people, draft, setDraft, onClose }) {
  const [tab, show] = useState("Questions");
  return (
    <aside className="chat questions" aria-label="Questions and decisions">
      <div className="row spread">
        <h3>{host ? "Questions" : "Your record"}</h3>
        <Icon label="Close questions" onClick={onClose}>
          <X />
        </Icon>
      </div>
      <div className="segments" role="group" aria-label="Show">
        {["Questions", "Decisions"].map((name) => (
          <button key={name} aria-pressed={tab === name} onClick={() => show(name)}>
            {name}
          </button>
        ))}
      </div>
      <div className="msgs">
        {p.failed && <p role="alert">Reconnecting to the record…</p>}
        {tab === "Decisions" ? (
          <DecisionLog decisions={p.decisions} host={host} act={p.act} />
        ) : host ? (
          <HostLedger participation={p} {...{ people, draft, setDraft }}>
            <ListeningOption listening={p.listening} setFlag={p.setFlag} />
          </HostLedger>
        ) : (
          <MyRecord participation={p} hostName={hostName} />
        )}
        {tab === "Questions" && (
          <>
            {!host && p.hostListens && (
              <label className="check">
                <input type="checkbox" checked={!!p.flags.listen} onChange={(e) => p.setFlag({ listen: e.target.checked })} />
                <span>
                  {hostName} can use question pick-up
                  <small>It only works while everyone agrees.</small>
                </span>
              </label>
            )}
            <details className="limits">
              <summary>What this can and cannot show</summary>
              <p>
                It shows whether a question reached a device and what came back. It cannot show that someone heard it,
                listened throughout, or replied without AI help. Nobody is scored or removed automatically.
              </p>
            </details>
          </>
        )}
      </div>
    </aside>
  );
}
