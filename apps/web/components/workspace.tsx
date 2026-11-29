"use client";

import { Activity, Building2, Camera, ClipboardList, MapPinned, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { roleLabels, type Role } from "@/lib/contracts";
import { Button } from "./ui/button";
import { Intake } from "./intake";
import { Twin } from "./twin";
import { TechnicianOrders } from "./orders";

export function Workspace({initialRole, available}: {initialRole: Role | null; available: Role[]}) {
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
  const twin = role === "manager" && !managerIntake;
  const intake = role === "resident" || role === "guard" || (role === "manager" && managerIntake);
  return <div className="workspace">
    <aside className="sidebar">
      <div className="brand"><div className="brand-symbol"><Building2 size={23}/></div><span>SiteTwin<small>Facility operations</small></span></div>
      <div className="site-label"><span className="site-icon"><MapPinned size={17}/></span><span>Demo Building<small>Facility workspace</small></span></div>
      <nav aria-label="Workspace navigation">
        {role === "manager" && <>
          <button aria-current={twin ? "page" : undefined} onClick={() => setManagerIntake(false)}><Activity size={18}/>Digital Twin</button>
          <button aria-current={intake ? "page" : undefined} onClick={() => setManagerIntake(true)}><Camera size={18}/>Report Incident</button>
        </>}
        {(role === "resident" || role === "guard") && <span aria-current="page"><Camera size={18}/>Report Incident</span>}
        {role === "technician" && <span aria-current="page"><ClipboardList size={18}/>Assigned Orders</span>}
      </nav>
      {available.length > 0 && <label className="role-switch"><ShieldCheck size={17}/> Demo role
        <select disabled={switching} value={role ?? ""} onChange={(e) => void switchRole(e.target.value as Role)}>
          {!role && <option value="" disabled>Choose a role</option>}
          {available.map((item) => <option key={item} value={item}>{roleLabels[item]}</option>)}
        </select>
      </label>}
    </aside>
    <main>
      <header className="page-header"><div>
        <div className="breadcrumb">Demo Building <span>/</span> {twin ? "Operations" : role === "technician" ? "Maintenance" : "Field intake"}</div>
        <h1>{twin ? "Digital Twin" : intake ? "Report an Incident" : role === "technician" ? "Assigned Work Orders" : "SiteTwin Workspace"}</h1>
        <p>{twin ? "Monitor facility conditions and act on live incidents." : intake ? "Capture evidence and tag the location to begin triage." :
          role === "technician" ? "Review and acknowledge work assigned to your technician account." : "Choose a demo role to open the facility workspace."}</p>
      </div>
      {twin && <Button variant="outline" onClick={() => setManagerIntake(true)}><Camera size={17}/>Report incident</Button>}
      </header>
      {error && <p role="alert" className="error">{error}</p>}
      {!role && <section className="panel role-picker">
        <h2>Demo access</h2>
        {available.length ? <div className="button-row">
          {available.map((item) => <Button key={item} disabled={switching} variant="outline" onClick={() => switchRole(item)}>{roleLabels[item]}</Button>)}
        </div> : <p className="muted">Demo sessions are disabled. Configure the web server’s demo role tokens to enable access.</p>}
      </section>}
      {twin && <Twin/>}
      {intake && <Intake key={role}/>}
      {role === "technician" && <TechnicianOrders/>}
    </main>
  </div>;
}
