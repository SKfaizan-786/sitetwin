import { create } from "zustand";
import type { Snapshot, WorkOrder, Zone } from "./contracts";

type TwinEvent =
  | { type: "snapshot"; data: Snapshot }
  | { type: "zone"; data: Zone }
  | { type: "work_order" | "escalation"; data: WorkOrder };

type Connection = "connecting" | "live" | "reconnecting" | "unavailable";

export type TwinStore = {
  zones: Zone[]; orders: WorkOrder[]; clockOffset: number; connection: Connection;
  selectedZone: string | null;
  selectZone: (id: string | null) => void;
  setConnection: (connection: Connection) => void;
  apply: (event: TwinEvent) => void;
  reset: () => void;
};

function upsert<T extends {id: string}>(items: T[], item: T) {
  return items.some(({id}) => id === item.id)
    ? items.map((entry) => entry.id === item.id ? item : entry)
    : [...items, item];
}

const initial = {
  zones: [], orders: [], clockOffset: 0, connection: "connecting", selectedZone: null,
} satisfies Omit<TwinStore, "apply" | "reset" | "selectZone" | "setConnection">;

export const useTwin = create<TwinStore>((set) => ({
  ...initial,
  reset: () => set(initial),
  selectZone: (selectedZone) => set({selectedZone}),
  setConnection: (connection) => set({connection}),
  apply: (event) => set((state) => {
    if (event.type === "snapshot") return {
      zones: event.data.zones, orders: event.data.work_orders,
      clockOffset: Date.parse(event.data.server_time) - Date.now(), connection: "live",
    };
    if (event.type === "zone") return {zones: upsert(state.zones, event.data)};
    return {orders: upsert(state.orders, event.data)};
  }),
}));

export function parseFrame(raw: string): TwinEvent | null {
  let type = "";
  const data: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("event:")) type = line.slice(6).trim();
    if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (!["snapshot", "zone", "work_order", "escalation"].includes(type) || !data.length) return null;
  try {
    const value: unknown = JSON.parse(data.join("\n"));
    return value && typeof value === "object" ? {type, data: value} as TwinEvent : null;
  } catch {
    return null;
  }
}

export async function streamTwin(signal: AbortSignal) {
  let delay = 500;
  while (!signal.aborted) {
    try {
      const reply = await fetch("/api/backend/twin/stream", {signal, cache: "no-store"});
      if (reply.status === 401 || reply.status === 403) {
        useTwin.getState().setConnection("unavailable");
        return;
      }
      if (!reply.ok || !reply.body) throw new Error("Stream unavailable");
      const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      try {
        while (!signal.aborted) {
          const {value, done} = await reader.read();
          if (done) break;
          buffer += value;
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const event = parseFrame(frame);
            if (event) {
              useTwin.getState().apply(event);
              if (event.type === "snapshot") delay = 500;
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch {
      if (signal.aborted) break;
    }
    if (signal.aborted) break;
    useTwin.getState().setConnection("reconnecting");
    await new Promise<void>((resolve) => {
      function wake() { clearTimeout(timer); signal.removeEventListener("abort", wake); resolve(); }
      const timer = setTimeout(wake, delay);
      signal.addEventListener("abort", wake, {once: true});
    });
    delay = Math.min(4000, delay * 2);
  }
}
