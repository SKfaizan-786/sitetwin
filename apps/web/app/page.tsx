import { Workspace } from "@/components/workspace";
import { availableRoles, currentAccount, currentRole } from "@/lib/session";

export default async function Page() {
  const account = await currentAccount();
  return <Workspace initialRole={account?.role ?? await currentRole()}
    available={account ? [] : availableRoles()} facilityName={account?.facility.name}
    signedIn={Boolean(account)}/>;
}
