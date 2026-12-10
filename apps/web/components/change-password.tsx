"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {CheckCircle2,X} from "lucide-react";
import {useState,type FormEvent} from "react";
import {api} from "@/lib/api";
import {formError} from "@/lib/form-validation";
import {Button,PendingLabel} from "./ui/button";
import {PasswordField} from "./password-field";

export function ChangePassword() {
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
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
    setBusy(true);setError("");
    try {
      await api("auth/change-password",{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({current_password:fields.current_password,new_password:fields.new_password}),
      });
      form.reset();setChanged(true);
    } catch(err) {
      setError(err instanceof Error ? err.message : "Could not update password.");
    } finally {setBusy(false);}
  }
  return <Dialog.Root open={open} onOpenChange={next=>{if(!busy){setOpen(next);setError("");setChanged(false);}}}>
    <Dialog.Trigger className="password-link">Change password</Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="sheet-overlay"/><Dialog.Content className="password-dialog panel">
      <div className="password-dialog-header">
        <Dialog.Title>Change password</Dialog.Title>
        <Dialog.Close asChild><button type="button" className="dialog-close" aria-label="Close" disabled={busy}><X size={18} aria-hidden="true"/></button></Dialog.Close>
      </div>
      <Dialog.Description className="muted">Use your current password to choose a new one for your account.</Dialog.Description>
      {changed ? <>
        <p role="status" className="password-success"><CheckCircle2 size={16} aria-hidden="true"/>Password updated.</p>
        <div className="password-actions"><Dialog.Close asChild><Button>Done</Button></Dialog.Close></div>
      </> : <form className="intake-form" noValidate onChange={()=>{if(error) setError("");}} onSubmit={submit}>
        <PasswordField label="Current password" name="current_password" current/>
        <PasswordField label="New password" name="new_password"/>
        <PasswordField label="Confirm password" name="confirm_password" hint={false}/>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="password-actions">
          <Dialog.Close asChild><Button disabled={busy} variant="outline">Cancel</Button></Dialog.Close>
          <Button type="submit" disabled={busy} aria-busy={busy}>
            {busy ? <PendingLabel label="Updating password..."/> : "Update password"}
          </Button>
        </div>
      </form>}
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
