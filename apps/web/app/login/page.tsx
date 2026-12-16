import { preferredDemoRole } from "@/lib/session";
import { AccountForm } from "@/components/account-form";
export default async function Login({searchParams}:{searchParams:Promise<{job?:string;transferred?:string}>}) {
  const {job,transferred} = await searchParams;
  const destination = job && /^[0-9a-f-]{36}$/i.test(job) ? "/jobs/"+job : "/workspace";
  return <AccountForm transferred={transferred==="1"} demoRole={preferredDemoRole()} destination={destination}/>;
}
