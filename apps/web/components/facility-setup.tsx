"use client";

import {useState,type FormEvent} from "react";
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
  const [location,setLocation] = useState<string[]>(["","",""]);
  const [busy,setBusy] = useState(false);
  const [feedback,setFeedback] = useState("");
  const [failure,setFailure] = useState("");
  function go(next:typeof step) { setStep(next); setFeedback(""); setFailure(""); }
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
      if(zone) setLocation([location[0],location[1],""]); else form.reset();
    } catch(err) {setFailure(err instanceof Error?err.message:"Could not save. Please retry.");}
    finally {setBusy(false);}
  }
  return <section className="setup-panel panel">{slug && <p>Facility Join Code <code>{slug}</code> <Button variant="outline" onClick={async()=>{try{await navigator.clipboard.writeText(slug);setFeedback("Join code copied.");}catch{setFailure("Select the join code and copy it manually.");}}}>Copy</Button></p>}<div className="floor-filters" aria-label="Setup steps">
    <button disabled={busy} aria-pressed={step==="zones"} onClick={()=>go("zones")}>1 · Locations</button>
    <button disabled={busy} aria-pressed={step==="technicians"} onClick={()=>go("technicians")}>2 · Technician roster</button></div>
    <form key={step} className="intake-form" onSubmit={submit}><fieldset disabled={busy}>
    <h2>{step==="zones"?"Add a zone":"Add a technician"}</h2>
    {step==="zones"?<><p>Choose a starter location or enter a block, floor, and zone.</p>
      <div className="button-row">{Object.entries(templates).map(([name,values])=><Button key={name} variant="outline" onClick={()=>setLocation([...values])}>{name}</Button>)}</div>
      {["Block or tower","Floor","Zone name"].map((label,i)=><label key={label}>{label}<input required maxLength={80} pattern="[A-Za-z0-9_ \-]*[A-Za-z0-9_][A-Za-z0-9_ \-]*" title="Use letters, numbers, spaces, underscores, or hyphens" value={location[i]} onChange={e=>setLocation(location.map((v,n)=>n===i?e.target.value:v))}/></label>)}</>:
      <><p>This account receives jobs for its trade across the facility.</p>
      <label>Name<input required name="name" maxLength={160}/></label>
      <label>Email<input required type="email" name="email"/></label>
      <label>Trade<select name="trade"><option value="electrical_motor">Electrical / motor</option><option value="plumbing">Plumbing</option><option value="hvac_ac">HVAC / AC</option><option value="civil_safety">Civil safety</option></select></label>
      <label>Initial password<input type="password" required autoComplete="new-password" minLength={12} maxLength={256} name="password"/><small>At least 12 characters</small></label></>}
      <Button type="submit">{step==="zones"?"Add zone":"Create technician account"}</Button></fieldset></form>
    {feedback && <p role="status">{feedback}</p>}{failure && <p className="error" role="alert">{failure}</p>}
    <div className="button-row">{step==="zones" && <Button disabled={busy} variant="outline" onClick={()=>go("technicians")}>Continue to technicians</Button>}
      <Button disabled={busy} variant="ghost" onClick={onTwin}>View Digital Twin</Button></div>
  </section>;
}
