export function fieldError(field: HTMLInputElement): string {
  if (!field.willValidate) return "";
  const {validity, value} = field;
  const label = field.labels?.[0]?.textContent?.trim() || "This field";
  let message = "";
  const plainText = field.type === "text" && !field.autocomplete.endsWith("password");
  if (validity.valueMissing || (field.required && plainText && !value.trim())) {
    message = `${label} is required.`;
  } else if (validity.typeMismatch && field.type === "email") {
    message = "Enter a valid email address.";
  } else if (validity.patternMismatch) {
    message = field.title || `Check the format of ${label.toLowerCase()}.`;
  } else if (field.minLength > 0 && value.length < field.minLength && value.length > 0) {
    message = `${label} must be at least ${field.minLength} characters.`;
  } else if (!validity.valid) {
    message = `Check ${label.toLowerCase()} and try again.`;
  }
  return message;
}

export function formError(form: HTMLFormElement): string {
  for (const field of Array.from(form.elements)) {
    if (!(field instanceof HTMLInputElement)) continue;
    const message = fieldError(field);
    if (message) {
      field.focus();
      return message;
    }
  }
  return "";
}
