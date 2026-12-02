import { redirect } from "next/navigation";
import { Landing } from "@/components/landing";
import { availableRoles, currentAccount, currentRole } from "@/lib/session";

export default async function Page() {
  const account = await currentAccount();
  if (account || await currentRole()) redirect("/workspace");
  const roles = availableRoles();
  return <Landing demoRole={roles.includes("manager") ? "manager" : roles[0]}/>;
}
