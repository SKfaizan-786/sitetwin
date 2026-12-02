import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { roles, type Role } from "./contracts";

const COOKIE = "sitetwin_demo";
const ACCOUNT_COOKIE = "sitetwin_session";
const SESSION_SECONDS = 8 * 60 * 60;
const tokenNames: Record<Role, string> = {
  resident: "WEB_DEMO_RESIDENT_TOKEN", guard: "WEB_DEMO_GUARD_TOKEN",
  manager: "WEB_DEMO_MANAGER_TOKEN", technician: "WEB_DEMO_TECHNICIAN_TOKEN",
};

function secret() {
  const key = process.env.WEB_DEMO_SESSION_SECRET;
  return process.env.WEB_DEMO_ENABLED === "true" && key && key.length >= 32 ? key : undefined;
}

export function availableRoles() {
  return secret() ? roles.filter((role) => Boolean(tokenFor(role))) : [];
}

export function preferredDemoRole(): Role | undefined {
  const enabled = availableRoles();
  return enabled.includes("manager") ? "manager" : enabled[0];
}

export function tokenFor(role: Role) {
  if (!secret()) return undefined;
  const explicit = process.env[tokenNames[role]]?.trim();
  if (explicit) return explicit;
  try {
    // A shared server environment can supply exactly one identity per demo role.
    const entries = Object.entries(JSON.parse(process.env.API_AUTH_TOKENS || "{}") as Record<string, {role?: string} | null>);
    const candidates = entries.filter(([token, principal]) => token.trim() && principal?.role === role);
    return candidates.length === 1 ? candidates[0][0] : undefined;
  } catch {
    return undefined;
  }
}

function signature(value: string, key: string) {
  return createHmac("sha256", key).update(value).digest("base64url");
}

export async function currentRole(): Promise<Role | null> {
  const key = secret();
  const cookie = (await cookies()).get(COOKIE)?.value;
  if (!key || !cookie) return null;
  const [role, expires, signed, ...extra] = cookie.split(".");
  if (extra.length || !roles.includes(role as Role) || !/^\d+$/.test(expires) ||
      Number(expires) <= Math.floor(Date.now() / 1000) || !signed) return null;
  const actual = Buffer.from(signed);
  const expected = Buffer.from(signature(role + "." + expires, key));
  return actual.length === expected.length && timingSafeEqual(actual, expected) && tokenFor(role as Role)
    ? role as Role : null;
}

export async function setRole(role: Role, request: Request) {
  const key = secret();
  if (!key || !tokenFor(role)) {
    console.warn("Demo session unavailable:", process.env.WEB_DEMO_ENABLED !== "true" ? "WEB_DEMO_ENABLED is disabled" :
      !key ? "WEB_DEMO_SESSION_SECRET must contain at least 32 characters" : "Missing or ambiguous demo token for " + role);
    return false;
  }
  const value = role + "." + (Math.floor(Date.now() / 1000) + SESSION_SECONDS);
  const jar = await cookies();
  jar.delete(ACCOUNT_COOKIE);
  jar.set(COOKIE, value + "." + signature(value, key), {
    httpOnly: true, sameSite: "lax", path: "/", maxAge: SESSION_SECONDS,
    secure: (process.env.WEB_ORIGIN || request.url).startsWith("https://"),
  });
  return true;
}

export function backendUrl(path: string) {
  return new URL("/api/v1/" + path, process.env.SITETWIN_API_URL || "http://127.0.0.1:8000");
}

export async function accountToken() {
  return (await cookies()).get(ACCOUNT_COOKIE)?.value;
}

export async function currentAccount(): Promise<{role: Role; name: string; facility: {name: string; slug:string}} | null> {
  const token = await accountToken();
  if (!token) return null;
  try {
    const response = await fetch(backendUrl("auth/me"), {
      headers: {Authorization: "Bearer " + token}, cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const profile = await response.json();
    return roles.includes(profile?.role) && typeof profile?.facility?.name === "string"
      ? {role: profile.role, name: profile.name, facility: {name: profile.facility.name, slug: profile.facility.slug}} : null;
  } catch {
    return null;
  }
}

export async function setAccountSession(token: string, maxAge: number, request: Request) {
  const jar = await cookies();
  jar.delete(COOKIE);
  jar.set(ACCOUNT_COOKIE, token, {
    httpOnly: true, sameSite: "lax", path: "/", maxAge,
    secure: (process.env.WEB_ORIGIN || request.url).startsWith("https://"),
  });
}

export async function clearSession() {
  const jar = await cookies();
  jar.delete(COOKIE);
  jar.delete(ACCOUNT_COOKIE);
}

export function sameOrigin(request: Request) {
  const target = new URL(request.url);
  // The custom Next server binds to 0.0.0.0. Host carries the browser-facing authority.
  const host = request.headers.get("host");
  if (host) target.host = host;
  const expected = process.env.WEB_ORIGIN ? new URL(process.env.WEB_ORIGIN).origin : target.origin;
  return request.headers.get("origin") === expected;
}
