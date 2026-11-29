import { currentRole, sameOrigin, tokenFor } from "@/lib/session";
import { allowed } from "@/lib/proxy-policy";
import { forwardedAddress } from "@/lib/client-address.mjs";

export const runtime = "nodejs";

async function proxy(request: Request, context: {params: Promise<{path: string[]}>}) {
  const role = await currentRole();
  if (!role) return Response.json({detail: "Choose a demo role first"}, {status: 401});
  const path = (await context.params).path.join("/");
  if (!allowed(role, request.method, path) || (request.method === "POST" && !sameOrigin(request))) {
    return Response.json({detail: "Action unavailable for this role"}, {status: 403});
  }

  const url = new URL("/api/v1/" + path, process.env.SITETWIN_API_URL || "http://127.0.0.1:8000");
  if (path === "work-orders") {
    const query = new URL(request.url).searchParams;
    for (const key of ["limit", "offset"]) {
      const value = query.get(key);
      if (value !== null) url.searchParams.set(key, value);
    }
  }
  const headers = new Headers({"Authorization": "Bearer " + tokenFor(role)});
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("Content-Type", contentType);
  if (path === "reports" && process.env.SITETWIN_SANITIZED_INGRESS === "1") {
    const client = forwardedAddress(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
    if (client) headers.set("X-Forwarded-For", client);
  }
  const init: RequestInit & {duplex?: "half"} = {
    method: request.method, headers, cache: "no-store", redirect: "manual", signal: request.signal,
  };
  if (request.method === "POST" && request.body) {
    init.body = request.body;
    init.duplex = "half";
  }
  try {
    const upstream = await fetch(url, init);
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      return Response.json({detail: "Unexpected backend redirect"}, {status: 502});
    }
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

export { proxy as GET, proxy as POST };
