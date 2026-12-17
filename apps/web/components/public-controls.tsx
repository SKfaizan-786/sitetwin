"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type MouseEvent, type MouseEventHandler } from "react";
import type { LucideIcon } from "lucide-react";
import Image from "next/image";
import type { Role } from "@/lib/contracts";

export function BadgeIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <span className="badge-icon" aria-hidden="true"><Icon size={19} strokeWidth={1.5}/></span>;
}

export function BrandMark({size}: {size:number}) {
  return <Image className="brand-mark" src="/sitetwin-logo.png" alt="" width={size} height={size}/>;
}

export function Wordmark({onClick}: {onClick?: MouseEventHandler<HTMLAnchorElement>}) {
  return <Link className="wordmark" href="/" onClick={onClick}><BrandMark size={34}/>SiteTwin</Link>;
}

const DEMO_RETURN_KEY = "sitetwin_demo_return";

export function rememberDemoOrigin(pathname: string) {
  if (typeof window === "undefined") return;
  const safe = pathname.startsWith("/") && !pathname.startsWith("//") && !pathname.startsWith("/workspace") ? pathname : "/";
  try { window.sessionStorage.setItem(DEMO_RETURN_KEY, safe); } catch {}
}

export function takeDemoOrigin() {
  if (typeof window === "undefined") return "/";
  try {
    const stored = window.sessionStorage.getItem(DEMO_RETURN_KEY);
    window.sessionStorage.removeItem(DEMO_RETURN_KEY);
    return stored && stored.startsWith("/") && !stored.startsWith("//") ? stored : "/";
  } catch {
    return "/";
  }
}

export function useDemoEntry(role?: Role, view?: "intake" | "trace") {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState("");
  async function enter(event: MouseEvent<HTMLButtonElement>) {
    if (opening || !role) return;
    setOpening(event.currentTarget.value);
    setError("");
    try {
      const response = await fetch("/api/session", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({role}),
      });
      if (!response.ok) throw new Error();
      rememberDemoOrigin(window.location.pathname);
      router.push(view ? "/workspace?view=" + view : "/workspace");
      router.refresh();
    } catch {
      setError("The demo could not open. Please try again.");
      setOpening(null);
    }
  }
  return {buttonProps: (value: string) => ({type: "button" as const, value, disabled: opening !== null || !role,
    onClick: enter, "aria-busy": opening === value}), opening,
    message: error || (!role ? "Demo access is unavailable on this deployment." : "")};
}
