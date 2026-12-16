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

const techSubjects: Record<string,string> = {
  Electrical:"6be94d1a-286f-5337-a50e-b0deaf6e7a32", Plumbing:"2043b192-4e46-562b-ad27-ab5103ee2e3c",
  HVAC:"9dc41b9f-8428-5bb9-bd28-068c1c3d36b7", Civil:"572ca8c8-6b86-5b69-b29b-b48000f0aff1",
};
export function demoTrades() {
  return Object.keys(techSubjects).filter(trade=>tokenFor("technician",trade));
}

function secret() {
  const key = process.env.WEB_DEMO_SESSION_SECRET;
  return process.env.WEB_DEMO_ENABLED === "true" && key && key.length >= 32 ? key : undefined;
}

export function availableRoles() {
  return secret() ? roles.filter((role) => Boolean(tokenFor(role)) || (role==="technician" && demoTrades().length>0)) : [];
}

export function preferredDemoRole(): Role | undefined {
  const enabled = availableRoles();
  return enabled.includes("manager") ? "manager" : enabled[0];
}

export function tokenFor(role: Role, trade?:string) {
  if (!secret()) return undefined;
  if (trade && (role!=="technician" || !Object.hasOwn(techSubjects,trade))) return undefined;
  const explicit = process.env[trade ? "WEB_DEMO_TECHNICIAN_"+trade.toUpperCase()+"_TOKEN" : tokenNames[role]]?.trim();
  if (explicit) return explicit;
  try {
    // A shared server environment can supply exactly one identity per demo role.
    const entries = Object.entries(JSON.parse(process.env.API_AUTH_TOKENS || "{}") as Record<string, {role?: string;subject?:string} | null>);
    const candidates = entries.filter(([token, principal]) => token.trim() && principal?.role === role && (!trade || principal.subject===techSubjects[trade]));
    return candidates.length === 1 ? candidates[0][0] : undefined;
  } catch {
    return undefined;
  }
}

function signature(value: string, key: string) {
  return createHmac("sha256", key).update(value).digest("base64url");
}

export async function currentDemo() {
  const key = secret();
  const cookie = (await cookies()).get(COOKIE)?.value;
  if (!key || !cookie) return null;
  const [identity, expires, signed, ...extra] = cookie.split(".");
  const [role,trade,...rest]=identity.split(":");
  if (rest.length || extra.length || !roles.includes(role as Role) || !/^\d+$/.test(expires) ||
      Number(expires) <= Math.floor(Date.now() / 1000) || !signed) return null;
  const actual = Buffer.from(signed);
  const expected = Buffer.from(signature(identity + "." + expires, key));
  return actual.length === expected.length && timingSafeEqual(actual, expected) && tokenFor(role as Role,trade)
    ? {role:role as Role,trade} : null;
}

export async function currentRole() {return (await currentDemo())?.role ?? null;}

export async function setRole(role: Role, request: Request, trade?:string) {
  const key = secret();
  if (await accountToken()) return false;
  if(role==="technician" && !trade) trade=demoTrades()[0];
  if (!key || !tokenFor(role,trade)) {
    console.warn("Demo session unavailable:", process.env.WEB_DEMO_ENABLED !== "true" ? "WEB_DEMO_ENABLED is disabled" :
      !key ? "WEB_DEMO_SESSION_SECRET must contain at least 32 characters" : "Missing or ambiguous demo token for " + role);
    return false;
  }
  const value = (trade ? role+":"+trade : role) + "." + (Math.floor(Date.now() / 1000) + SESSION_SECONDS);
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

export async function currentAccount(): Promise<{role: Role; name: string; email?:string; trade?:string; facility: {name: string; slug:string}} | null> {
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
      ? {role: profile.role, name: profile.name, email: profile.email, trade: profile.role === "technician" ? profile.trade : undefined, facility: {name: profile.facility.name, slug: profile.facility.slug}} : null;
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
