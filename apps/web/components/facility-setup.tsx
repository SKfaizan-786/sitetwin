"use client";

import { SelectField } from "./ui/select-field";

import {useEffect,useRef,useState,type FormEvent} from "react";
import type {Zone} from "@/lib/contracts";
import {api} from "@/lib/api";
import {formError} from "@/lib/form-validation";
import {Button} from "./ui/button";
import {PasswordField} from "./password-field";

import { CheckCircle2, Copy, MessageCircle, Trash2 } from "lucide-react";
import {zoneIcons,zoneDomain} from "./floor-plan";

const tradeLabels:Record<string,string>={electrical_motor:"Electrician",plumbing:"Plumber",hvac_ac:"HVAC Technician",civil_safety:"Civil Safety"};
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

export function FacilitySetup({onBusyChange,slug}:{slug?:string;onBusyChange?:(busy:boolean)=>void}) {
  const [step,setStep] = useState<"zones"|"technicians">("zones");
  const [invitation,setInvitation]=useState<{email:string;text:string}|null>(null);
  const [copyOnly,setCopyOnly]=useState(false);
  const [addingTechnician,setAddingTechnician]=useState(false);
  const [revision,setRevision]=useState(0);
  const [location,setLocation] = useState<string[]>(["","",""]);
  const [busy,setBusy] = useState(false);
  const [feedback,setFeedback] = useState<{id:number;text:string}|null>(null);
  const feedbackSeq = useRef(0);
  const [failure,setFailure] = useState("");
  function showFeedback(text: string) {
    setFeedback(text ? {id: ++feedbackSeq.current, text} : null);
  }
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 3000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  function go(next:typeof step) { setInvitation(null); setAddingTechnician(false); setStep(next); setFeedback(null); setFailure(""); }
  async function shareSignIn(action: "share" | "copy") {
    if (!invitation) return;
    setFailure("");
    const nativeShare = action === "share";
    try {
      if (nativeShare) { const tab=window.open("about:blank","_blank"); if (!tab) throw new Error("Popup blocked"); tab.opener=null; try { await navigator.clipboard.writeText(invitation.text); tab.location.href="https://api.whatsapp.com/send?text=SiteTwin%20technician%20sign-in"; } catch(error) { tab.close(); throw error; } }
      else await navigator.clipboard.writeText(invitation.text);
      showFeedback(nativeShare ? "Details copied. Choose the technician in WhatsApp and paste the message." : "Sign-in details copied.");
      setInvitation(null);
    } catch(error) {
      if (error instanceof Error && error.name === "AbortError") return;
      if (nativeShare) setCopyOnly(true);
      setFailure(nativeShare ? "Sharing is unavailable. Try copying the sign-in details." : "Could not copy. Check your browser’s clipboard permission and retry.");
    }
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget;
    const validation = formError(form);
    if (validation) { setFailure(validation); setFeedback(null); return; }
    const fields=Object.fromEntries(new FormData(form));
    const zone=step==="zones";
    const body=zone?{building_code:code(location[0]),floor_code:code(location[1]),zone_code:code(location[2]),label:location[2].trim()}:fields;
    setBusy(true);onBusyChange?.(true);setFailure("");setFeedback(null);
    try {
      await api("facility/"+step,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      showFeedback(zone ? "Added "+location.join(" / ")+".":"Added "+fields.name+". The technician can now sign in.");
      if(zone) {setLocation([location[0],location[1],""]);setRevision(value=>value+1);} else {
        const text = [`Hi ${fields.name}, your SiteTwin technician account is ready.`,
          "", ...(window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1" ? [] : ["Sign in: "+new URL("/login",window.location.origin).href]),
          "Email: "+fields.email, "Temporary password: "+fields.password,
          "", "After signing in, open Account settings and choose Change password to set your own password."].join("\n");
        setInvitation({email:String(fields.email),text});
        setCopyOnly(false);
        setAddingTechnician(false);
        form.reset();setRevision(value=>value+1);}
    } catch(err) {setFailure(err instanceof Error?err.message:"Could not save. Please retry.");}
    finally {setBusy(false);onBusyChange?.(false);}
  }
  return <section className="setup-panel"><div className="floor-filters" aria-label="Setup steps">
    <button disabled={busy} aria-pressed={step==="zones"} onClick={()=>go("zones")}>1 · Locations</button>
    <button disabled={busy} aria-pressed={step==="technicians"} onClick={()=>go("technicians")}>2 · Team &amp; Roster</button></div>
    <div className={step==="zones" ? "setup-columns setup-locations" : "setup-columns setup-team"}>
    <section className="panel technician-editor">
    {step==="technicians" && <header className="roster">
      <div className="row"><h2>{slug ? "Facility join code" : "Technician accounts"}</h2>
        <Button variant="outline" disabled={busy} aria-expanded={addingTechnician}
          onClick={()=>{setInvitation(null);setAddingTechnician(!addingTechnician);}}>
          {addingTechnician ? "Cancel" : "+ Add technician"}
        </Button>
      </div>
      {slug && <div className="join-code"><code>{slug}</code> <Button variant="outline" onClick={async()=>{try{await navigator.clipboard.writeText(slug);showFeedback("Join code copied.");}catch{setFailure("Select the join code and copy it manually.");}}}><Copy size={15} aria-hidden="true"/>Copy</Button></div>}
    </header>}
    {invitation && <div className="signin-share"><strong>Sign-in details for {invitation.email}</strong>
      <div className="button-row"><Button variant="outline" onClick={()=>shareSignIn("copy")}>
        <Copy size={15}/>Copy sign-in details</Button>
        {!copyOnly && <Button variant="outline" onClick={()=>shareSignIn("share")}>
          <MessageCircle size={16} aria-hidden="true"/>Share via WhatsApp</Button>}
        <Button variant="ghost" onClick={()=>setInvitation(null)}>Dismiss</Button></div></div>}
    {(step==="zones" || addingTechnician) && <form key={step} className="intake-form" noValidate onSubmit={submit}><fieldset disabled={busy}>
    <h2>{step==="zones"?"Add a zone":"Add a technician"}</h2>
    {step==="zones"?<><p>Choose a starter location or enter a block, floor, and zone.</p>
      <div className="button-row">{Object.entries(templates).map(([name,values])=>{
        const selected=values.every((value,i)=>value===location[i]);
        return <Button key={name} variant="outline" aria-pressed={selected} onClick={()=>setLocation(selected?["","",""]:[...values])}>{name}</Button>;})}</div>
      {["Block or tower","Floor","Zone name"].map((label,i)=><label key={label}>{label}<input required placeholder={["e.g. Tower A","e.g. Basement",/terrace|roof/i.test(location[1]) ? "e.g. Overhead Water Tank" : "e.g. Main Electrical Panel"][i]} maxLength={80} pattern="[A-Za-z0-9_ \-]*[A-Za-z0-9_][A-Za-z0-9_ \-]*" title="Use letters, numbers, spaces, underscores, or hyphens" value={location[i]} onChange={e=>setLocation(location.map((v,n)=>n===i?e.target.value:v))}/></label>)}</>:
      <><p>This account receives jobs for its trade across the facility.</p>
      <label>Name<input required name="name" placeholder="Full name of technician" maxLength={160}/></label>
      <label>Email<input required type="email" name="email" placeholder="technician@facility.com"/></label>
      <label>Trade<SelectField label="Trade" name="trade">{Object.entries(tradeLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</SelectField></label>
      <PasswordField label="Initial password" name="password" placeholder="Create a temporary password"/></>}
      <div className="button-row"><Button type="submit">{step==="zones"?"Add zone":"Create technician account"}</Button>{step==="zones" && location.some(Boolean) && <Button variant="ghost" onClick={()=>setLocation(["","",""])}>Clear</Button>}</div></fieldset></form>}
    {feedback && <p key={feedback.id} className="setup-feedback" role="status"><CheckCircle2 size={14} aria-hidden="true"/><span>{feedback.text}</span></p>}{failure && <p className="error" role="alert">{failure}</p>}
    </section>{step==="zones" ? <ConfiguredZones revision={revision}/> : <TeamDirectory key={revision}/>}</div>
    {step==="zones" && <div className="button-row setup-actions"><Button disabled={busy} onClick={()=>go("technicians")}>Continue to technicians</Button></div>}
  </section>;
}

type Members = {
  technicians: {id:string;display_name:string;trade:string;email:string|null;active:boolean}[];
  residents_and_guards: {id:string;name:string;role:string;email:string}[];
};

function TeamDirectory() {
  const [technicians,showTechnicians]=useState(true);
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
  return <div className="panel team-directory">
    <h2>Member directory</h2>
    {failed && <p role="alert">Could not refresh the directory. Retrying shortly.</p>}
    {members ? <><div className="floor-filters" role="group" aria-label="Member directory">
      <button aria-pressed={technicians} onClick={()=>showTechnicians(true)}>Technicians ({members.technicians.length})</button>
      <button aria-pressed={!technicians} onClick={()=>showTechnicians(false)}>Residents &amp; Guards ({members.residents_and_guards.length})</button></div>
      <div className="member-scroll" key={String(technicians)} tabIndex={0} role="region" aria-label="Members">{technicians ? <>
      {members.technicians.length===0 && <p>No technicians yet.</p>}
      <ul>{members.technicians.map(t=><li key={t.id}><strong>{t.display_name}</strong> · {tradeLabels[t.trade] ?? t.trade} · {t.active?"Active":"Inactive"}<small>{t.email ?? "No email on file"}</small></li>)}</ul>
      </> : <>
      {members.residents_and_guards.length===0 && <p>No residents or guards yet.</p>}
      <ul>{members.residents_and_guards.map(m=><li key={m.id}><strong>{m.name}</strong> · {m.role}<small>{m.email}</small></li>)}</ul></>}</div></> : !failed && <p>Loading directory…</p>}
  </div>;
}

type LocationRow=Pick<Zone,"id"|"building_code"|"floor_code"|"label">;
function ConfiguredZones({revision}:{revision:number}) {
  const [rows,setRows]=useState<LocationRow[]|null>(null);
  const [confirm,setConfirm]=useState("");
  const [deleting,setDeleting]=useState(false);
  const [failure,setFailure]=useState("");
  const [refresh,setRefresh]=useState(0);
  async function remove(id:string) {
    if(deleting) return;
    setDeleting(true);
    setFailure("");
    try {
      await api("facility/zones/"+encodeURIComponent(id),{method:"DELETE"});
      setRows(current=>current?.filter(row=>row.id!==id) ?? null);
      setConfirm("");
      setRefresh(count=>count+1);
    } catch(error) {
      setFailure(error instanceof Error ? error.message : "Could not delete this zone.");
    } finally {setDeleting(false);}
  }
  const [selectedBlock,setSelectedBlock]=useState("");
  const blocks=[...new Set(rows?.map(row=>row.building_code))].sort();
  const block=blocks.includes(selectedBlock) ? selectedBlock : blocks[0];
  const group=rows?.filter(row=>row.building_code===block) ?? [];
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    api<LocationRow[]>("facility/locations",{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted){setRows(data);setFailed(false);}})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[revision,refresh]);
  return <section className="panel configured-zones"><h2>Configured Zones{rows && " ("+rows.length+")"}</h2>
    {failed ? <p role="alert">Could not load configured zones.</p> : !rows ? <p>Loading locations…</p> : !rows.length && <p>No zones configured yet.</p>}
    {blocks.length>0 && <div className="floor-filters block-selector" role="group" aria-label="Select building block">
      {blocks.map(name=><button key={name} type="button" aria-pressed={name===block} disabled={deleting} onClick={()=>{setSelectedBlock(name);setConfirm("");}}>{name}</button>)}
    </div>}
    <div key={block} className="configured-zone-list">{[...new Set(group.map(row=>row.floor_code))].sort().map(floor=>
      <div className="zone-floor" key={floor}><strong>{floor}</strong><ul>{group.filter(row=>row.floor_code===floor).map(row=>{const Icon=zoneIcons[zoneDomain(row.label)];return <li key={row.id}>
        <Icon size={18} strokeWidth={1.5} aria-hidden="true"/><span>{row.label}</span>
        {confirm===row.id ? <div className="zone-confirm">
          <strong>Delete this zone?</strong>
          <Button variant="outline" disabled={deleting} onClick={()=>setConfirm("")}>Cancel</Button>
          <Button variant="danger" disabled={deleting} onClick={()=>remove(row.id)}>Confirm delete</Button>
          {failure && <p className="error" role="alert">{failure}</p>}
        </div> : <button type="button" className="zone-delete" aria-label={"Delete "+row.label} disabled={deleting}
          onClick={()=>{setConfirm(row.id);setFailure("");}}><Trash2 size={16}/></button>}
      </li>;})}</ul></div>)}</div>
  </section>;
}
