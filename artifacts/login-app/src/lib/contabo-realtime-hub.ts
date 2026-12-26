export type RealtimeBinding = {
  table?: string;
  callback: (payload: Record<string, unknown>) => void;
};

export type RealtimeSubscriber = {
  bindings: RealtimeBinding[];
  onStatus?: (status: string) => void;
};

export type RealtimeStream = {
  close: () => void;
};

export type RealtimeHubDeps = {
  getUrl: () => string | null;
  openStream: (
    url: string,
    handlers: {
      onOpen: () => void;
      onError: () => void;
      onMessage: (data: string) => void;
    },
  ) => RealtimeStream;
  requestLeadership?: (run: () => Promise<void>) => void;
  createBus?: () => {
    post: (message: RealtimeBusMessage) => void;
    listen: (handler: (message: RealtimeBusMessage) => void) => () => void;
  } | null;
};

export type RealtimeBusMessage =
  | { kind: "hello" }
  | { kind: "reauth" }
  | { kind: "status"; status: string }
  | { kind: "event"; data: string };

type RealtimeEvent = {
  table: string;
  type: string;
  recordId: string;
  companyId: string;
  new?: Record<string, unknown> | null;
  old?: Record<string, unknown> | null;
};

const LEASE_KEY = "valueor.realtime.leader";
const LEASE_TTL_MS = 5_000;

function deliver(subscribers: Set<RealtimeSubscriber>, raw: string) {
  let event: RealtimeEvent;
  try {
    event = JSON.parse(raw) as RealtimeEvent;
  } catch {
    return;
  }
  for (const subscriber of subscribers) {
    for (const binding of subscriber.bindings) {
      if (binding.table && binding.table !== event.table) continue;
      binding.callback({
        eventType: event.type,
        new: event.new ?? { id: event.recordId, company_id: event.companyId },
        old: event.old ?? null,
        schema: "public",
        table: event.table,
      });
    }
  }
}

function notify(subscribers: Set<RealtimeSubscriber>, status: string) {
  for (const subscriber of subscribers) subscriber.onStatus?.(status);
}

function browserStream(
  url: string,
  handlers: { onOpen: () => void; onError: () => void; onMessage: (data: string) => void },
): RealtimeStream {
  const source = new EventSource(url);
  source.onopen = () => handlers.onOpen();
  source.onerror = () => handlers.onError();
  source.onmessage = (message) => handlers.onMessage(String(message.data ?? ""));
  return { close: () => source.close() };
}

function browserBus() {
  // BroadcastChannel is a browser cross-tab bus. Node also defines it, and a
  // referenced MessagePort keeps the process alive after tests import this client.
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel("valueor.realtime");
  return {
    post(message: RealtimeBusMessage) {
      channel.postMessage(message);
    },
    listen(handler: (message: RealtimeBusMessage) => void) {
      const listener = (event: MessageEvent<RealtimeBusMessage>) => handler(event.data);
      channel.addEventListener("message", listener);
      return () => channel.removeEventListener("message", listener);
    },
  };
}

function readLease(): { owner: string; expires: number } | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(LEASE_KEY) ?? "null") as { owner?: string; expires?: number } | null;
    if (!parsed?.owner || typeof parsed.expires !== "number") return null;
    return { owner: parsed.owner, expires: parsed.expires };
  } catch {
    return null;
  }
}

function browserLeadership(run: () => Promise<void>) {
  if (typeof window === "undefined") {
    void run();
    return;
  }
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    void navigator.locks.request("valueor.realtime.leader", async () => {
      await run();
    });
    return;
  }
  if (typeof localStorage === "undefined") {
    void run();
    return;
  }
  const owner = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let stopped = false;
  const claim = () => {
    const now = Date.now();
    const current = readLease();
    if (current && current.owner !== owner && current.expires > now) return false;
    localStorage.setItem(LEASE_KEY, JSON.stringify({ owner, expires: now + LEASE_TTL_MS }));
    return readLease()?.owner === owner;
  };
  const attempt = () => {
    if (stopped) return;
    if (!claim()) {
      setTimeout(attempt, 1_000);
      return;
    }
    const renew = setInterval(() => {
      if (!stopped) claim();
    }, 2_000);
    void run().finally(() => {
      stopped = true;
      clearInterval(renew);
      const current = readLease();
      if (current?.owner === owner) localStorage.removeItem(LEASE_KEY);
    });
  };
  attempt();
}

export function createSharedRealtimeHub(overrides: Partial<RealtimeHubDeps> & Pick<RealtimeHubDeps, "getUrl">) {
  const getUrl = overrides.getUrl;
  const openStream = overrides.openStream ?? browserStream;
  const requestLeadership = overrides.requestLeadership ?? browserLeadership;
  const createBus = overrides.createBus ?? browserBus;
  const subscribers = new Set<RealtimeSubscriber>();
  const bus = createBus();
  let stream: RealtimeStream | null = null;
  let leader = false;
  let connected = false;
  let leadershipRequested = false;
  let releaseLeader: (() => void) | null = null;
  let openedUrl: string | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let opening = false;

  const clearReconnect = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  const stopStream = () => {
    clearReconnect();
    stream?.close();
    stream = null;
    connected = false;
    openedUrl = null;
    opening = false;
  };

  const openLeaderStream = () => {
    if (!leader || subscribers.size === 0) {
      stopStream();
      return;
    }
    const url = getUrl();
    if (!url) {
      stopStream();
      notify(subscribers, "CLOSED");
      bus?.post({ kind: "status", status: "CLOSED" });
      return;
    }
    if (stream && openedUrl === url) return;
    if (opening && openedUrl === url) return;
    stopStream();
    opening = true;
    openedUrl = url;
    stream = openStream(url, {
      onOpen: () => {
        opening = false;
        connected = true;
        notify(subscribers, "SUBSCRIBED");
        bus?.post({ kind: "status", status: "SUBSCRIBED" });
      },
      onError: () => {
        opening = false;
        connected = false;
        notify(subscribers, "CHANNEL_ERROR");
        bus?.post({ kind: "status", status: "CHANNEL_ERROR" });
        stream?.close();
        stream = null;
        openedUrl = null;
        if (!leader || subscribers.size === 0 || !getUrl()) return;
        clearReconnect();
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          openLeaderStream();
        }, 1_000);
      },
      onMessage: (data) => {
        deliver(subscribers, data);
        bus?.post({ kind: "event", data });
      },
    });
  };

  const ensureLeadership = () => {
    if (leadershipRequested || subscribers.size === 0) return;
    leadershipRequested = true;
    requestLeadership(async () => {
      if (subscribers.size === 0) {
        leadershipRequested = false;
        return;
      }
      leader = true;
      openLeaderStream();
      await new Promise<void>((resolve) => {
        releaseLeader = resolve;
      });
      leader = false;
      stopStream();
      releaseLeader = null;
      leadershipRequested = false;
      if (subscribers.size > 0) ensureLeadership();
    });
  };

  const stopListening = bus?.listen((message) => {
    if (!message || typeof message !== "object") return;
    if (message.kind === "hello" && leader && connected) {
      bus.post({ kind: "status", status: "SUBSCRIBED" });
      return;
    }
    if (message.kind === "reauth" && leader) {
      openLeaderStream();
      return;
    }
    if (leader) return;
    if (message.kind === "status") {
      connected = message.status === "SUBSCRIBED";
      notify(subscribers, message.status);
      return;
    }
    if (message.kind === "event") deliver(subscribers, message.data);
  }) ?? null;

  const sync = () => {
    if (subscribers.size === 0) {
      stopStream();
      if (leader) releaseLeader?.();
      return;
    }
    ensureLeadership();
    if (leader) openLeaderStream();
    else bus?.post({ kind: "hello" });
  };

  return {
    subscribe(subscriber: RealtimeSubscriber) {
      subscribers.add(subscriber);
      sync();
      if (connected) subscriber.onStatus?.("SUBSCRIBED");
      return () => {
        subscribers.delete(subscriber);
        sync();
      };
    },
    reconnect() {
      if (leader) openLeaderStream();
      else bus?.post({ kind: "reauth" });
    },
    activeStreams() {
      return stream ? 1 : 0;
    },
    dispose() {
      subscribers.clear();
      stopStream();
      if (leader) releaseLeader?.();
      stopListening?.();
    },
  };
}
