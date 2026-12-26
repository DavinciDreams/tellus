import { describe, expect, it } from "vitest";
import type { WorldChatMessage } from "./world-protocol";
import {
  addressedToVisitor, chatRoute, chatVisible, inConversation, markFetchedRead, mergeConversation, validChatTarget,
} from "./tellus-chat-policy";
import { type DirectMessage, parseDirectMessageInbox, parseDirectMessagePage } from "./tellus-social-client";

const origin = { x: 0, y: 0, z: 0 };
const dm: WorldChatMessage = {
  channel: "dm", id: "m", visitorId: "visitor", recipientId: "me", text: "Hi", createdAt: "2020-01-01",
};

describe("world and agent chat audiences", () => {
  it("retains only durable recipients across world travel", () => {
    const target = { worldId: "main", durable: false };
    expect(validChatTarget(target, "main")).toBe(true);
    expect(validChatTarget(target, "garden")).toBe(false);
    expect(validChatTarget({}, "garden")).toBe(false);
    expect(validChatTarget(null, "garden")).toBe(false);
    expect(validChatTarget({ ...target, durable: true }, "garden")).toBe(true);
  });

  it("rejects incomplete or ambiguous sends instead of broadcasting them", () => {
    expect(chatRoute(undefined)).toBe("world");
    expect(chatRoute("nearby")).toBe("nearby");
    expect(chatRoute("dm", "agent:a")).toBe("dm");
    expect(chatRoute("dm", " ")).toBeNull();
    expect(chatRoute("private", "visitor")).toBeNull();
    expect(chatRoute(undefined, "visitor")).toBeNull();
    expect(chatRoute("world", undefined, "someone")).toBeNull();
  });

  it("keeps other visitors' DMs and unaddressed DMs out of the local log", () => {
    expect(addressedToVisitor(dm, "other")).toBe(false);
    expect(addressedToVisitor(dm)).toBe(false);
    expect(addressedToVisitor({ ...dm, recipientId: "" }, "visitor")).toBe(false);
    expect(addressedToVisitor(dm, "me")).toBe(true);
    expect(addressedToVisitor(dm, "visitor")).toBe(true);
  });

  it("excludes DMs from default agent observations and scopes explicit reads to the pair", () => {
    expect(chatVisible(dm, "me", origin)).toBe(false);
    expect(chatVisible(dm, "me", origin, "world")).toBe(false);
    expect(chatVisible(dm, "me", origin, "dm", "visitor")).toBe(true);
    expect(chatVisible(dm, "visitor", origin, "dm", "me")).toBe(true);
    expect(chatVisible(dm, "me", origin, "dm", "other")).toBe(false);
    expect(chatVisible(dm, "other", origin, "dm", "visitor")).toBe(false);
    expect(chatVisible({ ...dm, channel: "world", recipientId: undefined }, "me", origin)).toBe(true);
  });

  it("shows nearby messages within 36 m horizontally and requires a location", () => {
    const nearby: WorldChatMessage = { ...dm, channel: "nearby", recipientId: undefined };
    expect(chatVisible(nearby, "me", origin)).toBe(false);
    expect(chatVisible({ ...nearby, position: { x: 36, y: 88, z: 0 } }, "me", origin, "nearby")).toBe(true);
    expect(chatVisible({ ...nearby, position: { x: 36, y: 0, z: 1 } }, "me", origin, "nearby")).toBe(false);
  });
});

describe("durable conversations", () => {
  const sender = { kind: "account", id: "me" } as const;
  const recipient = { kind: "agent", id: "a" } as const;
  const message = { threadId: "t", messageId: "m", sender, recipient, text: "Hi", sentAtMs: 20 };
  const thread = {
    threadId: "t", counterpart: recipient, lastMessageId: "m", unreadCount: 2, lastMessageAtMs: 20,
  };

  it("checks both principal kinds and ids on incoming and outgoing messages", () => {
    expect(inConversation(message, "me", recipient)).toBe(true);
    expect(inConversation({ ...message, sender: recipient, recipient: sender }, "me", recipient)).toBe(true);
    expect(inConversation(message, "other", recipient)).toBe(false);
    expect(inConversation(message, "me", { kind: "account", id: "a" })).toBe(false);
  });

  it("keeps an in-flight send across a stale page and shows each message once", () => {
    const earlier = { ...message, messageId: "first", sentAtMs: 10 };
    expect(mergeConversation([message], [earlier])).toEqual([earlier, message]);
    expect(mergeConversation([message], [earlier, message])).toEqual([earlier, message]);
  });

  it("only clears unread for a page with an inbound reply and the latest message in that thread", () => {
    const newer = { ...thread, lastMessageId: "newer" };
    const inbound = { ...message, messageId: "reply", sender: recipient, recipient: sender };
    const unread = (messages: DirectMessage[]) =>
      markFetchedRead([thread, newer], messages, "me").map((item) => item.unreadCount);
    expect(unread([message])).toEqual([2, 2]);
    expect(unread([inbound])).toEqual([2, 2]);
    expect(unread([message, { ...inbound, threadId: "other" }])).toEqual([2, 2]);
    expect(unread([message, inbound])).toEqual([0, 2]);
    expect(unread([{ ...inbound, messageId: "m" }])).toEqual([0, 2]);
  });

  it("rejects invalid actor kinds and dates before rendering", () => {
    expect(parseDirectMessageInbox({ threads: [
      { ...thread, lastMessageAtMs: 1e30 }, { ...thread, counterpart: { kind: "unknown", id: "a" } },
    ] })).toEqual([]);
    expect(parseDirectMessagePage({ threadId: "t", messages: [{ ...message, sentAtMs: 1e30 }] }).messages).toEqual([]);
  });
});
