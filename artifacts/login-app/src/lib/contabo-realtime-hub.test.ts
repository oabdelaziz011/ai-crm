import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSharedRealtimeHub, type RealtimeBusMessage } from "./contabo-realtime-hub.ts";

function sharedBus() {
  const listeners = new Set<(message: RealtimeBusMessage) => void>();
  return () => ({
    post(message: RealtimeBusMessage) {
      for (const listener of listeners) listener(message);
    },
    listen(handler: (message: RealtimeBusMessage) => void) {
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
  });
}

function queuedLeadership() {
  const waiting: Array<() => Promise<void>> = [];
  let active = false;
  const startNext = () => {
    if (active) return;
    const next = waiting.shift();
    if (!next) return;
    active = true;
    void next().finally(() => {
      active = false;
      startNext();
    });
  };
  return (run: () => Promise<void>) => {
    waiting.push(run);
    startNext();
  };
}

describe("shared realtime hub", () => {
  it("opens one stream for many channel subscribers", () => {
    let opens = 0;
    let closed = 0;
    let emit: ((data: string) => void) | null = null;
    const hub = createSharedRealtimeHub({
      getUrl: () => "http://localhost/realtime",
      openStream: (_url, handlers) => {
        opens += 1;
        emit = handlers.onMessage;
        handlers.onOpen();
        return {
          close() {
            closed += 1;
          },
        };
      },
      requestLeadership: (run) => {
        void run();
      },
      createBus: () => null,
    });

    const seen: string[] = [];
    const first = hub.subscribe({
      bindings: [{ table: "notifications", callback: (payload) => seen.push(`a:${String(payload.table)}`) }],
    });
    const second = hub.subscribe({
      bindings: [{ table: "conversation_messages", callback: (payload) => seen.push(`b:${String(payload.table)}`) }],
    });

    assert.equal(opens, 1);
    assert.equal(hub.activeStreams(), 1);
    emit?.(JSON.stringify({
      table: "notifications",
      type: "INSERT",
      recordId: "n1",
      companyId: "c1",
      new: { id: "n1" },
    }));
    emit?.(JSON.stringify({
      table: "conversation_messages",
      type: "INSERT",
      recordId: "m1",
      companyId: "c1",
      new: { id: "m1" },
    }));
    assert.deepEqual(seen, ["a:notifications", "b:conversation_messages"]);

    first();
    assert.equal(closed, 0);
    second();
    assert.equal(closed, 1);
    assert.equal(hub.activeStreams(), 0);
  });

  it("does not open a BroadcastChannel outside the browser", () => {
    const before = process._getActiveHandles().filter((item) => item?.constructor?.name === "MessagePort").length;
    const hub = createSharedRealtimeHub({
      getUrl: () => null,
    });
    const after = process._getActiveHandles().filter((item) => item?.constructor?.name === "MessagePort").length;
    assert.equal(typeof window, "undefined");
    assert.equal(after, before);
    assert.equal(hub.activeStreams(), 0);
    hub.dispose();
  });

  it("lets one leader serve a follower tab and reconnects after a token refresh", async () => {
    const createBus = sharedBus();
    const leadership = queuedLeadership();
    let leaderUrl = "http://localhost/realtime?token=old";
    let followerUrl = "http://localhost/realtime?token=old";
    const opened: string[] = [];
    let emit: ((data: string) => void) | null = null;
    let closed = 0;

    const leader = createSharedRealtimeHub({
      getUrl: () => leaderUrl,
      requestLeadership: leadership,
      createBus,
      openStream: (url, handlers) => {
        opened.push(url);
        emit = handlers.onMessage;
        handlers.onOpen();
        return { close() { closed += 1; } };
      },
    });
    const follower = createSharedRealtimeHub({
      getUrl: () => followerUrl,
      requestLeadership: leadership,
      createBus,
      openStream: () => {
        throw new Error("follower_opened_stream");
      },
    });

    const leaderSeen: string[] = [];
    const followerSeen: string[] = [];
    const stopLeader = leader.subscribe({
      bindings: [{ callback: (payload) => leaderSeen.push(String(payload.table)) }],
    });
    const stopFollower = follower.subscribe({
      bindings: [{ callback: (payload) => followerSeen.push(String(payload.table)) }],
    });

    assert.deepEqual(opened, ["http://localhost/realtime?token=old"]);
    emit?.(JSON.stringify({
      table: "notifications",
      type: "INSERT",
      recordId: "n1",
      companyId: "c1",
      new: { id: "n1" },
    }));
    assert.deepEqual(leaderSeen, ["notifications"]);
    assert.deepEqual(followerSeen, ["notifications"]);

    followerUrl = "http://localhost/realtime?token=new";
    leaderUrl = "http://localhost/realtime?token=new";
    follower.reconnect();
    assert.deepEqual(opened, [
      "http://localhost/realtime?token=old",
      "http://localhost/realtime?token=new",
    ]);
    assert.equal(closed, 1);
    assert.equal(leader.activeStreams(), 1);
    assert.equal(follower.activeStreams(), 0);

    leaderUrl = "";
    leader.reconnect();
    assert.equal(leader.activeStreams(), 0);

    stopFollower();
    stopLeader();
    leader.dispose();
    follower.dispose();
  });

  it("hands leadership to the next tab and falls back safely without a bus", async () => {
    const leadership = queuedLeadership();
    let opens = 0;
    const leader = createSharedRealtimeHub({
      getUrl: () => "http://localhost/realtime",
      requestLeadership: leadership,
      createBus: () => null,
      openStream: (_url, handlers) => {
        opens += 1;
        handlers.onOpen();
        return { close() {} };
      },
    });
    const follower = createSharedRealtimeHub({
      getUrl: () => "http://localhost/realtime",
      requestLeadership: leadership,
      createBus: () => null,
      openStream: (_url, handlers) => {
        opens += 1;
        handlers.onOpen();
        return { close() {} };
      },
    });
    const stopLeader = leader.subscribe({ bindings: [{ callback() {} }] });
    const stopFollower = follower.subscribe({ bindings: [{ callback() {} }] });
    assert.equal(opens, 1);
    stopLeader();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(opens, 2);
    assert.equal(follower.activeStreams(), 1);
    stopFollower();
    leader.dispose();
    follower.dispose();
  });

  it("reconnects after a stream error without opening a duplicate stream", async () => {
    let opens = 0;
    let fail: (() => void) | null = null;
    const hub = createSharedRealtimeHub({
      getUrl: () => "http://localhost/realtime",
      requestLeadership: (run) => {
        void run();
      },
      createBus: () => null,
      openStream: (_url, handlers) => {
        opens += 1;
        fail = handlers.onError;
        handlers.onOpen();
        return { close() {} };
      },
    });
    const stop = hub.subscribe({ bindings: [{ callback() {} }] });
    assert.equal(opens, 1);
    fail?.();
    assert.equal(hub.activeStreams(), 0);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    assert.equal(opens, 2);
    assert.equal(hub.activeStreams(), 1);
    stop();
    hub.dispose();
  });
});
