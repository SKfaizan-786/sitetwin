"use client";

import {CheckCircle2,KeyRound,UserRound,Trash2,UserRoundCheck} from "lucide-react";
import {SelectField} from "./ui/select-field";
import {useEffect,useState,type FormEvent} from "react";
import {api} from "@/lib/api";
import {formError} from "@/lib/form-validation";
import {Button,PendingLabel} from "./ui/button";
import {PasswordField} from "./password-field";

export function AccountSettings({name,email,role,facility,manager,onTransferred,onDeleted}:{
  name?:string;email?:string;role:string;facility:string;manager:boolean;onTransferred:()=>void;onDeleted:()=>void;
}) {
  const [pending,setPending]=useState<"password"|"delete"|"transfer"|null>(null);
  const busy=pending!==null;
  const [error,setError]=useState("");
  const [changed,setChanged]=useState(false);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy) return;
    const form=event.currentTarget;
    const validation = formError(form);
    if (validation) { setError(validation); return; }
    const fields=Object.fromEntries(new FormData(form));
    if(fields.new_password!==fields.confirm_password) {
      setError("New password and confirm password do not match.");
      return;
    }
    setPending("password");setError("");
    try {
      await api("auth/change-password",{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({current_password:fields.current_password,new_password:fields.new_password}),
      });
      form.reset();setChanged(true);
    } catch(err) {
      setError(err instanceof Error ? err.message : "Could not update password.");
    } finally {setPending(null);}
  }
  return <div className="account-settings">
    <section className="panel settings-profile">
      <h2><UserRound size={19}/>Profile</h2>
      <dl>
        <div><dt>Full name</dt><dd>{name}</dd></div>
        <div><dt>Email address</dt><dd>{email}</dd></div>
        <div><dt>Role</dt><dd>{role}</dd></div>
        <div><dt>Facility</dt><dd>{facility}</dd></div>
      </dl>
    </section>
    <section className="panel settings-password">
      <h2><KeyRound size={19}/>Change password</h2>
      {changed && <p role="status" className="password-success"><CheckCircle2 size={16}/>Password updated.</p>}
      <form className="intake-form" noValidate onChange={()=>{setError("");setChanged(false);}} onSubmit={submit}>
        <PasswordField label="Current password" placeholder="Enter your current password" name="current_password" current/>
        <PasswordField label="New password" placeholder="Choose a new password" name="new_password"/>
        <PasswordField label="Confirm password" placeholder="Repeat your new password" name="confirm_password" hint={false}/>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="password-actions">
          <Button type="submit" disabled={busy} aria-busy={pending==="password"}>
            {pending==="password" ? <PendingLabel label="Updating password..."/> : "Update password"}
          </Button>
        </div>
      </form>
    </section>
    {manager && <TransferManagement busy={busy} pending={pending==="transfer"}
      setBusy={value=>setPending(value?"transfer":null)} onTransferred={onTransferred}/>}
    <DeleteAccount manager={manager} busy={busy} setBusy={value=>setPending(value?"delete":null)} onDeleted={onDeleted}/>
  </div>;
}

function DeleteAccount({manager,busy,setBusy,onDeleted}:{
  manager:boolean;
  busy:boolean;setBusy:(value:boolean)=>void;onDeleted:()=>void;
}) {
  const [hasPassword,setHasPassword]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const [failure,setFailure]=useState("");
  async function remove(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(manager || busy) return;
    const current_password=new FormData(event.currentTarget).get("current_password");
    if(!current_password) return setFailure("Enter your current password.");
    setBusy(true);
    setFailure("");
    try {
      await api("auth/me",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({current_password})});
      onDeleted();
    } catch(error) {
      setFailure(error instanceof Error ? error.message : "Could not delete your account.");
      setBusy(false);
    }
  }
  return <section className="panel settings-action settings-danger">
    <div><h2><Trash2 size={18}/>Danger zone</h2>
    <p>{manager ? "Transfer management before deleting your account." : "Deleting your account permanently removes your access. Facility incident history is retained."}</p></div>
    {!manager && confirm ? <form className="intake-form" noValidate onSubmit={remove} onChange={event=>{
      setHasPassword(Boolean(new FormData(event.currentTarget).get("current_password")));
      setFailure("");
    }}>
      <PasswordField current placeholder="Enter your current password" label="Current password to delete account" name="current_password"/>
      {failure && <p role="alert" className="error">{failure}</p>}
      <div className="password-actions">
        <Button disabled={busy} variant="outline" onClick={()=>{setConfirm(false);setHasPassword(false);setFailure("");}}>Keep account</Button>
        <Button disabled={busy || !hasPassword} type="submit" variant="danger">Permanently delete</Button>
      </div>
    </form> : <Button disabled={manager || busy} variant="outline" className="danger-action" onClick={()=>setConfirm(true)}>Delete account</Button>}
  </section>;
}

type Successor = {id:string; name:string; email:string; role:"resident"|"guard"};

function TransferManagement({busy,pending,setBusy,onTransferred}:{
  busy:boolean;pending:boolean;setBusy:(value:boolean)=>void;onTransferred:()=>void;
}) {
  const [open,setOpen]=useState(false);
  const [members,setMembers]=useState<Successor[]|null>(null);
  const [selected,setSelected]=useState("");
  const [error,setError]=useState("");
  const successor=members?.find(member=>member.id===selected);
  useEffect(()=>{
    if(!open) return;
    const controller=new AbortController();
    api<{residents_and_guards:Successor[]}>("facility/members",{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted) setMembers(data.residents_and_guards);})
      .catch(()=>{if(!controller.signal.aborted) setError("Could not load members. Cancel and try again.");});
    return ()=>controller.abort();
  },[open]);

  async function transfer(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy || !successor) return;
    const password=new FormData(event.currentTarget).get("current_password");
    if(!password) return setError("Enter your current password.");
    setBusy(true);
    setError("");
    try {
      await api("facility/transfer-management",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({successor_id:successor.id,current_password:password}),
      });
      onTransferred();
    } catch(err) {
      setError(err instanceof Error ? err.message : "Could not transfer management.");
      setBusy(false);
    }
  }

  return <section className="panel settings-action">
    <div><h2><UserRoundCheck size={19}/>Transfer management</h2>
      <p>Choose a resident or guard from this facility to take over as manager.</p>
    </div>
    {!open ? <Button variant="outline" disabled={busy} onClick={()=>setOpen(true)}>Choose successor</Button> :
      <form className="intake-form" onSubmit={transfer} noValidate>
        {!members && !error && <p role="status">Loading members…</p>}
        {members?.length===0 && <p>Ask the next manager to join this facility as a resident or guard first.</p>}
        {members && members.length>0 && <label>New facility manager
          <SelectField label="New facility manager" required value={selected} disabled={busy}
            onValueChange={id=>{setSelected(id);setError("");}}>
            <option value="">Select a member</option>
            {members.map(m=><option key={m.id} value={m.id}>{m.name} · {m.role} · {m.email}</option>)}
          </SelectField>
        </label>}
        {successor && <>
          <p>Make {successor.name} the manager? Your account will become a resident account.</p>
          <p>Both accounts will be signed out. You cannot undo this yourself.</p>
          <PasswordField key={selected} label="Current password to transfer management" name="current_password" current/>
        </>}
        {error && <p role="alert" className="error">{error}</p>}
        <div className="password-actions">
          <Button disabled={busy} variant="outline" onClick={()=>{setOpen(false);setMembers(null);setSelected("");setError("");}}>Cancel</Button>
          {successor && <Button type="submit" disabled={busy}>{pending?"Transferring…":"Confirm transfer"}</Button>}
        </div>
      </form>}
  </section>;
}
