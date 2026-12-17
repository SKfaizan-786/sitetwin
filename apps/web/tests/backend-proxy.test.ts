import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, PATCH, POST } from "@/app/api/backend/[...path]/route";
import { POST as signIn } from "@/app/api/session/route";
import { sanitizeClientAddress } from "@/lib/client-address.mjs";

const {accountToken, setAccountSession} = vi.hoisted(() => ({
  accountToken: vi.fn<() => Promise<string | undefined>>(),
  setAccountSession: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  accountToken,
  backendUrl: (path: string) => new URL("/api/v1/" + path, "http://api.test"),
  currentDemo: async () => ({role:"resident"}),
  sameOrigin: () => true,
  tokenFor: () => "synthetic-token",
  setAccountSession,
}));

const upstream = vi.fn<typeof fetch>();
beforeEach(() => {
  accountToken.mockReset().mockResolvedValue(undefined);
  setAccountSession.mockReset();
  upstream.mockReset().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", upstream);
  vi.stubEnv("SITETWIN_SANITIZED_INGRESS", "1");
});
afterEach(() => vi.unstubAllEnvs());
afterEach(() => vi.unstubAllGlobals());

async function submit(headers: HeadersInit) {
  return POST(new Request("http://web.test/api/backend/reports", {
    method: "POST", headers, body: "{}",
  }), {params: Promise.resolve({path: ["reports"]})});
}

it("allows profile changes only with a real account session", async () => {
  const updateName = () => PATCH(new Request("http://web.test/api/backend/auth/me", {
    method: "PATCH", headers: {"Content-Type": "application/json"}, body: '{"name":"New Name"}',
  }), {params: Promise.resolve({path: ["auth", "me"]})});

  expect((await updateName()).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();

  accountToken.mockResolvedValue("synthetic-account-token");
  expect((await updateName()).status).toBe(200);
  const [url, init] = upstream.mock.calls[0];
  expect(String(url)).toBe("http://api.test/api/v1/auth/me");
  expect(init?.method).toBe("PATCH");
  expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic-account-token");
  expect(await new Response(init?.body).json()).toEqual({name:"New Name"});
});

it.each([
  [{"x-forwarded-for": "unknown, 2001:db8::a, 198.51.100.17"}, "2001:db8::a"],
  [{"x-forwarded-for": "invalid", "x-real-ip": "198.51.100.17"}, "198.51.100.17"],
])("forwards one valid address from sanitized ingress", async (headers, expected) => {
  await submit(headers);
  const sent = new Headers(upstream.mock.calls[0][1]?.headers);
  expect(sent.get("x-forwarded-for")).toBe(expected);
  expect(sent.has("x-real-ip")).toBe(false);
  expect(sent.get("authorization")).toBe("Bearer synthetic-token");
});

it("omits forwarding outside the sanitized server", async () => {
  vi.stubEnv("SITETWIN_SANITIZED_INGRESS", "");
  await submit({"x-forwarded-for": "198.51.100.8"});
  expect(new Headers(upstream.mock.calls[0][1]?.headers).has("x-forwarded-for")).toBe(false);
});

it("stores the account bearer through the server session helper and returns only the role", async () => {
  upstream.mockResolvedValueOnce(Response.json({
    access_token: "synthetic-session", expires_in: 3600, user: {role: "technician"},
  }));
  const request = new Request("http://web.test/api/session", {
    method: "POST", body: JSON.stringify({email: "tech@example.com", password: "synthetic password"}),
  });
  const reply = await signIn(request);
  expect(upstream.mock.calls[0][0]).toEqual(new URL("http://api.test/api/v1/auth/login"));
  expect(setAccountSession).toHaveBeenCalledWith("synthetic-session", 3600, request);
  expect(await reply.json()).toEqual({role: "technician"});
});

it("registers a manager through FastAPI and keeps the session token server-side", async () => {
  upstream.mockResolvedValueOnce(Response.json({access_token:"synthetic-registration",expires_in:3600,user:{role:"manager"}}));
  const fields={name:"Manager",facility_name:"Tower",facility_slug:"tower",address_label:"West",email:"manager@example.com",password:"synthetic password"};
  const request=new Request("http://web.test/api/session",{method:"POST",body:JSON.stringify({action:"register",...fields})});
  const reply=await signIn(request);
  expect(upstream.mock.calls[0][0]).toEqual(new URL("http://api.test/api/v1/auth/register"));
  expect(JSON.parse(String(upstream.mock.calls[0][1]?.body))).toEqual(fields);
  expect(setAccountSession).toHaveBeenCalledWith("synthetic-registration",3600,request);
  expect(await reply.json()).toEqual({role:"manager"});
});

it("sets an account cookie only after the signup challenge has been verified", async () => {
  upstream.mockResolvedValueOnce(Response.json({signup_id:"synthetic-signup"}, {status:202}));
  const register = new Request("http://web.test/api/session", {method:"POST", body:JSON.stringify({
    action:"register", email:"manager@example.com", password:"synthetic password",
  })});
  const pending = await signIn(register);
  expect(pending.status).toBe(202);
  expect(await pending.json()).toEqual({signup_id:"synthetic-signup"});
  expect(setAccountSession).not.toHaveBeenCalled();

  upstream.mockResolvedValueOnce(Response.json({access_token:"synthetic-verified-session", expires_in:3600}));
  const verify = new Request("http://web.test/api/session", {method:"POST", body:JSON.stringify({
    action:"verify-otp", signup_id:"synthetic-signup", code:"012345",
  })});
  const verified = await signIn(verify);
  expect(upstream.mock.calls[1][0]).toEqual(new URL("http://api.test/api/v1/auth/verify-otp"));
  expect(verified.status).toBe(204);
  expect(setAccountSession).toHaveBeenCalledWith("synthetic-verified-session", 3600, verify);
});

it("uses the account bearer for My Assigned Jobs", async () => {
  accountToken.mockResolvedValue("synthetic-session");
  const request = new Request("http://web.test/api/backend/work-orders");
  const reply = await GET(request, {params: Promise.resolve({path: ["work-orders"]})});
  expect(reply.ok).toBe(true);
  expect(new Headers(upstream.mock.calls[0][1]?.headers).get("authorization")).toBe("Bearer synthetic-session");
});

it("replaces spoofed headers from an untrusted socket peer", () => {
  const request = {
    socket: {remoteAddress: "::ffff:192.0.2.1"},
    headers: {"x-forwarded-for": "198.51.100.17", "x-real-ip": "198.51.100.18"},
  } as unknown as IncomingMessage;
  sanitizeClientAddress(request, new Set(["192.0.2.2"]));
  expect(request.headers["x-forwarded-for"]).toBe("192.0.2.1");
  expect(request.headers["x-real-ip"]).toBeUndefined();
});

it("keeps a valid client address published by the trusted edge", () => {
  const request = {
    socket: {remoteAddress: "192.0.2.2"},
    headers: {"x-forwarded-for": "bad, 198.51.100.17, 192.0.2.2"},
  } as unknown as IncomingMessage;
  sanitizeClientAddress(request, new Set(["192.0.2.2"]));
  expect(request.headers["x-forwarded-for"]).toBe("198.51.100.17");
});
