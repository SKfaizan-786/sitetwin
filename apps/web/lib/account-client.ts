export async function postAccount(action: string, fields: object) {
  const reply = await fetch("/api/session", {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({...fields, action}),
  });
  if (!reply.ok) {
    const failure = await reply.json().catch(() => null);
    throw new Error(typeof failure?.detail === "string" ? failure.detail : "Account service unavailable. Try again shortly.");
  }
  return reply;
}
