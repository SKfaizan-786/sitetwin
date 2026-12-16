"use client";

import { SelectField } from "./ui/select-field";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { postAccount } from "@/lib/account-client";
import { useAuthValidation } from "./auth-validation";
import type { Role } from "@/lib/contracts";
import { Button, PendingLabel } from "./ui/button";
import { AuthLayout } from "./auth-layout";
import { BadgeIcon, useDemoEntry } from "./public-controls";

function generatedSlug(name: string, suffix: string) {
  const base = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").slice(0, 68).replace(/^-|-$/g, "");
  return (base || "facility") + "-" + suffix;
}

function FacilityFields({validation}: {validation: ReturnType<typeof useAuthValidation>}) {
  const [name, setName] = useState("");
  const [suffix, setSuffix] = useState("");
  const [override, setOverride] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const slug = override ?? (name ? generatedSlug(name, suffix) : "");
  return <>
    <div><label>Facility name<input {...validation.props("facility_name")} required name="facility_name" placeholder="e.g. Sunrise Residency" autoComplete="organization" maxLength={160} value={name}
      onChange={event => {setName(event.target.value); if (!suffix) setSuffix(crypto.randomUUID().slice(0, 8));}}/></label>{validation.message("facility_name")}</div>
    {editing ? <div><label>Facility join code<input {...validation.props("facility_slug")} name="facility_slug" placeholder="e.g. sunrise-residency" required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80}
      title="Use lowercase letters, numbers, and single hyphens between words." value={slug} onChange={event => setOverride(event.target.value)}/></label>{validation.message("facility_slug")}</div>
      : <><input type="hidden" name="facility_slug" value={slug}/>{slug && <div className="slug-preview">Join code <code>{slug}</code>
        <button type="button" onClick={() => setEditing(true)}>Edit</button></div>}</>}
    <details className="optional-address"><summary>Add an address label (optional)</summary>
      <label>Address label<input name="address_label" maxLength={160} placeholder="e.g., Block A, Salt Lake, Kolkata"/></label></details>
  </>;
}

export function AccountForm({register = false, transferred=false, destination="/workspace", demoRole}: {
  register?: boolean; transferred?:boolean; destination?: string; demoRole?: Role;
}) {
  const validation = useAuthValidation();
  const [join,setJoin] = useState(false);
  const [role,setRole] = useState("resident");
  const [visible,setVisible] = useState(false);
  const router = useRouter();
  const [pending,setPending] = useState<"submit" | "resend" | null>(null);
  const [error,setError] = useState("");
  const [verification,setVerification] = useState<{id:string; email:string} | null>(null);
  const [notice,setNotice] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  const demo = useDemoEntry(demoRole);
  const locked = pending !== null || demo.opening !== null;
  const demoButton = demo.buttonProps("account");
  useEffect(() => { if (verification) codeInput.current?.focus(); }, [verification]);

  async function resend() {
    if (locked || !verification) return;
    validation.clear();
    setPending("resend");
    setError("");
    setNotice("");
    try {
      await postAccount("request-otp", {signup_id: verification.id});
      if (codeInput.current) codeInput.current.value = "";
      setNotice("A new code was requested. Check your inbox.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not request another code.");
    } finally {
      setPending(null);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    if (!validation.validate(event.currentTarget)) { setError(""); return; }
    setPending("submit");
    setError("");
    setNotice("");
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (register && !join && !verification) fields.address_label = String(fields.address_label || "").trim() || fields.facility_name;
    try {
      if (verification) {
        await postAccount("verify-otp", {signup_id: verification.id, code: fields.code});
      } else {
        const reply = await postAccount(join ? "join" : register ? "register" : "login", fields);
        if (register && reply.status === 202) {
          const {signup_id} = await reply.json();
          setVerification({id: signup_id, email: String(fields.email)});
          setPending(null);
          return;
        }
      }
      router.replace(register && !join ? (verification ? "/setup?verified=1" : "/setup") : destination);
      router.refresh();
    } catch(err) {
      setError(err instanceof Error ? err.message : "Account service unavailable.");
      setPending(null);
    }
  }
  return <AuthLayout>
    {verification ? <form key="verification" className="intake-form auth-verify" noValidate onSubmit={submit} onChange={validation.onChange}>
      <h1>Verify your email</h1>
      <p>Enter the 6-digit code sent to <strong>{verification.email}</strong>.</p>
      <div><label>Verification code<input {...validation.props("code")} ref={codeInput} name="code" placeholder="6-digit code" autoComplete="one-time-code" inputMode="numeric"
        pattern="[0-9]{6}" title="Enter the 6-digit verification code." maxLength={6} required/></label>{validation.message("code")}</div>
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <Button type="submit" disabled={locked} aria-busy={pending === "submit"}>
        {pending === "submit" ? <PendingLabel label="Verifying..."/> : "Verify email"}
      </Button>
      <div className="auth-link-row">
        <button type="button" className="account-link" disabled={locked} onClick={resend} aria-busy={pending === "resend"}>
          {pending === "resend" ? <PendingLabel label="Sending code..."/> : "Resend code"}
        </button>
        <button type="button" className="account-link" disabled={locked} onClick={() => {
          validation.clear();setVerification(null); setNotice(""); setError("");
        }}>Start over</button>
      </div>
    </form> :
      <form className="intake-form" noValidate onSubmit={submit} onChange={validation.onChange}><h1>{join ? "Join your facility" : register ? "Create your facility" : "Sign in"}</h1>
      {transferred && <p className="password-success" role="status">Management transferred. Sign in again as a resident.</p>}
        {register && <div className="floor-filters">{["Create a Facility (Manager)", "Join a Facility"].map((label,i) =>
          <button type="button" key={label} disabled={locked} aria-pressed={join === Boolean(i)} onClick={() => {validation.clear();setJoin(Boolean(i));setError("");}}>{label}</button>)}</div>}
        {register && <><div><label>Your name<input {...validation.props("name")} required name="name" placeholder="Your full name" autoComplete="name" maxLength={160}/></label>{validation.message("name")}</div>
          {join ? <><div><div><label>Facility Join Code<input {...validation.props("facility_slug", "join-code-hint")} required name="facility_slug" placeholder="Code from your manager" maxLength={80} /></label>{validation.message("facility_slug")}</div>
            <small className="muted" id="join-code-hint">Ask your building manager for your Facility Join Code, or try the live demo without one.</small></div>
            <label>Role<SelectField label="Role" name="role" value={role} onValueChange={value=>setRole(value)}><option value="resident">Resident</option><option value="guard">Guard</option><option value="technician">Technician</option></SelectField></label>
            {role === "technician" && <label>Trade<SelectField label="Trade" name="trade"><option value="electrical_motor">Electrical / motor</option><option value="plumbing">Plumbing</option><option value="hvac_ac">HVAC / AC</option><option value="civil_safety">Civil safety</option></SelectField></label>}</> : <FacilityFields validation={validation}/>}</>}
        <div><label>{register && !join ? "Work email" : "Email"}<input {...validation.props("email")} required type="email" autoComplete="username" name="email" placeholder="you@facility.com"/></label>{validation.message("email")}</div>
        <div><div className="auth-link-row"><label htmlFor="account-password">Password</label>
          {!register && <Link className="account-link" href="/forgot-password">Forgot password?</Link>}</div>
          <div className="password-field"><input id="account-password" required type={visible ? "text" : "password"} name="password"
          placeholder={register ? "At least 12 characters" : "Your password"}
          autoComplete={register ? "new-password" : "current-password"} minLength={register ? 12 : 1} maxLength={256} {...validation.props("password", register ? "password-hint" : undefined)}/>
          <button type="button" aria-label={visible ? "Hide password" : "Show password"} onClick={() => setVisible(!visible)}><BadgeIcon icon={visible ? EyeOff : Eye}/></button></div>
          {validation.message("password") || (register && <small id="password-hint">At least 12 characters</small>)}</div>
        {error && <p role="alert" className="error">{error}</p>}
        <Button disabled={locked} type="submit" aria-busy={pending === "submit"}>
          {pending === "submit" ? <PendingLabel label={join ? "Joining facility..." : register ? "Creating account..." : "Signing in..."}/>
            : join ? "Join facility" : register ? "Create Your Facility Account" : "Sign In"}
        </Button>
        <div className="or-divider">or</div>
        <button className="button button-outline" {...demoButton} disabled={locked || demoButton.disabled}>
          {demo.opening ? <PendingLabel label="Opening demo..."/> : <>Explore Demo Building Without Account <ArrowRight size={16} strokeWidth={1.5}/></>}
        </button>
        {demo.message && <small role="status">{demo.message}</small>}
        <Link className="account-link" href={register ? "/login" : "/register"}>{register ? "Already registered? Sign in" : "Create a facility account"}</Link>
      </form>}
  </AuthLayout>;
}
