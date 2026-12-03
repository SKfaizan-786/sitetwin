import { choose } from "./select-helper";
import { Workspace } from "@/components/workspace";
import { zoneDomain } from "@/components/floor-plan";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {Landing} from "@/components/landing";
import Register from "@/app/register/page";
import Login from "@/app/login/page";
import {AccountForm} from "@/components/account-form";
import {FacilitySetup} from "@/components/facility-setup";
import {CustomPlan} from "@/components/floor-plan";
import {whatsAppLink} from "@/components/orders";
import {zoneSeeds} from "@/lib/zones";
import type {Incident} from "@/lib/contracts";

const router=vi.hoisted(()=>({push:vi.fn(),replace:vi.fn(),refresh:vi.fn()}));
vi.mock("next/navigation",()=>({useRouter:()=>router}));
vi.mock("@/lib/session",()=>({preferredDemoRole:()=>"manager"}));
const fetcher=vi.fn<typeof fetch>();
beforeEach(()=>{vi.clearAllMocks();fetcher.mockReset().mockImplementation(async url=>Response.json(String(url).endsWith("/locations")?[]:{}));vi.stubGlobal("fetch",fetcher);});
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
  expect(document.querySelectorAll("input[required]")).toHaveLength(4);
  expect(screen.getByText(/Add an address label/).closest("details")?.open).toBe(false);
  const preview = screen.getByText(/^west-complex-[0-9a-f]{8}$/).textContent;
  enter("Work email","manager@example.com");
  fireEvent.change(screen.getByLabelText(/Password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Create Your Facility Account"}));
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/setup"));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({facility_slug:preview,address_label:"West Complex"});
});

it("posts a starter zone and technician to the facility APIs",async()=>{
  render(<FacilitySetup onTwin={()=>{}}/>);
  fireEvent.click(screen.getByRole("button",{name:"Electrical shaft"}));
  fireEvent.click(screen.getByRole("button",{name:"Add zone"}));
  await screen.findByRole("status");
  expect(fetcher.mock.calls[1][0]).toBe("/api/backend/facility/zones");
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({building_code:"Tower-A",floor_code:"2",zone_code:"Electrical-Shaft",label:"Electrical Shaft"});
  fetcher.mockResolvedValueOnce(Response.json({technicians:[],residents_and_guards:[]}));
  fireEvent.click(screen.getByRole("button",{name:"Continue to technicians"}));
  await screen.findByText("Technicians Roster (0)");
  fetcher.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({technicians:[],residents_and_guards:[]}));
  fireEvent.click(screen.getByRole("button",{name:"+ Add technician manually"}));
  enter("Name","Synthetic Technician");enter("Email","tech@example.com");choose("Trade","HVAC / AC");
  fireEvent.change(screen.getByLabelText(/Initial password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Create technician account"}));
  await screen.findByRole("status");
  expect(fetcher.mock.calls[4][0]).toBe("/api/backend/facility/technicians");
  expect(JSON.parse(String(fetcher.mock.calls[4][1]?.body))).toEqual({trade:"hvac_ac",name:"Synthetic Technician",email:"tech@example.com",password:"synthetic password"});
});

it("groups custom rooms by block and floor with live SLA and keyboard selection",()=>{
  const select=vi.fn();
  const incident:Incident={id:"job",status:"open",priority:"P1",sla_state:"escalated",ack_due_at:null,acknowledged_at:null,escalated_at:"2026-12-01T10:00:00Z"};
  const zones=[{...zoneSeeds[0],building_code:"A",floor_code:"Ground",view_state:"escalated" as const,active_incidents:[incident]},
    {...zoneSeeds[1],building_code:"B",floor_code:"2"},{...zoneSeeds[2],building_code:"B",floor_code:"Terrace"}];
  const {container}=render(<CustomPlan zones={zones} selected={null} offset={0} onSelect={select}/>);
  expect(container.querySelectorAll("svg.custom-plan")).toHaveLength(1);
  expect(container.querySelector(".room-sla text")?.textContent).toBe("Escalated");
  fireEvent.keyDown(screen.getByRole("button",{name:/Basement Pump Room/}),{key:"Enter"});
  expect(select).toHaveBeenCalledWith(zones[0].id);
  expect(screen.queryByRole("button",{name:"Terrace"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"B"}));
  const terrace=screen.getByLabelText("B / Terrace");
  const outline=terrace.querySelector(".room-outline");
  const width=outline?.getAttribute("width");
  fireEvent.click(screen.getByRole("button",{name:"2"}));
  expect(terrace.querySelector(".room-filtered")).toBeTruthy();
  expect(terrace.querySelector(".room-outline")).toBe(outline);
  expect(outline?.getAttribute("width")).toBe(width);

  expect(screen.getByLabelText("B / 2")).toBeTruthy();
});

it("encodes the zone, grounded SOP and authenticated job link for WhatsApp",()=>{
  const link=new URL(whatsAppLink({id:"abc",display_code:"WO-ABC",priority:"P1"},
    {building_code:"A&B",floor_code:"2",zone_code:"shaft",label:"Electrical shaft"},"Exposed live parts",["SOP-EL-01"],"https://app.example.com"));
  expect(link.origin).toBe("https://wa.me");
  expect(link.searchParams.get("text")).toBe("SiteTwin Maintenance Alert (WO-ABC)\nLocation: Electrical shaft (Level 2 · A&B)\nIssue & Priority: Exposed live parts · Critical (P1)\nSOP Guide: SOP-EL-01\nOpen job: https://app.example.com/jobs/abc");
});

it.each(["resident","technician"])("joins an existing facility as a %s",async role=>{
  render(<AccountForm register/>);
  fireEvent.click(screen.getByRole("button",{name:"Join a Facility"}));
  enter("Your name","Sample Member");enter("Facility Join Code","east");choose("Role",role==="resident"?"Resident":"Technician");
  if(role==="technician") choose("Trade","Plumbing");
  enter("Email","member@example.com");
  fireEvent.change(screen.getByLabelText(/Password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Join facility"}));
  await waitFor(()=>expect(fetcher).toHaveBeenCalled());
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({action:"join",facility_slug:"east",role,...(role==="technician"?{trade:"plumbing"}:{})});
});

it("shows the join code and live team lists before the manual form",async()=>{
  fetcher.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json({
    technicians:[{id:"t",display_name:"Sample Tech",email:"tech@example.com",trade:"plumbing",active:true}],
    residents_and_guards:[{id:"r",name:"Sample Resident",email:"resident@example.com",role:"resident"}],
  }));
  render(<FacilitySetup slug="west-towers" onTwin={()=>{}}/>);
  fireEvent.click(screen.getByRole("button",{name:/Team & Roster/}));
  expect(await screen.findByText("Technicians Roster (1)")).toBeTruthy();
  expect(screen.getByText("Residents & Guards (1)")).toBeTruthy();
  expect(screen.getByText("tech@example.com")).toBeTruthy();
  expect(screen.getByText("resident@example.com")).toBeTruthy();
  expect(screen.getByText("west-towers")).toBeTruthy();
  expect(screen.queryByText("Create technician account")).toBeNull();
});


it("simulates and clears the electrical incident locally",()=>{
  const {container} = render(<Landing demoRole="manager"/>);
  const toggle = screen.getByRole("button",{name:"Simulate Incident"});
  const toast = "WO-1042 · P1 Arcing · SOP-ELEC-01 · Dispatched";
  for (const active of [true,false]) {
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe(String(active));
    expect(Boolean(screen.queryByText(toast))).toBe(active);
    expect(Boolean(container.querySelector(".shaft-ping"))).toBe(active);
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("switches persona workflows by click and keyboard",()=>{
  render(<Landing/>);
  expect(screen.getByRole("tabpanel").textContent).toContain("Report a fault");
  const manager = screen.getByRole("tab",{name:"Facility Managers"});
  fireEvent.click(manager);
  expect(screen.getByRole("tabpanel",{name:"Facility Managers"}).textContent).toContain("Report incidents, review evidence, configure blocks and teams, and track SLAs across floors.");
  fireEvent.keyDown(manager,{key:"ArrowRight"});
  expect(screen.getByRole("tabpanel",{name:"Technicians"}).textContent).toContain("acknowledge the job");
});

it("submits an edited join code and optional address",async()=>{
  render(<AccountForm register/>);
  enter("Your name","Sample Manager");enter("Facility name","Café North");
  expect(screen.getByText(/^cafe-north-[0-9a-f]{8}$/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Edit"}));
  enter("Facility join code","north-campus");
  fireEvent.click(screen.getByText("Add an address label (optional)"));
  enter("Address label","North gate");enter("Work email","north@example.com");enter("Password","synthetic password");
  fireEvent.click(screen.getByRole("button",{name:"Create Your Facility Account"}));
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/setup"));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({facility_slug:"north-campus",address_label:"North gate"});
});

it.each(["login","register"])("toggles password visibility and opens the demo from /%s",async route=>{
  render(route === "register" ? Register() : await Login({searchParams:Promise.resolve({})}));
  const password = screen.getByLabelText("Password") as HTMLInputElement;
  enter("Password","synthetic password");
  fireEvent.click(screen.getByRole("button",{name:"Show password"}));
  expect(password.type).toBe("text");
  fireEvent.click(screen.getByRole("button",{name:"Hide password"}));
  expect(password.type).toBe("password");
  expect(password.value).toBe("synthetic password");
  fireEvent.click(screen.getByRole("button",{name:/Explore Demo Building Without Account/}));
  await waitFor(()=>expect(router.push).toHaveBeenCalledWith("/workspace"));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({role:"manager"});
});

it("groups configured zones and updates the facility breadcrumb on navigation",async()=>{
  fetcher.mockResolvedValueOnce(Response.json([{...zoneSeeds[0],building_code:"North Block",floor_code:"Floor-2",label:"Pump gallery"}]));
  render(<Workspace initialRole="manager" initialSetup available={[]} signedIn facilityName="North Campus"/>);
  const list=(await screen.findByText("Configured Zones (1)")).closest("section")!;
  expect(list.textContent).toContain("North BlockFloor-2Pump gallery");
  expect(document.querySelector(".breadcrumb")?.textContent).toBe("North Campus / Facility Setup");
  fireEvent.click(screen.getByRole("button",{name:"Report Incident"}));
  expect(document.querySelector(".breadcrumb")?.textContent).toBe("North Campus / Report Incident");
});

it("maps zone labels to domain icons",()=>{
  expect([zoneDomain("Panel"),zoneDomain("Pump Room"),zoneDomain("AHU"),zoneDomain("Stairwell")]).toEqual(["electrical","water","hvac","common"]);
});
