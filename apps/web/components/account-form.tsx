"use client";

import { SelectField } from "./ui/select-field";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, Eye, EyeOff, Layers3 } from "lucide-react";
import type { Role } from "@/lib/contracts";
import { Button } from "./ui/button";
import { BadgeIcon, useDemoEntry, Wordmark } from "./public-controls";

function generatedSlug(name: string, suffix: string) {
  const base = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").slice(0, 68).replace(/^-|-$/g, "");
  return (base || "facility") + "-" + suffix;
}

function FacilityFields() {
  const [name, setName] = useState("");
  const [suffix, setSuffix] = useState("");
  const [override, setOverride] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const slug = override ?? (name ? generatedSlug(name, suffix) : "");
  return <>
    <label>Facility name<input required name="facility_name" autoComplete="organization" maxLength={160} value={name}
      onChange={event => {setName(event.target.value); if (!suffix) setSuffix(crypto.randomUUID().slice(0, 8));}}/></label>
    {editing ? <label>Facility join code<input name="facility_slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80}
      title="Use lowercase letters, numbers, and single hyphens between words." value={slug} onChange={event => setOverride(event.target.value)}/></label>
      : <><input type="hidden" name="facility_slug" value={slug}/>{slug && <div className="slug-preview">Join code <code>{slug}</code>
        <button type="button" onClick={() => setEditing(true)}>Edit</button></div>}</>}
    <details className="optional-address"><summary>Add an address label (optional)</summary>
      <label>Address label<input name="address_label" maxLength={160}/></label></details>
  </>;
}

export function AccountForm({register = false, destination="/workspace", demoRole}: {
  register?: boolean; destination?: string; demoRole?: Role;
}) {
  const [join,setJoin] = useState(false);
  const [role,setRole] = useState("resident");
  const [visible,setVisible] = useState(false);
  const router = useRouter();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const demo = useDemoEntry(demoRole);
  const locked = busy || demo.busy;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    setBusy(true);
    setError("");
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (register && !join) fields.address_label = String(fields.address_label || "").trim() || fields.facility_name;
    try {
      const reply = await fetch("/api/session", {method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...fields, action:join ? "join" : register ? "register" : "login"})});
      if (!reply.ok) throw new Error((await reply.json()).detail);
      router.replace(register && !join ? "/setup" : destination);
      router.refresh();
    } catch(err) {
      setError(err instanceof Error ? err.message : "Account service unavailable.");
      setBusy(false);
    }
  }
  return <main className="auth-shell">
    <aside className="auth-story"><Wordmark/><div className="story-copy"><h2>Turn every smartphone into a zero-cost facility sensor</h2>
      <ul>{["SOP-grounded AI triage","Standalone MCP dispatch","Autonomous SLA escalation"].map(text =>
        <li key={text}><BadgeIcon icon={Check}/>{text}</li>)}</ul></div>
      <div className="twin-preview"><BadgeIcon icon={Layers3}/> Digital Twin <span>Preview</span></div>
    </aside>
    <section className="auth-content"><div className="auth-mobile-brand"><Wordmark/></div>
      <form className="intake-form" onSubmit={submit}><h1>{join ? "Join your facility" : register ? "Create your facility" : "Sign in"}</h1>
        {register && <div className="floor-filters">{["Create a Facility (Manager)", "Join a Facility"].map((label,i) =>
          <button type="button" key={label} disabled={locked} aria-pressed={join === Boolean(i)} onClick={() => {setJoin(Boolean(i));setError("");}}>{label}</button>)}</div>}
        {register && <><label>Your name<input required name="name" autoComplete="name" maxLength={160}/></label>
          {join ? <><label>Facility Join Code<input required name="facility_slug" maxLength={80}/></label>
            <label>Role<SelectField label="Role" name="role" value={role} onValueChange={value=>setRole(value)}><option value="resident">Resident</option><option value="guard">Guard</option><option value="technician">Technician</option></SelectField></label>
            {role === "technician" && <label>Trade<SelectField label="Trade" name="trade"><option value="electrical_motor">Electrical / motor</option><option value="plumbing">Plumbing</option><option value="hvac_ac">HVAC / AC</option><option value="civil_safety">Civil safety</option></SelectField></label>}</> : <FacilityFields/>}</>}
        <label>{register && !join ? "Work email" : "Email"}<input required type="email" autoComplete="username" name="email"/></label>
        <div><label htmlFor="account-password">Password</label><div className="password-field"><input id="account-password" required type={visible ? "text" : "password"} name="password"
          autoComplete={register ? "new-password" : "current-password"} minLength={register ? 12 : 1} maxLength={256} aria-describedby={register ? "password-hint" : undefined}/>
          <button type="button" aria-label={visible ? "Hide password" : "Show password"} onClick={() => setVisible(!visible)}><BadgeIcon icon={visible ? EyeOff : Eye}/></button></div>
          {register && <small id="password-hint">At least 12 characters</small>}</div>
        {error && <p role="alert" className="error">{error}</p>}
        <Button disabled={locked} type="submit">{join ? "Join facility" : register ? "Create Your Facility Account" : "Sign In"}</Button>
        <div className="or-divider">or</div>
        <button className="button button-outline" {...demo.buttonProps} disabled={busy || demo.buttonProps.disabled}>Explore Demo Building Without Account <ArrowRight size={16} strokeWidth={1.5}/></button>
        {demo.message && <small role="status">{demo.message}</small>}
        <Link className="account-link" href={register ? "/login" : "/register"}>{register ? "Already registered? Sign in" : "Create a facility account"}</Link>
      </form></section>
  </main>;
}
