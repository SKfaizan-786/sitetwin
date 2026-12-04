import { roles, type Role } from "@/lib/contracts";
import { backendUrl, clearSession, sameOrigin, setAccountSession, setRole } from "@/lib/session";
import { forwardedAddress } from "@/lib/client-address.mjs";

const noCache = {"Cache-Control": "no-store"};
type RecoveryAction = "forgot-password" | "reset-password" | "request-otp" | "verify-otp";

function authHeaders(request: Request) {
  const headers = new Headers({"Content-Type": "application/json"});
  if (process.env.SITETWIN_SANITIZED_INGRESS === "1") {
    const client = forwardedAddress(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
    if (client) headers.set("X-Forwarded-For", client);
  }
  return headers;
}

function forwardAuth(request: Request, action: string, payload: object) {
  return fetch(backendUrl("auth/" + action), {
    method: "POST", headers: authHeaders(request), cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(16000), body: JSON.stringify(payload),
  });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) {
    console.warn("Session origin rejected", {origin: request.headers.get("origin"), host: request.headers.get("host"), configuredOrigin: process.env.WEB_ORIGIN});
    return Response.json({detail: "Origin rejected"}, {status: 403});
  }
  const body = await request.json().catch(() => null);
  switch (body?.action) {
    case "forgot-password":
    case "reset-password":
    case "request-otp":
    case "verify-otp":
      return handleRecovery(request, body.action,
        body.action === "forgot-password" ? {email: body.email}
        : body.action === "reset-password" ? {token: body.token, new_password: body.new_password}
        : body.action === "request-otp" ? {signup_id: body.signup_id}
        : {signup_id: body.signup_id, code: body.code});
  }
  if (typeof body?.email === "string" && typeof body?.password === "string" && (body.action === "join" || !("role" in body))) {
    const register = body.action === "register";
    const join = body.action === "join";
    const payload = join ? {email: body.email, password: body.password, name: body.name,
      facility_slug: body.facility_slug, role: body.role, trade: body.trade} : register ? {email: body.email, password: body.password, name: body.name,
      facility_name: body.facility_name, facility_slug: body.facility_slug, address_label: body.address_label}
      : {email: body.email, password: body.password};
    try {
      const reply = await forwardAuth(request, join ? "join" : register ? "register" : "login", payload);
      if (reply.status === 429) return Response.json({detail: "Too many attempts. Try again shortly."}, {status: 429, headers: noCache});
      if (join && [404,409,422].includes(reply.status)) return Response.json({detail: reply.status === 404 ?
        "Unknown facility join code." : reply.status === 409 ? "Email is already in use." : "Check your registration details."}, {status:reply.status,headers:noCache});
      if (register && [409,422].includes(reply.status)) return Response.json({detail: reply.status === 409
        ? "Email or facility slug is already in use." : "Check the facility details and password."}, {status:reply.status, headers:noCache});
      if (reply.status === 401 || reply.status === 422) {
        return Response.json({detail: "Invalid email or password."}, {status: 401, headers: noCache});
      }
      if (!reply.ok) throw new Error();
      const session = await reply.json();
      if ((register || join) && reply.status === 202 && typeof session.signup_id === "string") {
        return Response.json({signup_id: session.signup_id}, {status: 202, headers: noCache});
      }
      await setAccountSession(session.access_token, session.expires_in, request);
      return Response.json({role: session.user.role}, {headers: noCache});
    } catch {
      return Response.json({detail: "Sign-in is unavailable. Try again shortly."}, {status: 502, headers: noCache});
    }
  }
  if (body?.action || !roles.includes(body?.role as Role) || !(await setRole(body.role as Role, request, body.trade))) {
    return Response.json({detail: "Demo role unavailable"}, {status: 403});
  }
  return Response.json({role: body.role}, {headers: noCache});
}

async function handleRecovery(request: Request, action: RecoveryAction, payload: object) {
  try {
    const reply = await forwardAuth(request, action, payload);
    if (reply.ok) {
      if (action === "verify-otp") {
        const session = await reply.json();
        await setAccountSession(session.access_token, session.expires_in, request);
      }
      return new Response(null, {status: 204, headers: noCache});
    }
    if (reply.status >= 500) throw new Error();
    const detail = {
      "forgot-password": "Enter a valid email address.",
      "reset-password": "The reset link is invalid or expired. Request a new link.",
      "request-otp": "This signup has expired or reached its verification limit. Start again.",
      "verify-otp": "Invalid or expired verification code.",
    }[action];
    return Response.json({detail: reply.status === 429 ? "Too many attempts. Try again shortly."
      : reply.status === 409 ? "Email or facility slug is already in use." : detail}, {status: reply.status, headers: noCache});
  } catch {
    return Response.json({detail: "Account service unavailable. Try again shortly."}, {status: 502, headers: noCache});
  }
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) {
    console.warn("Session origin rejected", {origin: request.headers.get("origin"), host: request.headers.get("host"), configuredOrigin: process.env.WEB_ORIGIN});
    return Response.json({detail: "Origin rejected"}, {status: 403});
  }
  await clearSession();
  return new Response(null, {status: 204, headers: noCache});
}
