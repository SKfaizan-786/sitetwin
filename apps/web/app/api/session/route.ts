import { roles, type Role } from "@/lib/contracts";
import { sameOrigin, setRole } from "@/lib/session";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({detail: "Origin rejected"}, {status: 403});
  const body = await request.json().catch(() => null);
  if (!roles.includes(body?.role as Role) || !(await setRole(body.role as Role, request))) {
    return Response.json({detail: "Demo role unavailable"}, {status: 403});
  }
  return Response.json({role: body.role}, {headers: {"Cache-Control": "no-store"}});
}
