import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { socket } from "../config/socket";
import { audioMonitor } from "../lib/deliveryStats";
import { spotQuestion, staleDecision } from "../lib/participation";
import { chime } from "./useAdmission";
import { useListening } from "./useListening";

const unanswered = ["open", "no_response", "unreachable", "uncertain"];

export function useParticipation(roomId, { host, user, rtc }) {
  const { admitted, status, speaking, remoteUsers, audioEnabled } = rtc;
  const [requests, setRequests] = useState([]);
  const [decisions, setDecisions] = useState([]);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState([]);
  const [engaged, setEngaged] = useState([]);
  const [suggestion, suggest] = useState(null);
  const [nudge, setNudge] = useState(null);
  const [flags, setFlags] = useState({});
  const userId = user.id;

  const call = useCallback(
    (action, data) =>
      socket.connected
        ? socket.timeout(8000).emitWithAck("participation-" + action, { roomId, ...data }).catch(() => false)
        : Promise.resolve(false),
    [roomId],
  );
  const act = useCallback(
    async (action, data) => {
      const ok = await call(action, data);
      if (!ok) toast.error("Not confirmed. Check your connection and try again.", { id: "participation" });
      return ok;
    },
    [call],
  );
  // Rows carry a version, so a delayed update never replaces a newer one.
  // Cards seen while open stay up after a reply, to show what the host sees.
  const merge = useCallback((rows) => {
    const open = rows.filter((r) => r.state === "open" && r.targetId === userId).map((r) => r.id);
    if (open.length) setEngaged((old) => [...new Set([...old, ...open])]);
    setRequests((old) => {
      const next = new Map(old.map((r) => [r.id, r]));
      for (const row of rows) if (!(next.get(row.id)?.version > row.version)) next.set(row.id, row);
      return [...next.values()].sort((a, b) => a.id - b.id);
    });
  }, [userId]);

  useEffect(() => {
    const update = (request) => merge([request]);
    const decided = (list) => {
      setDecisions((old) => {
        const latest = list.at(-1);
        if (latest && +latest.id > +(old.at(-1)?.id || 0))
          toast(`${latest.topic}: ${latest.choice}`, { id: "decision", duration: 5000 });
        return list;
      });
    };
    socket.on("participation-update", update);
    socket.on("participation-decisions", decided);
    return () => {
      socket.off("participation-update", update);
      socket.off("participation-decisions", decided);
    };
  }, [merge]);

  const own = useRef(flags);
  useEffect(() => {
    own.current = flags;
  }, [flags]);
  useEffect(() => {
    if (!admitted) return;
    let alive = true,
      timer;
    async function load() {
      const data = await call("state");
      if (!alive) return;
      setFailed(!data);
      if (!data) return void (timer = setTimeout(load, 3000));
      merge(data.requests);
      setDecisions(data.decisions);
    }
    load();
    // A new connection takes a new seat, so repeat what this person chose.
    if (Object.keys(own.current).length) call("flags", own.current);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [admitted, call, merge]);

  async function setFlag(patch) {
    if (await act("flags", patch)) setFlags((old) => ({ ...old, ...patch }));
  }

  // Requests put to this person.
  const latest = useMemo(() => requests.findLast((r) => r.targetId === userId), [requests, userId]);
  const card =
    latest && latest.state !== "withdrawn" && !hidden.includes(latest.id) &&
    ((unanswered.includes(latest.state) && !latest.note) || engaged.includes(latest.id)) ? latest : null;
  const openId = card?.state === "open" ? card.id : null;
  const hide = useCallback((id) => setHidden((old) => [...old, id]), []);

  const monitor = useRef(null);
  const people = useRef(remoteUsers);
  useEffect(() => {
    people.current = remoteUsers;
  }, [remoteUsers]);
  useEffect(() => {
    if (host || !admitted) return;
    monitor.current = audioMonitor(() => people.current.find((p) => p.isHost && p.audioTrack)?.audioTrack);
    return () => monitor.current.stop();
  }, [host, admitted]);

  const pendingId = latest?.state === "open" ? latest.id : null;
  const spoken = latest?.spoken;
  useEffect(() => {
    if (!pendingId || !admitted) return;
    call("receipt", { id: pendingId, type: "ack" });
    chime();
    if (spoken)
      monitor.current?.quality().then((quality) => call("receipt", { id: pendingId, type: "audio", quality }));
  }, [pendingId, spoken, admitted, call]);
  useEffect(() => {
    if (pendingId && status === "Reconnecting") call("receipt", { id: pendingId, type: "dropped" });
  }, [pendingId, status, call]);
  const shown = useCallback((id) => call("receipt", { id, type: "shown" }), [call]);

  // Speaking for a moment while a question is open counts as a reply, even if
  // the person never touches the card. Nothing about the speech is kept.
  const [aloud, answerAloud] = useState(null);
  const listenFor = card && (openId || (aloud === card.id && unanswered.concat("declared").includes(card.state)) ? card.id : null);
  const spokenFor = useRef(0);
  useEffect(() => {
    spokenFor.current = 0;
  }, [listenFor]);
  useEffect(() => {
    if (!listenFor || !speaking) return;
    const start = Date.now();
    const timer = setTimeout(
      () => call("respond", { id: listenFor, type: "voice" }),
      Math.max(0, 1500 - spokenFor.current),
    );
    return () => {
      clearTimeout(timer);
      spokenFor.current += Date.now() - start;
    };
  }, [listenFor, speaking, call]);

  // Picking up questions the host asks by name.
  const spot = useCallback((text, fromVoice) => {
    const guests = people.current.filter((p) => !p.isHost);
    const found = spotQuestion(text, guests);
    if (found) suggest({ ...found, question: found.question.slice(0, 300), targetId: found.targets[0], spoken: fromVoice, key: crypto.randomUUID() });
  }, []);
  const guests = remoteUsers.filter((p) => !p.isHost);
  const agreed = guests.filter((p) => p.listen).length;
  const heard = useCallback((text) => spot(text, true), [spot]);
  const listening = useListening(host && flags.listening && guests.length > 0 && agreed === guests.length && audioEnabled, heard);
  const hostListens = !host && remoteUsers.some((p) => p.isHost && p.listening);

  const nudged = useRef(new Set());
  function sent(text) {
    if (host) spot(text, false);
    const found = staleDecision(text, decisions);
    if (found && !nudged.current.has(found.current.id)) {
      nudged.current.add(found.current.id);
      setNudge(found);
    }
  }

  return {
    requests, decisions, failed, card, latest, shown, hide, act, flags, setFlag, aloud, answerAloud,
    suggestion, suggest, nudge, clearNudge: () => setNudge(null), sent,
    listening: { ...listening, wanted: !!flags.listening, agreed, total: guests.length },
    askToListen: hostListens && flags.listen === undefined,
    hostListens,
    async ask(data) {
      const ok = await call("ask", data);
      if (ok) toast.success("Sent", { id: "participation" });
      else toast.error("Not sent. They may have left or already have an open question.", { id: "participation" });
      return ok;
    },
    async respond(id, type, text) {
      const ok = await act("respond", { id, type, text });
      if (ok && text) sent(text);
      if (ok) setEngaged((old) => (old.includes(id) ? old : [...old, id]));
      return ok;
    },
  };
}
