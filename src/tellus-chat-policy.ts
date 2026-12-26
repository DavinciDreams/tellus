import type { WorldChatChannel, WorldChatMessage } from "./world-protocol";
import type { DirectMessage, DirectMessagePrincipal, DirectMessageThreadSummary } from "./tellus-social-client";

// A malformed or incomplete recipient must never turn a private send into a broadcast.
export function chatRoute(channel: unknown, recipientId?: unknown, recipientName?: unknown): WorldChatChannel | null {
  if (channel === "dm") return typeof recipientId === "string" && recipientId.trim() ? "dm" : null;
  if (recipientId !== undefined || recipientName !== undefined) return null;
  if (channel === undefined || channel === "world") return "world";
  return channel === "nearby" ? "nearby" : null;
}

export function addressedToVisitor(message: WorldChatMessage, self?: string): boolean {
  if (message.channel !== "dm") return true;
  return Boolean(self && message.recipientId?.trim() &&
    (message.visitorId === self || message.recipientId.trim() === self));
}

export function validChatTarget(
  target: { durable?: boolean; worldId?: string } | null, worldId: string,
): boolean {
  return Boolean(target && (target.durable || (worldId && target.worldId === worldId)));
}

/** Generic observations include only public chat. DM reads must be explicit. */
export function chatVisible(
  message: WorldChatMessage,
  self: string | undefined,
  position: { x: number; z: number } | undefined,
  channel?: WorldChatChannel,
  counterpart?: string,
  radius = 36,
): boolean {
  if (channel && message.channel !== channel) return false;
  if (message.channel === "dm") {
    if (channel !== "dm" || !addressedToVisitor(message, self)) return false;
    return !counterpart || (message.visitorId === self ? message.recipientId : message.visitorId) === counterpart;
  }
  if (message.channel === "nearby") {
    return Boolean(position && message.position &&
      Math.hypot(message.position.x - position.x, message.position.z - position.z) <= radius);
  }
  return message.channel === "world";
}

export function inConversation(message: DirectMessage, accountId: string, target: DirectMessagePrincipal): boolean {
  const self = (p: DirectMessagePrincipal) => p.kind === "account" && p.id === accountId;
  const other = (p: DirectMessagePrincipal) => p.kind === target.kind && p.id === target.id;
  return (self(message.sender) && other(message.recipient)) || (self(message.recipient) && other(message.sender));
}

// A send can finish while a page is still loading. Keep it exactly once.
export function mergeConversation(current: DirectMessage[], received: DirectMessage[]): DirectMessage[] {
  const byId = new Map(current.map((message) => [message.messageId, message]));
  for (const message of received) byId.set(message.messageId, message);
  return [...byId.values()].sort((a, b) => a.sentAtMs - b.sentAtMs).slice(-50);
}

export function markFetchedRead(threads: DirectMessageThreadSummary[], messages: DirectMessage[], accountId: string) {
  // Match Hyades' inbound read cursor. An outgoing-only page cannot acknowledge
  // earlier replies, and a newer inbox event must survive a stale page response.
  return threads.map((thread) => {
    const page = messages.filter((message) => message.threadId === thread.threadId &&
      inConversation(message, accountId, thread.counterpart));
    return page.some((message) => message.messageId === thread.lastMessageId) &&
      page.some((message) => message.recipient.kind === "account" && message.recipient.id === accountId)
      ? { ...thread, unreadCount: 0 }
      : thread;
  });
}
