import { redirect } from "next/navigation";
import { Landing } from "@/components/landing";
import { preferredDemoRole, currentAccount, currentRole } from "@/lib/session";

export default async function Page() {
  const account = await currentAccount();
  if (account || await currentRole()) redirect("/workspace");

  return <Landing demoRole={preferredDemoRole()}/>;
}
