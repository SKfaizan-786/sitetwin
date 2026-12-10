"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { postAccount } from "@/lib/account-client";
import { formError } from "@/lib/form-validation";
import { AuthLayout } from "./auth-layout";
import { PasswordField } from "./password-field";
import { Button, PendingLabel } from "./ui/button";

export function PasswordRecovery({resetToken}: {resetToken?: string}) {
  const reset = resetToken !== undefined;
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const validation = formError(event.currentTarget);
    if (validation) { setError(validation); return; }
    const fields = new FormData(event.currentTarget);
    if (reset && fields.get("new_password") !== fields.get("confirm_password")) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (reset) await postAccount("reset-password", {token: resetToken, new_password: fields.get("new_password")});
      else await postAccount("forgot-password", {email: fields.get("email")});
      setComplete(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete the request. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <AuthLayout>
    <form className="intake-form" noValidate onSubmit={submit}>
      <h1>{reset ? "Reset your password" : "Forgot your password?"}</h1>
      {complete ? <p role="status">{reset ? "Password updated. You can now sign in with your new password."
        : "If an account exists for that email, we’ll send a reset link."}</p>
      : reset && !resetToken ? <p role="alert">This reset link is missing or invalid.</p>
      : <>
        {reset ? <>
          <PasswordField label="New password" name="new_password"/>
          <PasswordField label="Confirm new password" name="confirm_password" hint={false}/>
        </> : <>
          <p>Enter the email address you use to sign in.</p>
          <label>Email<input name="email" type="email" autoComplete="email" required/></label>
        </>}
        {error && <p role="alert" className="error">{error}</p>}
        <Button type="submit" disabled={busy} aria-busy={busy}>
          {busy ? <PendingLabel label={reset ? "Updating password..." : "Sending reset link..."}/>
            : reset ? "Update password" : "Send reset link"}
        </Button>
      </>}
      {reset && !complete && (!resetToken || error) && <Link className="account-link" href="/forgot-password">Request a new reset link</Link>}
      <Link className="account-link" href="/login">Back to sign in</Link>
    </form>
  </AuthLayout>;
}
