"use client";

import { Activity, Building2, Camera, ClipboardList, MapPinned, ShieldCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { roleLabels, type Role } from "@/lib/contracts";
import { Button } from "./ui/button";
import { Intake } from "./intake";
import { Twin } from "./twin";
import { TechnicianOrders } from "./orders";

export function Workspace({initialRole, available, facilityName = "Demo Building", signedIn = false}: {
  initialRole: Role | null; available: Role[]; facilityName?: string; signedIn?: boolean;
}) {
  const [role, setRole] = useState(initialRole);
  const [managerIntake, setManagerIntake] = useState(false);
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);
  async function switchRole(next: Role) {
    setSwitching(true); setError("");
    try {
      const reply = await fetch("/api/session", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({role: next}),
      });
      if (!reply.ok) throw new Error("Could not switch demo role.");
      setRole(next); setManagerIntake(false);
    } catch (err) { setError(err instanceof Error ? err.message : "Role unavailable."); }
    finally { setSwitching(false); }
  }
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSwitching(true); setError("");
    const form = new FormData(event.currentTarget);
    try {
      const reply = await fetch("/api/session", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({email: form.get("email"), password: form.get("password")}),
      });
      if (!reply.ok) throw new Error((await reply.json()).detail);
      window.location.reload();
    } catch (err) { setError(err instanceof Error ? err.message : "Sign-in failed."); }
    finally { setSwitching(false); }
  }
  async function signOut() {
    setSwitching(true); setError("");
    try {
      const reply = await fetch("/api/session", {method: "DELETE"});
      if (!reply.ok) throw new Error();
      window.location.reload();
    } catch { setError("Could not sign out."); }
    finally { setSwitching(false); }
  }
  const twin = role === "manager" && !managerIntake;
  const intake = role === "resident" || role === "guard" || (role === "manager" && managerIntake);
  return <div className="workspace">
    <aside className="sidebar">
      <div className="brand"><div className="brand-symbol"><Building2 size={23}/></div><span>SiteTwin<small>Facility operations</small></span></div>
      {role && <div className="site-label"><span className="site-icon"><MapPinned size={17}/></span><span>{facilityName}<small>Facility workspace</small></span></div>}
      <nav aria-label="Workspace navigation">
        {role === "manager" && <>
          <button aria-current={twin ? "page" : undefined} onClick={() => setManagerIntake(false)}><Activity size={18}/>Digital Twin</button>
          <button aria-current={intake ? "page" : undefined} onClick={() => setManagerIntake(true)}><Camera size={18}/>Report Incident</button>
        </>}
        {(role === "resident" || role === "guard") && <span aria-current="page"><Camera size={18}/>Report Incident</span>}
        {role === "technician" && <span aria-current="page"><ClipboardList size={18}/>My Assigned Jobs</span>}
      </nav>
      {available.length > 0 && <label className="role-switch"><ShieldCheck size={17}/> Demo role
        <select disabled={switching} value={role ?? ""} onChange={(e) => void switchRole(e.target.value as Role)}>
          {!role && <option value="" disabled>Choose a role</option>}
          {available.map((item) => <option key={item} value={item}>{roleLabels[item]}</option>)}
        </select>
      </label>}
      {role && <Button variant="outline" onClick={() => void signOut()} disabled={switching}>Sign out</Button>}
    </aside>
    <main>
      <header className="page-header"><div>
        {role && <div className="breadcrumb">{facilityName} <span>/</span> {twin ? "Operations" : role === "technician" ? "Maintenance" : "Field intake"}</div>}
        <h1>{twin ? "Digital Twin" : intake ? "Report an Incident" : role === "technician" ? "My Assigned Jobs" : "SiteTwin Workspace"}</h1>
        <p>{twin ? "Monitor facility conditions and act on live incidents." : intake ? "Capture evidence and tag the location to begin triage." :
          role === "technician" ? "Review and acknowledge work assigned to your technician account." : "Sign in to access your facility."}</p>
      </div>
      {twin && <Button variant="outline" onClick={() => setManagerIntake(true)}><Camera size={17}/>Report incident</Button>}
      </header>
      {error && <p role="alert" className="error">{error}</p>}
      {!role && <form className="panel intake-form account-login" onSubmit={signIn}>
        <h2>Account sign-in</h2>
        <label>Email<input type="email" name="email" autoComplete="username" required /></label>
        <label>Password<input type="password" name="password" autoComplete="current-password" maxLength={256} required /></label>
        <Button type="submit" disabled={switching}>Sign in</Button>
      </form>}
      {!role && available.length > 0 && <section className="panel role-picker">
        <h2>Demo access</h2>
        <div className="button-row">
          {available.map((item) => <Button key={item} disabled={switching} variant="outline" onClick={() => switchRole(item)}>{roleLabels[item]}</Button>)}
        </div>
      </section>}
      {twin && <Twin facilityName={facilityName} demo={!signedIn}/>}
      {intake && <Intake key={role} demo={!signedIn}/>}
      {role === "technician" && <TechnicianOrders/>}
    </main>
  </div>;
}
