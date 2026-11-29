import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/backend/[...path]/route";
import { sanitizeClientAddress } from "@/lib/client-address.mjs";

vi.mock("@/lib/session", () => ({
  currentRole: async () => "resident",
  sameOrigin: () => true,
  tokenFor: () => "synthetic-token",
}));

const upstream = vi.fn<typeof fetch>();
beforeEach(() => {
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
