"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {CheckCircle2,KeyRound,Pencil,UserRound,Trash2,UserRoundCheck} from "lucide-react";
import {SelectField} from "./ui/select-field";
import {useEffect,useRef,useState,type FormEvent,type ReactNode} from "react";
import {api} from "@/lib/api";
import {formError} from "@/lib/form-validation";
import {Button,PendingLabel} from "./ui/button";
import {PasswordField} from "./password-field";

export function AccountSettings({name,email,role,facility,manager,onNameChanged,onTransferred,onDeleted}:{
  name?:string;email?:string;role:string;facility:string;manager:boolean;onNameChanged:(name:string)=>void;onTransferred:()=>void;onDeleted:()=>void;
}) {
  const [pending,setPending]=useState<"name"|"password"|"delete"|"transfer"|null>(null);
  const busy=pending!==null;
  const [error,setError]=useState("");
  const [changed,setChanged]=useState(false);
  const [nameDraft,setNameDraft]=useState<string|null>(null);
  const [nameError,setNameError]=useState("");
  const [nameNotice,setNameNotice]=useState(0);
  const editNameButton=useRef<HTMLButtonElement>(null);
  const restoreNameFocus=useRef(false);
  const editingName=nameDraft!==null;

  useEffect(()=>{
    if (!editingName && restoreNameFocus.current) {
      editNameButton.current?.focus();
      restoreNameFocus.current=false;
    }
  },[editingName]);

  useEffect(()=>{
    if (!nameNotice) return;
    const timer=window.setTimeout(()=>setNameNotice(0),3000);
    return ()=>window.clearTimeout(timer);
  },[nameNotice]);

  function closeNameEditor() {
    restoreNameFocus.current=true;
    setNameDraft(null);
    setNameError("");
  }

  async function saveName(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || nameDraft === null) return;
    const trimmed = nameDraft.trim();
    const length = [...trimmed].length;
    if (length < 2 || length > 80) {
      setNameError("Enter a name between 2 and 80 characters.");
      return;
    }
    setPending("name");
    try {
      const profile = await api<{name:string}>("auth/me", {
        method:"PATCH",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({name:trimmed}),
      });
      onNameChanged(profile.name);
      closeNameEditor();
      setNameNotice(notice=>notice+1);
    } catch (err) {
      setNameError(err instanceof Error ? err.message : "Could not update your name.");
    } finally {
      setPending(null);
    }
  }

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
        <div><dt>Full name</dt><dd>
          {nameDraft === null ?
            <span className="profile-name">
              <span>{name}</span>
              <Button ref={editNameButton} variant="ghost" className="profile-name-edit" disabled={busy}
                aria-label="Edit name" title="Edit name" onClick={()=>setNameDraft(name ?? "")}>
                <Pencil size={17} aria-hidden="true"/>
              </Button>
            </span> :
            <form className="intake-form" noValidate onSubmit={saveName} onKeyDown={event=>{
              if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) {
                event.preventDefault();
                closeNameEditor();
              }
            }}>
              <input autoFocus aria-label="Display name" autoComplete="name" required value={nameDraft} disabled={busy}
                aria-invalid={Boolean(nameError)} aria-describedby={nameError ? "display-name-error" : undefined}
                onChange={event=>{setNameDraft(event.target.value);setNameError("");}}/>
              {nameError && <p id="display-name-error" role="alert" className="error">{nameError}</p>}
              <div className="password-actions">
                <Button variant="outline" disabled={busy} onClick={closeNameEditor}>Cancel</Button>
                <Button type="submit" disabled={busy} aria-busy={pending==="name"}>
                  {pending==="name" ? <PendingLabel label="Saving name..."/> : "Save"}
                </Button>
              </div>
            </form>}
        </dd></div>
        <div><dt>Email address</dt><dd>{email}</dd></div>
        <div><dt>Role</dt><dd>{role}</dd></div>
        <div><dt>Facility</dt><dd>{facility}</dd></div>
      </dl>
    </section>
    {nameNotice > 0 && <p role="status" className="profile-name-toast">
      <CheckCircle2 size={18} aria-hidden="true"/>Display name updated
    </p>}
    <section className="panel settings-password">
      <h2><KeyRound size={19}/>Change password</h2>
      {changed && <p role="status" className="password-success"><CheckCircle2 size={16}/>Password updated.</p>}
      <form className="intake-form" noValidate onChange={()=>{setError("");setChanged(false);}} onSubmit={submit}>
        <PasswordField label="Current password" placeholder="Enter your current password" name="current_password" current/>
        <div className="new-password-fields">
          <PasswordField label="New password" placeholder="Choose a new password" name="new_password"/>
          <PasswordField label="Confirm password" placeholder="Repeat new password" name="confirm_password" hint={false}/>
        </div>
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

function AccountActionDialog({open,onOpenChange,busy,blocked=false,trigger,title,description,children}:{
  open:boolean;onOpenChange:(open:boolean)=>void;busy:boolean;blocked?:boolean;
  trigger:string;title:string;description:string;children:ReactNode;
}) {
  return <Dialog.Root open={open} onOpenChange={next=>{if(!busy) onOpenChange(next);}}>
    <Dialog.Trigger asChild>
      <Button disabled={busy || blocked} variant="outline" className={trigger==="Delete account" ? "danger-action" : undefined}>{trigger}</Button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="sheet-overlay"/>
      <Dialog.Content className="panel settings-dialog" onEscapeKeyDown={event=>{if(busy) event.preventDefault();}}
        onInteractOutside={event=>{if(busy) event.preventDefault();}}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description>{description}</Dialog.Description>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function DeleteAccount({manager,busy,setBusy,onDeleted}:{
  manager:boolean;
  busy:boolean;setBusy:(value:boolean)=>void;onDeleted:()=>void;
}) {
  const [hasPassword,setHasPassword]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const [failure,setFailure]=useState("");
  const submitting=useRef(false);
  async function remove(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(manager || busy || submitting.current) return;
    const form=event.currentTarget;
    const current_password=new FormData(form).get("current_password");
    if(!current_password) return setFailure("Enter your current password.");
    submitting.current=true;
    setBusy(true);
    setFailure("");
    try {
      await api("auth/me",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({current_password})});
      form.reset();
      onDeleted();
    } catch(error) {
      setFailure(error instanceof Error ? error.message : "Could not delete your account.");
      submitting.current=false;
      setBusy(false);
    }
  }
  return <section className="panel settings-action settings-danger">
    <div><h2><Trash2 size={18}/>Danger zone</h2>
    <p>{manager ? "Transfer management before deleting your account." : "Deleting your account permanently removes your access. Facility incident history is retained."}</p></div>
    <AccountActionDialog open={confirm} busy={busy} blocked={manager} trigger="Delete account" title="Delete account"
      description="Deleting your account permanently removes your access. Facility incident history is retained."
      onOpenChange={next=>{if(!submitting.current){setConfirm(next);setHasPassword(false);setFailure("");}}}>
    <form className="intake-form" noValidate onSubmit={remove} onChange={event=>{
      setHasPassword(Boolean(new FormData(event.currentTarget).get("current_password")));
      setFailure("");
    }}>
      <PasswordField current placeholder="Enter your current password" label="Current password to delete account" name="current_password"/>
      {failure && <p role="alert" className="error">{failure}</p>}
      <div className="password-actions">
        <Dialog.Close asChild><Button disabled={busy} variant="outline">Cancel</Button></Dialog.Close>
        <Button disabled={busy || !hasPassword} type="submit" variant="danger" aria-busy={busy}>
          {busy ? <PendingLabel label="Deleting account…"/> : "Permanently delete"}
        </Button>
      </div>
    </form>
    </AccountActionDialog>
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
  const submitting=useRef(false);
  const loading=open && !members && !error;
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
    if(busy || submitting.current || !successor) return;
    const form=event.currentTarget;
    const password=new FormData(form).get("current_password");
    if(!password) return setError("Enter your current password.");
    submitting.current=true;
    setBusy(true);
    setError("");
    try {
      await api("facility/transfer-management",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({successor_id:successor.id,current_password:password}),
      });
      form.reset();
      onTransferred();
    } catch(err) {
      setError(err instanceof Error ? err.message : "Could not transfer management.");
      submitting.current=false;
      setBusy(false);
    }
  }

  return <section className="panel settings-action">
    <div><h2><UserRoundCheck size={19}/>Transfer management</h2>
      <p>Choose a resident or guard from this facility to take over as manager. Your account will become a resident account.</p>
    </div>
    <AccountActionDialog open={open} busy={busy || loading} trigger="Choose successor" title="Transfer management"
      description="Choose a resident or guard from this facility to take over as manager."
      onOpenChange={next=>{
        if (submitting.current) return;
        setOpen(next);
        if (!next) {setMembers(null);setSelected("");setError("");}
      }}>
      <form className="intake-form" onSubmit={transfer} noValidate>
        {loading && <p role="status">Loading members…</p>}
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
          <Dialog.Close asChild>
            <Button disabled={busy || loading} variant="outline">{members?.length===0 ? "Close" : "Cancel"}</Button>
          </Dialog.Close>
          {successor && <Button type="submit" disabled={busy} aria-busy={pending}>{pending?"Transferring…":"Confirm transfer"}</Button>}
        </div>
      </form>
    </AccountActionDialog>
  </section>;
}
