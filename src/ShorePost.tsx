import { useState } from "react";
import type { WorldChatMessage } from "./world-protocol";
import { tellusWorldHttpUrl } from "./tellus-urls-identity";

export type Mark = { id: string; vessel: "boat" | "bottle"; position: { x: number; y: number; z: number };
  sentAt: number; arrivesAt: number; openedAt?: number };
type Reply = { marks: Mark[]; text?: string; error?: string };

export async function shoreRequest(visitor: string, action: string, value?: string): Promise<Reply> {
  const reply = await fetch(tellusWorldHttpUrl("shore") + "&visitorId=" + encodeURIComponent(visitor), {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ action, value }),
  });
  if (!reply.ok) throw new Error("Shore unavailable");
  const data = await reply.json();
  if (!Array.isArray(data?.marks)) throw new Error("Invalid reply");
  return data;
}

export function ShorePost({ visitor }: { visitor: string }) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [marks, setMarks] = useState<Mark[]>([]);
  async function act(action: string, value?: string) {
    setBusy(true);
    try {
      const response = await shoreRequest(visitor, action, value);
      if (response.error) { setNotice(response.error); return; }
      if (action === "look") {
        setMarks(response.marks);
        setNotice(response.marks.length ? "Approach within 5 m to read." : "No lanterns within 36 m.");
      } else {
        const mark = response.marks[0];
        setMarks(old => [mark, ...old.filter(m => m.id !== mark.id)]);
        if (action === "open") setNotice(response.text ?? "");
        else { setDraft(""); setNotice("Launched. Watch for a blinking lantern in about 8 seconds."); }
        window.dispatchEvent(new CustomEvent("tellus-shore-refresh"));
      }
    } catch { setNotice("Shore unavailable. Check nearby notes before retrying."); }
    finally { setBusy(false); }
  }
  return <details className="shore-post">
    <summary>Shore post · bottles &amp; paper boats</summary>
    <p>Leave a public note by the water. World chat announces the launch. Anyone nearby can open it.</p>
    <textarea aria-label="Public shore note" value={draft} disabled={busy} rows={3}
      onChange={e => setDraft(e.target.value)} placeholder="For the next visitor…" />
    <small>{draft.length}/800</small>
    <div>
      {(["bottle", "boat"] as const).map(kind =>
        <button key={kind} type="button" disabled={busy || !draft.trim() || draft.length > 800}
          onClick={() => void act(kind, draft)}>{kind === "boat" ? "Fold & float a boat" : "Send a bottle"}</button>)}
      <button type="button" disabled={busy} onClick={() => void act("look")}>Check lanterns</button>
    </div>
    <p role="status">{notice}</p>
    {marks.map(m => <button type="button" key={m.id} disabled={busy} onClick={() => void act("open", m.id)}>
      {m.vessel} · {Math.round(m.position.x)}, {Math.round(m.position.z)} · {m.openedAt ? "opened" :
        Date.now() < m.arrivesAt ? "drifting" : "unopened"}
    </button>)}
  </details>;
}

type Page = { messages: WorldChatMessage[]; previous: number };
export function WorldHistory() {
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function read(cursor: number) {
    setBusy(true);
    try {
      const response = await fetch(tellusWorldHttpUrl("history") + "&page=" + cursor,
        { cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error();
      const data: Page = await response.json();
      if (!Array.isArray(data.messages) || !Number.isInteger(data.previous)) throw new Error();
      setPage({ previous: data.previous, messages: data.messages.filter(m =>
        m.channel === "world" && !m.recipientId && !m.recipientName) });
      setError("");
    } catch { setError("History unavailable on this server."); }
    finally { setBusy(false); }
  }
  return <details className="shore-post" onToggle={e => {
    if (e.currentTarget.open && !page && !busy) void read(-1);
  }}>
    <summary>World history</summary>
    <div>
      <button type="button" disabled={busy || !page || page.previous < 0} onClick={() => page && void read(page.previous)}>Older</button>
      <button type="button" disabled={busy} onClick={() => void read(-1)}>Latest</button>
    </div>
    <p role="status">{busy ? "Loading…" : error}</p>
    {page?.messages.map((m, i) => <article key={i} className="mini-chat-entry world">
      <strong>{m.senderName || "Visitor"}</strong>
      <time>{new Date(m.createdAt).toLocaleString()}</time>
      <p>{m.text}</p>
    </article>)}
  </details>;
}
