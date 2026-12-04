import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";
import { demoTrades, availableRoles, currentAccount, currentDemo } from "@/lib/session";

export default async function WorkspacePage({searchParams}: {searchParams: Promise<{view?: string}>}) {
  const account = await currentAccount();
  const demo=account ? null : await currentDemo();
  const role=account?.role ?? demo?.role;
  if (!role) redirect("/login");
  return <Workspace initialRole={role} trades={account?[]:demoTrades()} initialTrade={demo?.trade} accountTrade={account?.trade} available={account ? [] : availableRoles()}
    facilitySlug={account?.facility.slug} facilityName={account?.facility.name} userName={account?.name} signedIn={Boolean(account)}
    initialSetup={Boolean(account && role === "manager" && (await searchParams).view === "setup")}/>;
}
