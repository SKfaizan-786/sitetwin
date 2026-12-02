import Link from "next/link";
import {notFound, redirect} from "next/navigation";
import {OrderDetail} from "@/components/orders";
import {accountToken, backendUrl, currentAccount, currentDemo, tokenFor} from "@/lib/session";
import type {WorkOrderDetail, Zone, ZoneTag} from "@/lib/contracts";

export default async function JobPage({params}:{params:Promise<{id:string}>}) {
  const {id}=await params;
  if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();
  const account=await currentAccount();
  const demo=account?null:await currentDemo();
  const role=account?.role ?? demo?.role;
  if(!role) redirect("/login?job="+id);
  if(role!=="manager" && role!=="technician") notFound();
  const token=account?await accountToken():tokenFor(role,demo?.trade);
  const options: RequestInit = {headers:{Authorization:"Bearer "+token},cache:"no-store",redirect:"error"};
  const response=await fetch(backendUrl("work-orders/"+id+"/detail"), options);
  if(response.status===401) redirect("/login?job="+id);
  if(response.status===403 || response.status===404) notFound();
  if(!response.ok) throw new Error("Work order unavailable");
  const order:WorkOrderDetail=await response.json();
  let zone: ZoneTag | undefined;
  if (role === "manager") {
    const zones = await fetch(backendUrl("twin/zones"), options);
    if (zones.ok) {
      const entries: {zones: Zone[]} = await zones.json();
      const match = entries.zones.find(entry => entry.id === order.zone_id);
      if (match) zone = {building_code:match.building_code, floor_code:match.floor_code, zone_code:match.zone_code};
    }
  }
  return <main className="job-page"><Link href="/workspace">Return to workspace</Link><h1>Work order <span className="mono">{order.display_code}</span></h1>
    {role === "manager" && order.zone_confirmation_required && !zone && <p role="status">The zone could not be loaded. Refresh to retry confirmation.</p>}
    <OrderDetail order={order} role={role} tag={zone}/></main>;
}
