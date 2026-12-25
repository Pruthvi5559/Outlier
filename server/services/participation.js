import { sql } from "../config/db.js";
import { classify, decide } from "./participationRules.js";

export const retentionDays = Number(process.env.PARTICIPATION_RETENTION_DAYS) || 30;
const kinds = ["answer", "update", "task", "device"];
const windows = [60, 120, 300];
const declarations = ["more_time", "technical", "away"];
const hostLabels = ["answered", "reasoned", "acknowledged", "clarification", "confirmed"];
const validId = (id) => typeof id === "string" && /^\d{1,18}$/.test(id);
const clean = (value, max) => (typeof value === "string" && value.trim().length <= max ? value.trim() : null);

// The host and the person asked read the same row, so neither sees a different
// version of events. A question left open when the meeting ends is withdrawn.
export async function records(meetingId, { id = null, user = null } = {}) {
  return sql`SELECT r.id::text AS id, r.version, r.kind, r.question, r.spoken, r.evidence, r.response, r.note, r.step,
    CASE WHEN r.state='open' AND m.status<>'active' THEN 'withdrawn' ELSE r.state END AS state,
    r.created_at AS "askedAt", round(extract(epoch FROM r.deadline-r.created_at))::int AS seconds,
    r.target_user_id AS "targetId", COALESCE(p.name,'Deleted account') AS "targetName",
    COALESCE((SELECT json_agg(json_build_object('type',e.type,'detail',e.detail,'at',e.created_at) ORDER BY e.id)
      FROM participation_events e WHERE e.request_id=r.id),'[]') AS events
    FROM participation_requests r JOIN meetings m ON m.id=r.meeting_id
    LEFT JOIN LATERAL (SELECT name FROM meeting_participants
      WHERE meeting_id=r.meeting_id AND user_id=r.target_user_id ORDER BY id LIMIT 1) p ON true
    WHERE r.meeting_id=${meetingId} AND (${id}::bigint IS NULL OR r.id=${id}::bigint)
      AND (${user}::text IS NULL OR r.target_user_id=${user}::text)
    ORDER BY r.id`;
}

// Delivered questions with no recorded reply. A person's correction takes the
// entry out of the count until the host has looked at it.
export async function missed(meetingId, user) {
  const [row] = await sql`SELECT count(*)::int AS total FROM participation_requests
    WHERE meeting_id=${meetingId} AND target_user_id=${user} AND state='no_response'
    AND note IS NULL AND kind<>'device'`;
  return row.total;
}

// Returns the new id, or false when the request is invalid or the person
// already has an open question.
export async function ask(room, meetingId, host, { targetId, kind, question = "", spoken = false, seconds = 120 }) {
  const text = clean(question, 300);
  if (typeof targetId !== "string" || !kinds.includes(kind) || !windows.includes(seconds)) return false;
  if (text === null || typeof spoken !== "boolean") return false;
  if (kind !== "device" && !text && !spoken) return false;
  if (kind === "device" && (await missed(meetingId, targetId)) < 3) return false;
  const [row] = await sql`WITH added AS (
      INSERT INTO participation_requests(meeting_id,target_user_id,created_by,kind,question,spoken,deadline)
      SELECT m.id,s.user_id,m.host_id,${kind},${text},${spoken && kind !== "device"}::boolean,
        clock_timestamp()+${seconds}::int*interval '1 second'
      FROM meetings m JOIN meeting_seats s ON s.room=m.meeting_id
      WHERE m.meeting_id=${room} AND m.status='active' AND m.host_id=${host}
        AND s.user_id=${targetId} AND s.user_id<>m.host_id
        AND s.expires_at>clock_timestamp() AND NOT (s.peer ? 'removed')
      LIMIT 1 ON CONFLICT DO NOTHING RETURNING id
    ) INSERT INTO participation_events(request_id,type) SELECT id,'asked' FROM added RETURNING request_id::text AS id`;
  return row?.id ?? false;
}

// Delivery evidence comes from the participant's own browser. It protects
// honest people from unfair records and is not a security control.
export async function receipt(id, user, { type, quality = null }) {
  if (!validId(id) || !["ack", "shown", "dropped", "audio"].includes(type)) return false;
  if (quality !== null && !(quality >= 0 && quality <= 1)) return false;
  const value = type === "audio" ? quality : new Date().toISOString();
  const rows = await sql`WITH changed AS (
      UPDATE participation_requests SET version=version+1,
        evidence=evidence || ${JSON.stringify({ [type]: value })}::jsonb
      WHERE id=${id}::bigint AND target_user_id=${user} AND state='open' AND NOT (evidence ? ${type}::text)
      RETURNING id
    ) INSERT INTO participation_events(request_id,type,detail)
      SELECT id,${type}::text,${JSON.stringify({ quality })}::jsonb FROM changed RETURNING request_id`;
  return rows.length > 0;
}

// Pressing something on the card proves it was on screen, even if that receipt is still in flight.
async function saveReply(id, user, response, state, allowed, seen = true) {
  const rows = await sql`WITH changed AS (
      UPDATE participation_requests r SET version=r.version+1,state=${state},closed_at=clock_timestamp(),
        response=${JSON.stringify(response)}::jsonb,
        evidence=CASE WHEN ${seen}::boolean AND NOT (r.evidence ? 'shown')
          THEN r.evidence || jsonb_build_object('shown',${new Date().toISOString()}::text) ELSE r.evidence END
      FROM meetings m WHERE r.id=${id}::bigint AND r.target_user_id=${user} AND r.state=ANY(${allowed}::text[])
        AND m.id=r.meeting_id AND m.status='active' RETURNING r.id
    ) INSERT INTO participation_events(request_id,type,detail)
      SELECT id,'replied',${JSON.stringify(response)}::jsonb FROM changed RETURNING request_id`;
  return rows.length > 0;
}

export async function respond(id, user, { type, text = "" }, assistant = false) {
  const reply = clean(text, 1000);
  if (!validId(id) || reply === null) return false;
  if (!["text", "voice", "clarify", ...declarations].includes(type) || (type === "text" && !reply)) return false;
  const [request] = await sql`SELECT kind,question FROM participation_requests
    WHERE id=${id}::bigint AND target_user_id=${user}`;
  if (!request || request.kind === "device") return false;
  const label =
    type === "text" ? classify(reply, request) : type === "clarify" ? "clarification" : type === "voice" ? "spoke" : type;
  const state = declarations.includes(type) ? "declared" : assistant ? "assistant" : "responded";
  // Late replies are welcome. Only a withdrawn question is closed for good.
  return saveReply(id, user, { type, label, text: reply }, state, [
    "open", "no_response", "uncertain", "unreachable", "declared", "assistant", "responded",
  ], type !== "voice");
}

// Any channel counts, so a chat message while a question is open is a reply to it.
export async function respondInChat(meetingId, user, text, assistant) {
  const [request] = await sql`SELECT id::text AS id,kind,question FROM participation_requests
    WHERE meeting_id=${meetingId} AND target_user_id=${user} AND state='open' AND kind<>'device'`;
  if (!request) return false;
  const response = { type: "chat", label: classify(text, request), text: text.slice(0, 1000) };
  return (await saveReply(request.id, user, response, assistant ? "assistant" : "responded", ["open"], false)) && request.id;
}

export async function confirmDevice(id, user) {
  return saveReply(id, user, { type: "device", label: "device" }, "responded", ["open", "no_response"]);
}

export async function declineDevice(id, user) {
  return validId(id) && saveReply(id, user, { type: "declined", label: "declined" }, "declared", ["open", "no_response"]);
}

export async function review(id, meetingId, { action, label }) {
  if (!validId(id)) return false;
  if (action === "withdraw") {
    const rows = await sql`WITH changed AS (
        UPDATE participation_requests SET version=version+1,state='withdrawn',closed_at=clock_timestamp()
        WHERE id=${id}::bigint AND meeting_id=${meetingId} AND state='open' RETURNING id
      ) INSERT INTO participation_events(request_id,type) SELECT id,'withdrawn' FROM changed RETURNING request_id`;
    return rows.length > 0;
  }
  if (action !== "label" || !hostLabels.includes(label)) return false;
  const rows = await sql`WITH changed AS (
      UPDATE participation_requests SET version=version+1,state='responded',closed_at=clock_timestamp(),
        response=COALESCE(response,'{"type":"host"}') || ${JSON.stringify({ label, byHost: true })}::jsonb
      WHERE id=${id}::bigint AND meeting_id=${meetingId} AND state<>'withdrawn' AND kind<>'device' RETURNING id
    ) INSERT INTO participation_events(request_id,type,detail)
      SELECT id,'labelled',${JSON.stringify({ label })}::jsonb FROM changed RETURNING request_id`;
  return rows.length > 0;
}

export async function addNote(id, meetingId, user, value) {
  const note = clean(value, 500);
  if (!validId(id) || note === null) return false;
  const rows = await sql`WITH changed AS (
      UPDATE participation_requests SET version=version+1,note=${note || null}
      WHERE id=${id}::bigint AND meeting_id=${meetingId} AND target_user_id=${user} AND state<>'open' RETURNING id
    ) INSERT INTO participation_events(request_id,type,detail)
      SELECT id,'corrected',${JSON.stringify({ text: note })}::jsonb FROM changed RETURNING request_id`;
  return rows.length > 0;
}

// Deadlines live in the table, so any server can settle them after a restart.
// The state check in the update lets a late reply or another server win.
export async function settle(rooms) {
  const due = await sql`SELECT r.id::text AS id,r.meeting_id,r.target_user_id,r.kind,r.spoken,r.evidence,
    m.meeting_id AS room,m.host_id FROM participation_requests r JOIN meetings m ON m.id=r.meeting_id
    WHERE r.state='open' AND m.status='active' AND r.deadline<=clock_timestamp() AND m.meeting_id=ANY(${rooms}::text[])
    ORDER BY r.id LIMIT 100`;
  const settled = [];
  for (const row of due) {
    const { state, reason = null } = decide(row);
    const step =
      state === "no_response" && row.kind !== "device" ? 1 + (await missed(row.meeting_id, row.target_user_id)) : 0;
    const rows = await sql`WITH changed AS (
        UPDATE participation_requests SET version=version+1,state=${state},step=${step},closed_at=clock_timestamp(),
          evidence=evidence || ${JSON.stringify({ reason })}::jsonb
        WHERE id=${row.id}::bigint AND state='open' RETURNING id
      ) INSERT INTO participation_events(request_id,type,detail)
        SELECT id,'settled',${JSON.stringify({ state, reason })}::jsonb FROM changed RETURNING request_id`;
    if (rows.length) settled.push(row);
  }
  return settled;
}

export async function forgetOld() {
  await sql`DELETE FROM participation_requests WHERE created_at<now()-${retentionDays}::int*interval '1 day'`;
}

export async function decisions(meetingId) {
  return sql`SELECT id::text AS id,topic,choice,created_at AS at FROM meeting_decisions
    WHERE meeting_id=${meetingId} ORDER BY id`;
}

export async function decideTopic(meetingId, { topic, choice, remove }) {
  if (remove !== undefined) {
    if (!validId(remove)) return false;
    const rows = await sql`DELETE FROM meeting_decisions WHERE id=${remove}::bigint AND meeting_id=${meetingId} RETURNING id`;
    return rows.length > 0;
  }
  const [name, value] = [clean(topic, 60), clean(choice, 160)];
  if (!name || !value) return false;
  await sql`INSERT INTO meeting_decisions(meeting_id,topic,choice) VALUES(${meetingId},${name},${value})`;
  return true;
}
