import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";
import { currentAccount } from "@/lib/session";

export default async function SetupPage() {
  const account = await currentAccount();
  if (!account) redirect("/login");
  if (account.role !== "manager") redirect("/workspace");
  return <Workspace initialRole="manager" available={[]} facilitySlug={account?.facility.slug} facilityName={account.facility.name}
    userName={account.name} signedIn initialSetup/>;
}
