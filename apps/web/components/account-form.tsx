"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Building2 } from "lucide-react";
import { Button } from "./ui/button";

export function AccountForm({register = false, destination="/workspace"}:{register?:boolean; destination?:string}) {
  const [join,setJoin] = useState(false);
  const [role,setRole] = useState("resident");
  const router = useRouter();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (register && !join) {
      const name = String(fields.facility_name).normalize("NFKD").replace(/\p{M}/gu, "");
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 68).replace(/^-|-$/g, "");
      fields.facility_slug = (slug || "facility") + "-" + crypto.randomUUID().slice(0, 8);
    }
    try {
      const reply = await fetch("/api/session", {method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...fields,action:join?"join":register?"register":"login"})});
      if (!reply.ok) throw new Error((await reply.json()).detail);
      router.replace(register && !join?"/setup":destination); router.refresh();
    } catch(err) {setError(err instanceof Error ? err.message : "Account service unavailable."); setBusy(false);}
  }
  return <main className="auth-shell"><Link className="wordmark" href="/"><Building2/> SiteTwin</Link>
    <form className="panel intake-form" onSubmit={submit}><h1>{join?"Join your facility":register?"Create your facility":"Sign in"}</h1>
    {register && <div className="floor-filters">{["Create a Facility (Manager)", "Join a Facility"].map((label,i)=><button type="button" key={label} disabled={busy} aria-pressed={join===Boolean(i)} onClick={()=>{setJoin(Boolean(i));setError("");}}>{label}</button>)}</div>}
    {register && <><label>Your name<input required name="name" autoComplete="name" maxLength={160}/></label>
      {join ? <><label>Facility Join Code<input required name="facility_slug" maxLength={80}/></label>
      <label>Role<select name="role" value={role} onChange={e=>setRole(e.target.value)}><option value="resident">Resident</option><option value="guard">Guard</option><option value="technician">Technician</option></select></label>
      {role==="technician" && <label>Trade<select name="trade"><option value="electrical_motor">Electrical / motor</option><option value="plumbing">Plumbing</option><option value="hvac_ac">HVAC / AC</option><option value="civil_safety">Civil safety</option></select></label>}</> : <><label>Facility name<input required name="facility_name" maxLength={160}/></label>

      <label>Address label<input required name="address_label" placeholder="Greenwood Towers, North Campus" maxLength={160}/></label></>}</>}
    <label>Email<input required type="email" autoComplete="username" name="email"/></label>
    <label>Password<input required type="password" name="password" autoComplete={register?"new-password":"current-password"} minLength={register?12:1} maxLength={256}/>{register && <small>At least 12 characters</small>}</label>
    {error && <p role="alert" className="error">{error}</p>}<Button disabled={busy} type="submit">{join?"Join facility":register?"Create Your Facility Account":"Sign In"}</Button>
    <Link href={register?"/login":"/register"}>{register?"Already registered? Sign in":"Create a facility account"}</Link></form></main>;
}
