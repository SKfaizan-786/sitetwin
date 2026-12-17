import { accountToken, backendUrl, clearSession, currentDemo, sameOrigin, tokenFor } from "@/lib/session";
import { allowed } from "@/lib/proxy-policy";
import { roles } from "@/lib/contracts";
import { forwardedAddress } from "@/lib/client-address.mjs";

export const runtime = "nodejs";

async function proxy(request: Request, context: {params: Promise<{path: string[]}>}) {
  const token = await accountToken();
  const demo = token ? null : await currentDemo();
  const role=demo?.role;
  const bearer = token ?? (role ? tokenFor(role,demo?.trade) : undefined);
  if (!bearer) return Response.json({detail: "Sign in to continue"}, {status: 401});
  const path = (await context.params).path.join("/");
  // FastAPI validates the account token and enforces the account's role and tenant.
  const allowedPath = path === "auth/change-password" ? Boolean(token) && request.method === "POST" : role ? allowed(role, request.method, path)
    : roles.some((candidate) => allowed(candidate, request.method, path));
  if ((!token && (path.startsWith("facility/") || path === "auth/me" || request.method === "DELETE")) ||
      !allowedPath || (request.method !== "GET" && !sameOrigin(request))) {
    return Response.json({detail: "Action unavailable for this role"}, {status: 403});
  }

  const url = backendUrl(path);
  if (path === "work-orders" || path === "reports/mine") {
    const query = new URL(request.url).searchParams;
    for (const key of ["limit", "offset"]) {
      const value = query.get(key);
      if (value !== null) url.searchParams.set(key, value);
    }
  }
  const headers = new Headers({"Authorization": "Bearer " + bearer});
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("Content-Type", contentType);
  if (["reports", "facility/transfer-management", "auth/change-password", "auth/me"].includes(path) && process.env.SITETWIN_SANITIZED_INGRESS === "1") {
    const client = forwardedAddress(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
    if (client) headers.set("X-Forwarded-For", client);
  }
  const init: RequestInit & {duplex?: "half"} = {
    method: request.method, headers, cache: "no-store", redirect: "manual", signal: request.signal,
  };
  if (request.method !== "GET" && request.body) {
    init.body = request.body;
    init.duplex = "half";
  }
  try {
    const upstream = await fetch(url, init);
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      return Response.json({detail: "Unexpected backend redirect"}, {status: 502});
    }
    const endsSession = (request.method === "DELETE" && path === "auth/me") ||
      (request.method === "POST" && path === "facility/transfer-management");
    if (endsSession && upstream.status === 204) await clearSession();
    const responseHeaders = new Headers({"Cache-Control": "no-store, no-transform"});
    for (const key of ["content-type", "retry-after"]) {
      const value = upstream.headers.get(key);
      if (value) responseHeaders.set(key, value);
    }
    if (path === "twin/stream") responseHeaders.set("X-Accel-Buffering", "no");
    return new Response(upstream.body, {status: upstream.status, headers: responseHeaders});
  } catch {
    return Response.json({detail: "SiteTwin API is unavailable. Check the API service and retry."}, {status: 502});
  }
}

export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST };
