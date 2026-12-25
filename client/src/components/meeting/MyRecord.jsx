import RecordEntry from "./RecordEntry";

export default function MyRecord({ participation: p, hostName }) {
  return (
    <>
      {!p.requests.length && (
        <p>
          Nothing has been asked of you. If {hostName} asks you something, it shows up here for both of you. Staying quiet
          is never recorded.
        </p>
      )}
      {p.requests.toReversed().map((r) => (
        <RecordEntry key={r.id} request={r} mine correct={(id, text) => p.act("note", { id, text })} />
      ))}
      <label className="check">
        <input type="checkbox" checked={!!p.flags.delegate} onChange={(e) => p.setFlag({ delegate: e.target.checked })} />
        <span>
          An AI assistant is answering for me
          <small>Everyone sees a label next to your name. Its replies are not counted as yours.</small>
        </span>
      </label>
    </>
  );
}
