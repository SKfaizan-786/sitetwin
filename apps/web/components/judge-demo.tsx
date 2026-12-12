"use client";

import type { Role } from "@/lib/contracts";
import { useDemoEntry } from "./public-controls";

export function JudgeDemo({role, label = "Try the demo", className = "button button-primary", value = "judge", showStatus = false}: {
  role?: Role; label?: string; className?: string; value?: string; showStatus?: boolean;
}) {
  const demo = useDemoEntry(role);
  return <>
    <button className={className} {...demo.buttonProps(value)}>
      {demo.opening === value ? "Opening demo..." : label}
    </button>
    {showStatus && demo.message && <p className="demo-notice" role="status">{demo.message}</p>}
  </>;
}
