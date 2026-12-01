import { roles, type Role } from "@/lib/contracts";
import { backendUrl, clearSession, sameOrigin, setAccountSession, setRole } from "@/lib/session";
import { forwardedAddress } from "@/lib/client-address.mjs";

const noCache = {"Cache-Control": "no-store"};

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({detail: "Origin rejected"}, {status: 403});
  const body = await request.json().catch(() => null);
  if (typeof body?.email === "string" && typeof body?.password === "string" && !("role" in body)) {
    const headers = new Headers({"Content-Type": "application/json"});
    if (process.env.SITETWIN_SANITIZED_INGRESS === "1") {
      const client = forwardedAddress(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
      if (client) headers.set("X-Forwarded-For", client);
    }
    try {
      const reply = await fetch(backendUrl("auth/login"), {
        method: "POST", headers, cache: "no-store", redirect: "error",
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({email: body.email, password: body.password}),
      });
      if (reply.status === 429) return Response.json({detail: "Too many attempts. Try again shortly."}, {status: 429, headers: noCache});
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
  if (!roles.includes(body?.role as Role) || !(await setRole(body.role as Role, request))) {
    return Response.json({detail: "Demo role unavailable"}, {status: 403});
  }
  return Response.json({role: body.role}, {headers: noCache});
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return Response.json({detail: "Origin rejected"}, {status: 403});
  await clearSession();
  return new Response(null, {status: 204, headers: noCache});
}
