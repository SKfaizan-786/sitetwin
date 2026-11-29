import { Workspace } from "@/components/workspace";
import { availableRoles, currentRole } from "@/lib/session";

export default async function Page() {
  return <Workspace initialRole={await currentRole()} available={availableRoles()}/>;
}
