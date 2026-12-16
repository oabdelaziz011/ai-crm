export type RealtimeEvent = {
  companyId: string;
  table: string;
  type: "INSERT" | "UPDATE" | "DELETE";
  recordId: string;
  new?: Record<string, unknown> | null;
  old?: Record<string, unknown> | null;
};

type Listener = (event: RealtimeEvent) => void;

/** In-process company-scoped event hub. Production cutover can later attach Postgres LISTEN/NOTIFY. */
export class CompanyRealtimeHub {
  private readonly listeners = new Map<string, Set<Listener>>();

  subscribe(companyId: string, listener: Listener): () => void {
    const key = companyId.trim();
    if (!key) throw new Error("company_id_required");
    const set = this.listeners.get(key) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(key, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(key);
    };
  }

  publish(event: RealtimeEvent): number {
    const set = this.listeners.get(event.companyId);
    if (!set) return 0;
    for (const listener of set) listener(event);
    return set.size;
  }
}

export function realtimeNotifyPayload(event: RealtimeEvent): string {
  return JSON.stringify(event);
}
