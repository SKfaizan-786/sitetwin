import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { api } from "./api";
import type { ReporterIncident, TriageProgress } from "./contracts";
import { zoneSeeds } from "./zones";

type DemoReporter = "resident" | "guard";
type Receipt = {role: DemoReporter; id: string; zoneId: string; submitted: string};

// Demo identities are shared. Keep only this tab's submission references, never evidence.
export const useDemoReports = create(persist<{
  receipts: Receipt[];
  remember: (role: DemoReporter, id: string, zoneId: string) => void;
  clear: () => void;
}>((set) => ({
  receipts: [],
  remember: (role, id, zoneId) => set(({receipts}) => {
    const matches = (row: Receipt) => row.role === role && row.id === id;
    if (receipts.some(matches)) return {receipts: receipts.map(row => matches(row) ? {...row, zoneId} : row)};
    return {receipts: [{role, id, zoneId, submitted: new Date().toISOString()}, ...receipts]};
  }),
  clear: () => set({receipts: []}),
}), {
  name: "sitetwin-demo-reports",
  storage: createJSONStorage(() => ({
    getItem: key => sessionStorage.getItem(key),
    setItem: (key, value) => {
      // Storage restrictions must not turn a successful submission into a retry.
      try { sessionStorage.setItem(key, value); } catch { /* Keep the in-memory list. */ }
    },
    removeItem: key => sessionStorage.removeItem(key),
  })),
}));

export async function demoReportPage(role: DemoReporter, offset: number, limit: number, signal: AbortSignal) {
  const receipts = useDemoReports.getState().receipts.filter(row => row.role === role);
  const results = await Promise.allSettled(receipts.slice(offset, offset + limit).map(async row => {
    const location = zoneSeeds.find(zone => zone.id === row.zoneId);
    if (!location || !/^[a-f0-9-]{36}$/i.test(row.id)) throw new Error("Invalid demo receipt");
    const {report} = await api<TriageProgress>("incidents/" + row.id + "/progress", {signal});
    const status = report.status;
    return {
      incident_id: row.id, location, reported_at: row.submitted, priority: report.priority,
      status: status === "dismissed" ? "closed"
        : status === "assigned" || status === "acknowledged" || status === "resolved" ? status : "reported",
    } satisfies ReporterIncident & Pick<TriageProgress["report"], "priority">;
  }));
  return {
    rows: results.flatMap(result => result.status === "fulfilled" ? [result.value] : []),
    failed: results.some(result => result.status === "rejected"),
    older: receipts.length > offset + limit,
  };
}
