import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {Landing} from "@/components/landing";
import {AccountForm} from "@/components/account-form";
import {FacilitySetup} from "@/components/facility-setup";
import {CustomPlan} from "@/components/floor-plan";
import {whatsAppLink} from "@/components/orders";
import {zoneSeeds} from "@/lib/zones";
import type {Incident} from "@/lib/contracts";

const router=vi.hoisted(()=>({push:vi.fn(),replace:vi.fn(),refresh:vi.fn()}));
vi.mock("next/navigation",()=>({useRouter:()=>router}));
const fetcher=vi.fn<typeof fetch>();
beforeEach(()=>{fetcher.mockReset().mockImplementation(async()=>Response.json({}));vi.stubGlobal("fetch",fetcher);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function enter(label:string,value:string) {fireEvent.change(screen.getByLabelText(label),{target:{value}});}

it("links both account routes and starts a manager demo in one click",async()=>{
  render(<Landing demoRole="manager"/>);
  expect(screen.getByRole("link",{name:/Sign In/}).getAttribute("href")).toBe("/login");
  expect(screen.getByRole("link",{name:/Create Your Facility Account/}).getAttribute("href")).toBe("/register");
  fireEvent.click(screen.getByRole("button",{name:/Try Live Demo Complex/}));
  await waitFor(()=>expect(router.push).toHaveBeenCalledWith("/workspace"));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({role:"manager"});
});

it("opens setup after registering the facility",async()=>{
  render(<AccountForm register/>);
  enter("Your name","Synthetic Manager");enter("Facility name","West Complex");
  enter("Address label","West Campus");enter("Email","manager@example.com");
  fireEvent.change(screen.getByLabelText(/Password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Create Your Facility Account"}));
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/setup"));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).facility_slug).toMatch(/^west-complex-[0-9a-f]{8}$/);
});

it("posts a starter zone and technician to the facility APIs",async()=>{
  render(<FacilitySetup onTwin={()=>{}}/>);
  fireEvent.click(screen.getByRole("button",{name:"Electrical shaft"}));
  fireEvent.click(screen.getByRole("button",{name:"Add zone"}));
  await screen.findByRole("status");
  expect(fetcher.mock.calls[0][0]).toBe("/api/backend/facility/zones");
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({building_code:"Tower-A",floor_code:"2",zone_code:"Electrical-Shaft",label:"Electrical Shaft"});
  fireEvent.click(screen.getByRole("button",{name:"Continue to technicians"}));
  enter("Name","Synthetic Technician");enter("Email","tech@example.com");enter("Trade","hvac_ac");
  fireEvent.change(screen.getByLabelText(/Initial password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Create technician account"}));
  await screen.findByRole("status");
  expect(fetcher.mock.calls[1][0]).toBe("/api/backend/facility/technicians");
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({trade:"hvac_ac",name:"Synthetic Technician",email:"tech@example.com",password:"synthetic password"});
});

it("groups custom rooms by block and floor with live SLA and keyboard selection",()=>{
  const select=vi.fn();
  const incident:Incident={id:"job",status:"open",priority:"P1",sla_state:"escalated",ack_due_at:null,acknowledged_at:null,escalated_at:"2026-12-01T10:00:00Z"};
  const zones=[{...zoneSeeds[0],building_code:"A",floor_code:"Ground",view_state:"escalated" as const,active_incidents:[incident]},
    {...zoneSeeds[1],building_code:"B",floor_code:"2"},{...zoneSeeds[2],building_code:"B",floor_code:"Terrace"}];
  const {container}=render(<CustomPlan zones={zones} selected={null} offset={0} onSelect={select}/>);
  expect(container.querySelectorAll("svg.custom-plan")).toHaveLength(1);
  expect(screen.getAllByRole("button").slice(0,4).map(b=>b.textContent)).toEqual(["All Floors","Ground","2","Terrace"]);
  const outlines=container.querySelectorAll(".room-outline");
  expect(outlines[0].getAttribute("y")).toBe(outlines[1].getAttribute("y"));
  expect(outlines[0].getAttribute("x")).not.toBe(outlines[1].getAttribute("x"));
  expect(outlines[2].getAttribute("y")).not.toBe(outlines[0].getAttribute("y"));
  expect(container.querySelector(".room-sla text")?.textContent).toBe("Escalated");
  fireEvent.keyDown(screen.getByRole("button",{name:/Basement Pump Room/}),{key:"Enter"});
  expect(select).toHaveBeenCalledWith(zones[0].id);
  fireEvent.click(screen.getByRole("button",{name:"2"}));
  expect(screen.queryByLabelText("B / Terrace")).toBeNull();
  expect(screen.getByLabelText("B / 2")).toBeTruthy();
});

it("encodes the zone, grounded SOP and authenticated job link for WhatsApp",()=>{
  const link=new URL(whatsAppLink({id:"abc",display_code:"WO-ABC",priority:"P1"},
    {building_code:"A&B",floor_code:"2",zone_code:"shaft"},["SOP-EL-01"],"https://app.example.com"));
  expect(link.origin).toBe("https://wa.me");
  expect(link.searchParams.get("text")).toBe("WO-ABC\nZone: A&B / 2 / shaft\nPriority: P1\nSOP: SOP-EL-01\nhttps://app.example.com/jobs/abc");
});

it.each(["resident","technician"])("joins an existing facility as a %s",async role=>{
  render(<AccountForm register/>);
  fireEvent.click(screen.getByRole("button",{name:"Join a Facility"}));
  enter("Your name","Sample Member");enter("Facility Join Code","east");enter("Role",role);
  if(role==="technician") enter("Trade","plumbing");
  enter("Email","member@example.com");
  fireEvent.change(screen.getByLabelText(/Password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Join facility"}));
  await waitFor(()=>expect(fetcher).toHaveBeenCalled());
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({action:"join",facility_slug:"east",role,...(role==="technician"?{trade:"plumbing"}:{})});
});
