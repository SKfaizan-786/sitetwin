import { redirect } from "next/navigation";
import { Workspace } from "@/components/workspace";
import { currentAccount } from "@/lib/session";

export default async function SetupPage({searchParams}: {searchParams: Promise<{verified?: string | string[]}>}) {
  const account = await currentAccount();
  if (!account) redirect("/login");
  if (account.role !== "manager") redirect("/workspace");
  const {verified} = await searchParams;
  return <Workspace initialRole="manager" available={[]} facilitySlug={account.facility.slug} facilityName={account.facility.name}
    userEmail={account.email} userName={account.name} signedIn initialSetup emailVerified={verified === "1"}/>;
}
