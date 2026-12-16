import {redirect} from "next/navigation";
import {Workspace} from "@/components/workspace";
import {currentAccount} from "@/lib/session";

export const metadata = {title: "Account settings | SiteTwin"};

export default async function SettingsPage() {
  const account = await currentAccount();
  if (!account) redirect("/login");
  return <Workspace signedIn settings initialRole={account.role} available={[]}
    accountTrade={account.trade} facilityName={account.facility.name}
    userName={account.name} userEmail={account.email}/>;
}
