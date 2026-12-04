"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type MouseEventHandler } from "react";
import { Building2, type LucideIcon } from "lucide-react";
import type { Role } from "@/lib/contracts";

export function BadgeIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <span className="badge-icon" aria-hidden="true"><Icon size={19} strokeWidth={1.5}/></span>;
}

export function Wordmark({onClick}: {onClick?: MouseEventHandler<HTMLAnchorElement>}) {
  return <Link className="wordmark" href="/" onClick={onClick}><BadgeIcon icon={Building2}/>SiteTwin</Link>;
}

export function useDemoEntry(role?: Role) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function enter() {
    if (busy || !role) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/session", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({role}),
      });
      if (!response.ok) throw new Error();
      router.push("/workspace");
      router.refresh();
    } catch {
      setError("The demo could not open. Please try again.");
      setBusy(false);
    }
  }
  return {buttonProps: {type: "button" as const, disabled: busy || !role, onClick: enter}, busy,
    message: error || (!role ? "Demo access is unavailable on this deployment." : "")};
}
