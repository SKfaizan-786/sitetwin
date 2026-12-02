"use client";

import { SelectField } from "./ui/select-field";

import {useEffect,useState,type FormEvent} from "react";
import type {Zone} from "@/lib/contracts";
import {api} from "@/lib/api";
import {Button} from "./ui/button";

const templates = {
  "Electrical shaft": ["Tower A","2","Electrical Shaft"],
  "Pump room": ["Service Block","Basement","Pump Room"],
  "HVAC / AHU room": ["Tower A","Terrace","AHU Room"],
  "Stairwell / Corridor": ["Tower A","Ground","Stairwell"],
  "Water tank": ["Tower A","Terrace","Tank"],
} as const;
function code(label:string) {
  return label.trim().replace(/\s+/g,"-");
}

export function FacilitySetup({onTwin,slug}:{slug?:string;onTwin:()=>void}) {
  const [step,setStep] = useState<"zones"|"technicians">("zones");
  const [manual,setManual]=useState(false);
  const [revision,setRevision]=useState(0);
  const [location,setLocation] = useState<string[]>(["","",""]);
  const [busy,setBusy] = useState(false);
  const [feedback,setFeedback] = useState("");
  const [failure,setFailure] = useState("");
  function go(next:typeof step) { setManual(false); setStep(next); setFeedback(""); setFailure(""); }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const fields=Object.fromEntries(new FormData(form));
    const zone=step==="zones";
    const body=zone?{building_code:code(location[0]),floor_code:code(location[1]),zone_code:code(location[2]),label:location[2].trim()}:fields;
    setBusy(true);setFailure("");setFeedback("");
    try {
      await api("facility/"+step,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      setFeedback(zone ? "Added "+location.join(" / ")+".":"Added "+fields.name+". The technician can now sign in.");
      if(zone) {setLocation([location[0],location[1],""]);setRevision(value=>value+1);} else {form.reset();setRevision(value=>value+1);setManual(false);}
    } catch(err) {setFailure(err instanceof Error?err.message:"Could not save. Please retry.");}
    finally {setBusy(false);}
  }
  return <section className="setup-panel"><div className="floor-filters" aria-label="Setup steps">
    <button disabled={busy} aria-pressed={step==="zones"} onClick={()=>go("zones")}>1 · Locations</button>
    <button disabled={busy} aria-pressed={step==="technicians"} onClick={()=>go("technicians")}>2 · Team &amp; Roster</button></div>
    <div className="setup-columns">
    {step==="technicians" && <section className="panel">{step==="technicians" && slug && <p>Facility Join Code <code>{slug}</code> <Button variant="outline" onClick={async()=>{try{await navigator.clipboard.writeText(slug);setFeedback("Join code copied.");}catch{setFailure("Select the join code and copy it manually.");}}}>Copy</Button></p>}<TeamDirectory key={revision}/></section>}
    <section className="panel">{step==="technicians" && <><h2>Quick-add technician</h2><Button variant="outline" aria-expanded={manual} onClick={()=>setManual(!manual)}>+ Add technician manually</Button></>}
    {(step==="zones" || manual) && <form key={step} className="intake-form" onSubmit={submit}><fieldset disabled={busy}>
    <h2>{step==="zones"?"Add a zone":"Add a technician"}</h2>
    {step==="zones"?<><p>Choose a starter location or enter a block, floor, and zone.</p>
      <div className="button-row">{Object.entries(templates).map(([name,values])=><Button key={name} variant="outline" onClick={()=>setLocation([...values])}>{name}</Button>)}</div>
      {["Block or tower","Floor","Zone name"].map((label,i)=><label key={label}>{label}<input required maxLength={80} pattern="[A-Za-z0-9_ \-]*[A-Za-z0-9_][A-Za-z0-9_ \-]*" title="Use letters, numbers, spaces, underscores, or hyphens" value={location[i]} onChange={e=>setLocation(location.map((v,n)=>n===i?e.target.value:v))}/></label>)}</>:
      <><p>This account receives jobs for its trade across the facility.</p>
      <label>Name<input required name="name" maxLength={160}/></label>
      <label>Email<input required type="email" name="email"/></label>
      <label>Trade<SelectField label="Trade" name="trade"><option value="electrical_motor">Electrical / motor</option><option value="plumbing">Plumbing</option><option value="hvac_ac">HVAC / AC</option><option value="civil_safety">Civil safety</option></SelectField></label>
      <label>Initial password<input type="password" required autoComplete="new-password" minLength={12} maxLength={256} name="password"/><small>At least 12 characters</small></label></>}
      <Button type="submit">{step==="zones"?"Add zone":"Create technician account"}</Button></fieldset></form>}
    </section>{step==="zones" && <ConfiguredZones revision={revision}/>}</div>
    {feedback && <p role="status">{feedback}</p>}{failure && <p className="error" role="alert">{failure}</p>}
    <div className="button-row">{step==="zones" && <Button disabled={busy} variant="outline" onClick={()=>go("technicians")}>Continue to technicians</Button>}
      <Button disabled={busy} variant="ghost" onClick={onTwin}>View Digital Twin</Button></div>
  </section>;
}

type Members = {
  technicians: {id:string;display_name:string;trade:string;email:string|null;active:boolean}[];
  residents_and_guards: {id:string;name:string;role:string;email:string}[];
};

function TeamDirectory() {
  const [members,setMembers]=useState<Members|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    async function refresh() {
      try {
        const next=await api<Members>("facility/members",{signal:controller.signal});
        if (!controller.signal.aborted) {setMembers(next);setFailed(false);}
      } catch {if(!controller.signal.aborted) setFailed(true);}
      if(!controller.signal.aborted) timer=setTimeout(refresh,10000);
    }
    let timer:ReturnType<typeof setTimeout>;
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[]);
  return <div className="team-directory">
    {failed && <p role="alert">Could not refresh the directory. Retrying shortly.</p>}
    {members ? <><h2>Technicians Roster ({members.technicians.length})</h2>
      {members.technicians.length===0 && <p>No technicians yet.</p>}
      <ul>{members.technicians.map(t=><li key={t.id}><strong>{t.display_name}</strong> · {t.trade.replaceAll("_"," ")} · {t.active?"Active":"Inactive"}<small>{t.email ?? "No email on file"}</small></li>)}</ul>
      <h2>Residents &amp; Guards ({members.residents_and_guards.length})</h2>
      {members.residents_and_guards.length===0 && <p>No residents or guards yet.</p>}
      <ul>{members.residents_and_guards.map(m=><li key={m.id}><strong>{m.name}</strong> · {m.role}<small>{m.email}</small></li>)}</ul></> : !failed && <p>Loading directory…</p>}
  </div>;
}

type LocationRow=Pick<Zone,"id"|"building_code"|"floor_code"|"label">;
function ConfiguredZones({revision}:{revision:number}) {
  const [rows,setRows]=useState<LocationRow[]|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    api<LocationRow[]>("facility/locations",{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted){setRows(data);setFailed(false);}})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[revision]);
  return <section className="panel configured-zones"><h2>Configured Zones{rows && " ("+rows.length+")"}</h2>
    {failed ? <p role="alert">Could not load configured zones.</p> : !rows ? <p>Loading locations…</p> : !rows.length && <p>No zones configured yet.</p>}
    {[...new Set(rows?.map(row=>row.building_code))].sort().map(block=>{
      const group=rows!.filter(row=>row.building_code===block);
      return <section key={block}><h3>{block}</h3>{[...new Set(group.map(row=>row.floor_code))].sort().map(floor=>
        <div key={floor}><strong>{floor}</strong><ul>{group.filter(row=>row.floor_code===floor).map(row=><li key={row.id}>{row.label}</li>)}</ul></div>)}</section>;
    })}
  </section>;
}
