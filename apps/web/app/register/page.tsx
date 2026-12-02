import { AccountForm } from "@/components/account-form";
import { preferredDemoRole } from "@/lib/session";

export const dynamic = "force-dynamic";

export default function Register() {
  return <AccountForm register demoRole={preferredDemoRole()}/>;
}
