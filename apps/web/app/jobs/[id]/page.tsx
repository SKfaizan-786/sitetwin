import Link from "next/link";
import {notFound, redirect} from "next/navigation";
import {OrderDetail} from "@/components/orders";
import {accountToken, backendUrl, currentAccount, currentRole, tokenFor} from "@/lib/session";
import type {WorkOrderDetail} from "@/lib/contracts";

export default async function JobPage({params}:{params:Promise<{id:string}>}) {
  const {id}=await params;
  if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  const account=await currentAccount();
  const role=account?.role ?? await currentRole();
  if(!role) redirect("/login?job="+id);
  if(role!=="manager" && role!=="technician") notFound();
  const token=account?await accountToken():tokenFor(role);
  const response=await fetch(backendUrl("work-orders/"+id+"/detail"),{headers:{Authorization:"Bearer "+token},cache:"no-store",redirect:"error"});
  if(response.status===401) redirect("/login?job="+id);
  if(response.status===403 || response.status===404) notFound();
  if(!response.ok) throw new Error("Work order unavailable");
  const order:WorkOrderDetail=await response.json();
  return <main className="job-page"><Link href="/workspace">Return to workspace</Link><h1>Work order <span className="mono">{order.display_code}</span></h1>
    <OrderDetail order={order} role={role}/></main>;
}
