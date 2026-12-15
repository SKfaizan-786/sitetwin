import { useId, useState, type FormEvent } from "react";
import { fieldError } from "@/lib/form-validation";

export function useAuthValidation() {
  const prefix = useId();
  const [errors, setErrors] = useState<Record<string, string>>({});

  function validate(form: HTMLFormElement) {
    const next: Record<string, string> = {};
    let first: HTMLInputElement | undefined;
    for (const input of Array.from(form.elements)) {
      if (!(input instanceof HTMLInputElement)) continue;
      const message = fieldError(input);
      if (message) {
        first ??= input;
        next[input.name] = message;
      }
    }
    setErrors(next);
    first?.focus();
    return !first;
  }

  function props(name: string, hint?: string) {
    return {
      "aria-invalid": !!errors[name],
      "aria-describedby": errors[name] ? prefix + name : hint,
    };
  }

  function message(name: string) {
    return errors[name] && <small role="alert" className="field-error" id={prefix + name}>{errors[name]}</small>;
  }

  function onChange(event: FormEvent<HTMLFormElement>) {
    const input = event.target;
    if (input instanceof HTMLInputElement && errors[input.name]) {
      const message = fieldError(input);
      setErrors(current => ({...current, [input.name]: message}));
    }
  }

  return {validate, props, message, onChange, clear: () => setErrors({})};
}
