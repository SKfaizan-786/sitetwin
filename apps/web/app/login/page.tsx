import { preferredDemoRole } from "@/lib/session";
import { AccountForm } from "@/components/account-form";
export default async function Login({searchParams}:{searchParams:Promise<{job?:string}>}) {
  const {job} = await searchParams;
  const destination = job && /^[0-9a-f-]{36}$/i.test(job) ? "/jobs/"+job : "/workspace";
  return <AccountForm demoRole={preferredDemoRole()} destination={destination}/>;
}
