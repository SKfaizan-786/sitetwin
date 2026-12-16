import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";
import { demoTrades, availableRoles, currentAccount, currentDemo } from "@/lib/session";

export default async function WorkspacePage({searchParams}: {searchParams: Promise<{view?: string}>}) {
  const account = await currentAccount();
  const demo=account ? null : await currentDemo();
  const role=account?.role ?? demo?.role;
  if (!role) redirect("/login");
  const {view} = await searchParams;
  return <Workspace initialRole={role} trades={account?[]:demoTrades()} initialTrade={demo?.trade} accountTrade={account?.trade} available={account ? [] : availableRoles()}
    facilitySlug={account?.facility.slug} facilityName={account?.facility.name} userEmail={account?.email} userName={account?.name} signedIn={Boolean(account)}
    initialView={view === "intake" && role === "manager" ? "intake"
      : view === "reports" && (role === "resident" || role === "guard") ? "reports"
      : view === "trace" && demo?.role === "manager" ? "trace" : undefined}
    initialSetup={Boolean(account && role === "manager" && view === "setup")}/>;
}
