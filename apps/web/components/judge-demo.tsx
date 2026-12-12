"use client";

import type { Role } from "@/lib/contracts";
import { useDemoEntry } from "./public-controls";

export function JudgeDemo({role}: {role?: Role}) {
  const demo = useDemoEntry(role);
  return <div className="demo-action"><button className="button button-primary" {...demo.buttonProps("judge")}>
    {demo.opening ? "Opening demo..." : "Try the demo"}</button><small>No login needed</small>
    {demo.message && <p role="status">{demo.message}</p>}</div>;
}
