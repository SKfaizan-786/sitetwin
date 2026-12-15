"use client";

import {useId,useState} from "react";
import {Eye,EyeOff} from "lucide-react";

export function PasswordField({label,name,current=false,hint,placeholder}:{placeholder?:string;label:string;name:string;current?:boolean;hint?:string|false}) {
  const id=useId();
  const [visible,setVisible]=useState(false);
  const Icon=visible ? EyeOff : Eye;
  const hintText=hint===undefined ? (current ? undefined : "At least 12 characters") : hint || undefined;
  return <div>
    <label htmlFor={id}>{label}</label>
    <div className="password-field">
      <input id={id} name={name} placeholder={placeholder} required type={visible ? "text" : "password"}
        autoComplete={current ? "current-password" : "new-password"} minLength={current ? undefined : 12}
        maxLength={256} aria-describedby={hintText ? id+"-hint" : undefined}/>
      <button type="button" aria-label={(visible ? "Hide " : "Show ")+label.toLowerCase()} aria-pressed={visible}
        onClick={()=>setVisible(!visible)}><span className="badge-icon"><Icon size={16} strokeWidth={1.5} aria-hidden="true"/></span></button>
    </div>
    {hintText && <small id={id+"-hint"} className="field-hint">{hintText}</small>}
  </div>;
}
