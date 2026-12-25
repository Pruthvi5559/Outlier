import { X } from "lucide-react";
import { Icon } from "../UI";
import { time } from "../../utils";
import RequestCard from "./RequestCard";
import "./participation.css";

// Everything that can appear over the meeting, one at a time, most urgent first.
export default function ParticipationNotices({ participation: p, host, hostName, rtc, people, edit, openChat }) {
  if (p.card && rtc.status === "Connected")
    return (
      <div className="askLayer">
        <RequestCard key={p.card.id} participation={p} {...{ hostName, rtc }} />
      </div>
    );
  if (p.nudge) {
    const { old, current } = p.nudge;
    return (
      <div className="askLayer">
        <section className="requestCard" aria-label="Private note">
          <div className="row spread">
            <span role="status">Only you can see this</span>
            <Icon label="Dismiss note" onClick={p.clearNudge}>
              <X size={18} />
            </Icon>
          </div>
          <h2 className="copy">
            The team switched to {current.choice} at {time(current.at)}.
          </h2>
          <p>You mentioned {old}. Are you working on a separate task? Nothing about this was recorded.</p>
          <div className="row flow">
            <button onClick={() => { p.clearNudge(); openChat(); }}>Explain in chat</button>
            <button className="blue" onClick={p.clearNudge}>
              Got it
            </button>
          </div>
        </section>
      </div>
    );
  }
  if (p.askToListen)
    return (
      <div className="askLayer">
        <section className="requestCard" aria-label="Permission">
          <span role="status">{hostName} would like to use question pick-up</span>
          <h2>Is that okay with you?</h2>
          <p>
            {hostName}’s browser would listen to {hostName}’s own microphone to notice questions asked by name. It uses the
            browser’s speech service. Your microphone is not used, and no text is saved.
          </p>
          <div className="row flow">
            <button onClick={() => p.setFlag({ listen: false })}>No</button>
            <button className="blue" onClick={() => p.setFlag({ listen: true })}>
              Yes, that’s okay
            </button>
          </div>
        </section>
      </div>
    );
  const s = host && p.suggestion;
  const target = s && people.find((q) => q.userId === s.targetId);
  if (!target) return null;
  return (
    <div className="askLayer">
      <section className="requestCard" aria-label="Suggested question">
        <div className="row spread">
          <span role="status">
            {s.targets.length > 1 ? "More than one person has that name" : `Keep track of ${target.userName.split(" ")[0]}’s reply to this?`}
          </span>
          <Icon label="Dismiss suggestion" onClick={() => p.suggest(null)}>
            <X size={18} />
          </Icon>
        </div>
        <h2 className="copy">{s.question}</h2>
        <div className="row flow">
          <button onClick={() => { edit(s); p.suggest(null); }}>
            {s.targets.length > 1 ? "Choose who" : "Edit first"}
          </button>
          {s.targets.length === 1 && (
            <button className="blue" onClick={async () => {
              if (await p.ask({ targetId: s.targetId, kind: "answer", question: s.question, spoken: s.spoken, seconds: 120 })) p.suggest(null);
            }}>
              Send to {target.userName.split(" ")[0]}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
