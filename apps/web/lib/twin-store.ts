import { create } from "zustand";
import type { Snapshot, WorkOrder, Zone } from "./contracts";

type TwinEvent =
  | { type: "snapshot"; data: Snapshot }
  | { type: "zone"; data: Zone }
  | { type: "work_order" | "escalation"; data: WorkOrder };

type Connection = "connecting" | "live" | "reconnecting" | "unavailable";

export type TwinStore = {
  zones: Zone[]; orders: WorkOrder[]; clockOffset: number; connection: Connection;
  activity: string[];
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
  zones: [], orders: [], activity: [], clockOffset: 0, connection: "connecting", selectedZone: null,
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
    const recent = (messages:string[]) => [...messages,...state.activity].slice(0,8);
    if (event.type === "zone") {
      const zone=event.data;
      const unchangedClear=zone.view_state==="clear" && state.zones.some(z=>z.id===zone.id && z.view_state==="clear");
      return {zones:upsert(state.zones,zone), activity:unchangedClear ? state.activity : recent([zone.label+" · "+zone.view_state])};
    }
    const order=event.data;
    const prior=state.orders.find(item=>item.id===order.id);
    const messages:string[]=[];
    if (order.escalated_at && !prior?.escalated_at) messages.push("SLA escalated");
    if (order.acknowledged_at && !prior?.acknowledged_at) messages.push("Acknowledged");
    if (order.technician_id && order.technician_id!==prior?.technician_id) messages.push("Dispatched");
    for (const citation of order.assessment?.citations ?? []) {
      if (!prior?.assessment?.citations.some(c=>c.chunk_id===citation.chunk_id)) messages.push("SOP grounded · "+citation.citation_id);
    }
    if (!messages.length && prior?.updated_at!==order.updated_at) messages.push(order.status.replaceAll("_"," "));
    return {orders: upsert(state.orders, order), activity:recent(messages.map(message=>order.display_code+" · "+message))};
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
