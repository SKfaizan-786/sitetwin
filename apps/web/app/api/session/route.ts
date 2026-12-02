import { roles, type Role } from "@/lib/contracts";
import { backendUrl, clearSession, sameOrigin, setAccountSession, setRole } from "@/lib/session";
import { forwardedAddress } from "@/lib/client-address.mjs";

const noCache = {"Cache-Control": "no-store"};

export async function POST(request: Request) {
  if (!sameOrigin(request)) {
    console.warn("Session origin rejected", {origin: request.headers.get("origin"), host: request.headers.get("host"), configuredOrigin: process.env.WEB_ORIGIN});
    return Response.json({detail: "Origin rejected"}, {status: 403});
  }
  const body = await request.json().catch(() => null);
  if (typeof body?.email === "string" && typeof body?.password === "string" && (body.action === "join" || !("role" in body))) {
    const register = body.action === "register";
    const join = body.action === "join";
    const payload = join ? {email: body.email, password: body.password, name: body.name,
      facility_slug: body.facility_slug, role: body.role, trade: body.trade} : register ? {email: body.email, password: body.password, name: body.name,
      facility_name: body.facility_name, facility_slug: body.facility_slug, address_label: body.address_label}
      : {email: body.email, password: body.password};
    const headers = new Headers({"Content-Type": "application/json"});
    if (process.env.SITETWIN_SANITIZED_INGRESS === "1") {
      const client = forwardedAddress(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
      if (client) headers.set("X-Forwarded-For", client);
    }
    try {
      const reply = await fetch(backendUrl(join ? "auth/join" : register ? "auth/register" : "auth/login"), {
        method: "POST", headers, cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify(payload),
      });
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

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) {
    console.warn("Session origin rejected", {origin: request.headers.get("origin"), host: request.headers.get("host"), configuredOrigin: process.env.WEB_ORIGIN});
    return Response.json({detail: "Origin rejected"}, {status: 403});
  }
  await clearSession();
  return new Response(null, {status: 204, headers: noCache});
}
