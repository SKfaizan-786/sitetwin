import { choose } from "./select-helper";
import { Workspace } from "@/components/workspace";
import { zoneDomain } from "@/components/floor-plan";
import JudgesPage from "@/app/judges/page";
import WorkspacePage from "@/app/workspace/page";
import {act,cleanup,fireEvent,render,screen,waitFor,within} from "@testing-library/react";
import {QRCodeSVG} from "qrcode.react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {Landing} from "@/components/landing";
import Register from "@/app/register/page";
import Login from "@/app/login/page";
import ForgotPassword from "@/app/forgot-password/page";
import ResetPassword from "@/app/reset-password/page";
import {AccountForm} from "@/components/account-form";
import {FacilitySetup} from "@/components/facility-setup";
import {CustomPlan} from "@/components/floor-plan";
import {whatsAppLink} from "@/components/orders";
import {zoneSeeds} from "@/lib/zones";
import {liveUrl} from "@/lib/product-links";
import type {Incident} from "@/lib/contracts";

const router=vi.hoisted(()=>({push:vi.fn(),replace:vi.fn(),refresh:vi.fn()}));
vi.mock("next/navigation",()=>({useRouter:()=>router}));
const demoSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session",()=>({
  preferredDemoRole:()=>"manager", currentDemo:demoSession, currentAccount:async()=>null,
  demoTrades:()=>[], availableRoles:()=>["manager","guard","resident"],
}));
const fetcher=vi.fn<typeof fetch>();
beforeEach(()=>{vi.clearAllMocks();fetcher.mockReset().mockImplementation(async url=>Response.json(String(url).endsWith("/locations")?[]:{}));vi.stubGlobal("fetch",fetcher);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function enter(label:string,value:string) {fireEvent.change(screen.getByLabelText(label),{target:{value}});}

const expectedApk = "https://github.com/SKfaizan-786/sitetwin/releases/download/v1.0.1/SiteTwin.apk";

it("updates the mobile tabs after switching demo roles in Menu", async () => {
  render(<Workspace initialRole="resident" available={["resident", "technician"]}/>);
  expect(screen.getByText(/Demo activity and jobs are shared across visitors/)).toBeTruthy();
  expect(screen.getByText(/My Reports shows what you submitted/)).toBeTruthy();
  const nav = within(screen.getByRole("navigation", {name: "Workspace navigation"}));
  expect(nav.getAllByRole("button").map(button => button.getAttribute("aria-label"))).toEqual(["Report Incident", "My Reports"]);
  fireEvent.click(screen.getByRole("button", {name: "Menu"}));
  const menu = within(screen.getByRole("dialog", {name: "Menu"}));
  expect(menu.getByRole("button", {name: "Mobile app"})).toBeTruthy();
  expect(menu.getByRole("button", {name: "Sign out"})).toBeTruthy();
  expect(menu.queryByRole("button", {name: "Account settings"})).toBeNull();
  expect(screen.queryByRole("button", {name: "Edit name"})).toBeNull();
  fireEvent.keyDown(menu.getByRole("combobox", {name: "Demo role"}), {key: "Enter"});
  fireEvent.click(screen.getByRole("option", {name: "Technician"}));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Demo activity and jobs are shared across visitors.")).toBeTruthy();
  expect(screen.queryByText(/My Reports shows what you submitted/)).toBeNull();
  expect(nav.getAllByRole("button").map(button => button.getAttribute("aria-label"))).toEqual(["My Assigned Jobs"]);
  expect(nav.getByRole("button", {name: "My Assigned Jobs"}).getAttribute("aria-current")).toBe("page");
});

it.each([
  { trigger: "Open on mobile", page: <Landing/> },
  { trigger: "Mobile app", page: <Workspace initialRole="resident" available={[]} signedIn/> },
])("opens the current origin in a QR modal from $trigger and restores focus on close", async ({trigger, page}) => {
  const reference = render(<QRCodeSVG value={liveUrl} level="M" marginSize={4}/>);
  const expectedPath = reference.container.querySelector("path:last-child")?.getAttribute("d");
  reference.unmount();

  render(page);
  const open = screen.getByRole("button", {name: trigger});
  open.focus();
  fireEvent.click(open);
  const dialog = within(screen.getByRole("dialog", {name: "Open on Mobile (PWA)"}));
  const qr = dialog.getByRole("img", {name: "QR code for this SiteTwin site"});
  expect(qr.tagName.toLowerCase()).toBe("svg");
  expect(expectedPath).toBeTruthy();
  expect(qr.querySelector("path:last-child")?.getAttribute("d")).toBe(expectedPath);
  expect(dialog.getByRole("link", {name: liveUrl}).getAttribute("href")).toBe(liveUrl);
  expect(dialog.getByRole("link", {name: "Download Android APK (v1.0.1)"}).getAttribute("href")).toBe(expectedApk);
  expect(dialog.getByText("Android Chrome")).toBeTruthy();
  expect(dialog.getByText("iOS Safari")).toBeTruthy();

  fireEvent.click(dialog.getByRole("button", {name: "Close"}));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(open));

  fireEvent.click(open);
  fireEvent.keyDown(screen.getByRole("dialog"), {key: "Escape"});
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

async function checkDemoVideo(name: string) {
  const video = screen.getByRole("link", {name});
  expect(video.getAttribute("href")).toBe("https://youtu.be/lBnccTgyKSw");
  expect(video.hasAttribute("target")).toBe(false);
  expect(document.querySelector("iframe")).toBeNull();
  video.focus();
  fireEvent.click(video);
  const dialog = within(screen.getByRole("dialog", {name: "SiteTwin demo"}));
  const player = dialog.getByTitle("SiteTwin 5-minute demo");
  expect(player.getAttribute("allow")).toBe("autoplay; fullscreen; picture-in-picture");
  expect(player.hasAttribute("allowfullscreen")).toBe(true);
  expect(player.getAttribute("src")).toContain("playsinline=1");
  expect(player.getAttribute("src")).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/lBnccTgyKSw\?/);
  const close = dialog.getByRole("button", {name: "Close demo"});
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, {key: "Escape"});
  await waitFor(() => expect(document.activeElement).toBe(video));
  expect(player.isConnected).toBe(false);
  fireEvent.click(video);
  fireEvent.click(screen.getByRole("button", {name: "Close demo"}));
  await waitFor(() => expect(document.activeElement).toBe(video));
  expect(document.querySelector("iframe")).toBeNull();
}

it("opens the hero video on demand and returns focus before starting the manager demo",async()=>{
  render(<Landing demoRole="manager"/>);
  await checkDemoVideo("Watch 5-min demo");
  expect(screen.getByRole("link", {name: "Download Android APK (v1.0.1)"}).getAttribute("href")).toBe(expectedApk);
  expect(screen.getByRole("link",{name:/Sign In/}).getAttribute("href")).toBe("/login");
  expect(screen.getByRole("link",{name:/Create Your Facility Account/}).getAttribute("href")).toBe("/register");
  const entries = screen.getAllByRole("button",{name:"Try the demo"});
  expect(entries).toHaveLength(3);
  expect(screen.queryByText("No login needed")).toBeNull();
  const judgeLinks = screen.getAllByRole("link",{name:"For judges"});
  expect(judgeLinks).toHaveLength(2);
  judgeLinks.forEach(link => expect(link.getAttribute("href")).toBe("/judges"));
  expect(screen.getByText("Sample activity · Demo building")).toBeTruthy();
  expect(screen.getByText(/housing societies, apartment complexes, and campuses/)).toBeTruthy();
  expect(screen.queryByText(/Judge Quickstart|Demo telemetry|CODEX_EVIDENCE/)).toBeNull();
  fireEvent.click(entries[1]);
  expect(screen.getByRole("button",{name:"Opening demo..."}).hasAttribute("disabled")).toBe(true);
  expect(entries[0].hasAttribute("disabled")).toBe(true);
  await waitFor(()=>expect(router.push).toHaveBeenCalledWith("/workspace"));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({role:"manager"});
});

it("shows the optional sound sample and scrolls to the top from the navbar wordmark",()=>{
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  render(<Landing demoRole="manager"/>);
  expect(screen.getByRole("tabpanel").textContent).toContain(
    "Capture a photo (plus an optional 3-second sound sample), pick the nearest zone, and submit the incident to your facility team.",
  );
  fireEvent.click(screen.getAllByRole("link", {name:"SiteTwin"})[0]);
  expect(scrollTo).toHaveBeenCalledWith({top:0, behavior:"smooth"});
});

it("eases section navigation and focuses the target after scrolling",()=>{
  const scrollTo = vi.fn();
  const frame = vi.fn<(callback: FrameRequestCallback) => number>().mockReturnValue(1);
  vi.stubGlobal("scrollTo", scrollTo);
  vi.stubGlobal("requestAnimationFrame", frame);
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  render(<Landing/>);
  const target = document.getElementById("domains")!;
  const height = vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(3000);
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({y:1000}));
  try {
    fireEvent.click(within(screen.getByRole("navigation", {name:"Page sections"})).getByRole("link", {name:"Domains"}));
    expect(window.location.hash).toBe("#domains");
    frame.mock.calls[0][0](325);
    expect(scrollTo.mock.calls[0][0].top).toBeCloseTo(500);
    frame.mock.calls[1][0](650);
    expect(scrollTo).toHaveBeenLastCalledWith({top:1000, behavior:"instant"});
    expect(document.activeElement).toBe(target);
  } finally {
    clock.mockRestore();
    height.mockRestore();
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }
});

it("opens setup after registering the facility",async()=>{
  render(<AccountForm register/>);
  enter("Your name","Synthetic Manager");enter("Facility name","West Complex");
  expect(document.querySelectorAll("input[required]")).toHaveLength(4);
  expect(screen.getByText(/Add an address label/).closest("details")?.open).toBe(false);
  expect(screen.getByPlaceholderText("e.g., Block A, Salt Lake, Kolkata")).toBeTruthy();
  expect(screen.getByPlaceholderText("Your full name")).toBeTruthy();
  expect(screen.getByPlaceholderText("e.g. Sunrise Residency")).toBeTruthy();
  expect(screen.getByPlaceholderText("At least 12 characters")).toBeTruthy();
  const preview = screen.getByText(/^west-complex-[0-9a-f]{8}$/).textContent;
  enter("Work email","manager@example.com");
  fireEvent.change(screen.getByLabelText(/Password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Create Your Facility Account"}));
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/setup"));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({facility_slug:preview,address_label:"West Complex"});
});

it("links password recovery from the login form and submits a generic reset request",async()=>{
  const login = render(await Login({searchParams:Promise.resolve({})}));
  const link = screen.getByRole("link", {name:"Forgot password?"});
  expect(screen.getByPlaceholderText("you@facility.com")).toBeTruthy();
  expect(screen.getByPlaceholderText("Your password")).toBeTruthy();
  expect(link.getAttribute("href")).toBe("/forgot-password");
  expect(link.parentElement?.contains(screen.getByText("Password", {selector:"label"}))).toBe(true);
  login.unmount();

  render(<ForgotPassword/>);
  const email = screen.getByPlaceholderText("you@facility.com");
  expect(email.closest("form")?.noValidate).toBe(true);
  enter("Email", "invalid");
  fireEvent.click(screen.getByRole("button", {name:"Send reset link"}));
  expect(screen.getByRole("alert").textContent).toBe("Enter a valid email address.");
  expect(document.activeElement).toBe(email);
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", {name:"Forgot your password?"}).closest("main")?.classList.contains("auth-shell")).toBe(true);
  enter("Email", "manager@example.com");
  fireEvent.click(screen.getByRole("button", {name:"Send reset link"}));
  expect((await screen.findByRole("status")).textContent).toMatch(/If an account exists/);
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({action:"forgot-password", email:"manager@example.com"});
});

it("checks confirmation and sends the reset token with the new password",async()=>{
  const token = "A".repeat(43);
  render(await ResetPassword({searchParams:Promise.resolve({token})}));
  expect(screen.getByRole("heading", {name:"Reset your password"}).closest("main")?.classList.contains("auth-shell")).toBe(true);
  enter("New password", "synthetic new password");
  enter("Confirm new password", "a mismatched password");
  fireEvent.click(screen.getByRole("button", {name:"Update password"}));
  expect(screen.getByRole("alert").textContent).toContain("Passwords do not match");
  expect(fetcher).not.toHaveBeenCalled();
  enter("Confirm new password", "synthetic new password");
  fireEvent.click(screen.getByRole("button", {name:"Update password"}));
  expect((await screen.findByRole("status")).textContent).toMatch(/Password updated/);
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({action:"reset-password", token, new_password:"synthetic new password"});
  expect(screen.getByRole("link", {name:"Back to sign in"}).getAttribute("href")).toBe("/login");
});

it("offers a new reset link when the token is absent",async()=>{
  render(await ResetPassword({searchParams:Promise.resolve({})}));
  expect(screen.getByRole("alert").textContent).toMatch(/missing or invalid/);
  expect(screen.getByRole("link", {name:"Request a new reset link"}).getAttribute("href")).toBe("/forgot-password");
  expect(fetcher).not.toHaveBeenCalled();
});

it("waits for the signup OTP before opening facility setup",async()=>{
  fetcher.mockResolvedValueOnce(Response.json({signup_id:"synthetic-signup"}, {status:202}));
  render(<AccountForm register/>);
  enter("Your name", "Synthetic Manager");
  enter("Facility name", "West Complex");
  enter("Work email", "manager@example.com");
  enter("Password", "synthetic password");
  fireEvent.click(screen.getByRole("button", {name:"Create Your Facility Account"}));
  await screen.findByRole("heading", {name:"Verify your email"});
  expect(router.replace).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Password")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"Resend code"}));
  await screen.findByRole("status");
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({action:"request-otp", signup_id:"synthetic-signup"});
  enter("Verification code", "012345");
  fireEvent.click(screen.getByRole("button", {name:"Verify email"}));
  expect(screen.getByRole("button", {name:"Verifying..."}).hasAttribute("disabled")).toBe(true);
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/setup?verified=1"));
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({action:"verify-otp", signup_id:"synthetic-signup", code:"012345"});
});

it("shows the verification banner on arrival and guides an empty facility back to setup", async () => {
  window.history.replaceState(null, "", "/setup?verified=1");
  render(<Workspace initialRole="manager" available={[]} signedIn initialSetup emailVerified/>);
  const confirmation = "Email verified! Add your first building zone below to activate your Digital Twin.";
  expect(screen.getByText(confirmation)).toBeTruthy();
  expect(window.location.search).toBe("");

  fireEvent.click(screen.getByRole("button", {name:"Report Incident"}));
  expect(screen.queryByText(confirmation)).toBeNull();
  const callout = "Configure at least one zone in Facility Setup before submitting an incident";
  expect(screen.queryByText(callout)).toBeNull();
  expect(screen.getAllByRole("button", {name:"Submit report"}).every(button => button.hasAttribute("disabled"))).toBe(true);
  expect(await screen.findByText(callout)).toBeTruthy();
  expect(screen.getByRole("link", {name:"Open Facility Setup"}).getAttribute("href")).toBe("/setup");
  expect(screen.getAllByRole("button", {name:"Submit report"}).every(button => button.hasAttribute("disabled"))).toBe(true);
});

it("posts a starter zone and technician to the facility APIs",async()=>{
  fetcher.mockImplementation(async url=>Response.json(String(url).endsWith("/members")
    ? {technicians:[],residents_and_guards:[]} : String(url).endsWith("/locations") ? [] : {}));
  const share=vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator,"share",{configurable:true,value:share});
  render(<FacilitySetup/>);
  fireEvent.click(screen.getByRole("button",{name:"Electrical shaft"}));
  fireEvent.click(screen.getByRole("button",{name:"Add zone"}));
  await screen.findByRole("status");
  expect(fetcher.mock.calls[1][0]).toBe("/api/backend/facility/zones");
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({building_code:"Tower-A",floor_code:"2",zone_code:"Electrical-Shaft",label:"Electrical Shaft"});
  fireEvent.click(screen.getByRole("button",{name:"Continue to technicians"}));
  await screen.findByText("Technicians (0)");
  const add = screen.getByRole("button",{name:"+ Add technician"});
  expect(add.closest("header")?.textContent).toContain("Technician accounts");
  fireEvent.click(add);
  enter("Name","Synthetic Technician");enter("Email","tech@example.com");choose("Trade","HVAC Technician");
  fireEvent.change(screen.getByLabelText(/Initial password/),{target:{value:"synthetic password"}});
  fireEvent.click(screen.getByRole("button",{name:"Create technician account"}));
  await screen.findByRole("status");
  expect(fetcher.mock.calls[4][0]).toBe("/api/backend/facility/technicians");
  expect(JSON.parse(String(fetcher.mock.calls[4][1]?.body))).toEqual({trade:"hvac_ac",name:"Synthetic Technician",email:"tech@example.com",password:"synthetic password"});
  expect(share).not.toHaveBeenCalled();
  expect(screen.queryByLabelText(/Initial password/)).toBeNull();
  expect(screen.getByRole("button",{name:"Copy sign-in details"})).toBeTruthy();
  const writeText=vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
  const tab={opener:null,location:{href:""},close:vi.fn()};
  const open=vi.spyOn(window,"open").mockReturnValue(tab as unknown as Window);
  fireEvent.click(screen.getByRole("button",{name:"Share via WhatsApp"}));
  await screen.findByText(/Details copied. Choose the technician/);
  expect(writeText.mock.calls[0][0]).toContain("Email: tech@example.com\nTemporary password: synthetic password");
  expect(tab.location.href).toContain("whatsapp.com");
  open.mockRestore();
  Reflect.deleteProperty(navigator,"clipboard");
  Reflect.deleteProperty(navigator,"share");
});

it("auto-dismisses facility setup confirmation feedback after 3 seconds",async()=>{
  fetcher.mockImplementation(async url=>Response.json(String(url).endsWith("/members")
    ? {technicians:[],residents_and_guards:[]} : String(url).endsWith("/locations") ? [] : {}));
  render(<FacilitySetup slug="demo-facility"/>);
  fireEvent.click(screen.getByRole("button",{name:"Electrical shaft"}));
  fireEvent.click(screen.getByRole("button",{name:"Add zone"}));
  const status=await screen.findByRole("status");
  expect(status.className).toContain("setup-feedback");
  expect(status.textContent).toBe("Added Tower A / 2 / Electrical Shaft.");
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button",{name:"Continue to technicians"}));
    const writeText=vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
    await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Copy"}));});
    expect(screen.getByRole("status").textContent).toBe("Join code copied.");
    act(()=>{vi.advanceTimersByTime(3000);});
    expect(screen.queryByRole("status")).toBeNull();
  } finally {
    vi.useRealTimers();
    Reflect.deleteProperty(navigator,"clipboard");
  }
});

it.each([1,3,8,9,13])("keeps %i zones within the blueprint without overlapping",count=>{
  const zones=Array.from({length:count},(_,i)=>({...zoneSeeds[0],id:String(i),building_code:"Tower-A",
    floor_code:["Ground","Basement","Roof"][i] ?? "Level-"+i}));
  const {container}=render(<CustomPlan zones={zones} selected={null} offset={0} onSelect={()=>{}}/>);
  const [, ,width,height]=container.querySelector(".custom-plan")!.getAttribute("viewBox")!.split(" ").map(Number);
  const rooms=Array.from(container.querySelectorAll(".room-outline"),room=>
    ["x","y","width","height"].map(key=>Number(room.getAttribute(key))));
  expect(rooms).toHaveLength(count);
  if(count>8){
    fireEvent.click(screen.getByRole("button",{name:"Roof"}));
    expect(container.querySelectorAll(".room-filtered")).toHaveLength(count-1);
    fireEvent.click(screen.getByRole("button",{name:"All Floors"}));
    expect(container.querySelectorAll(".room-filtered")).toHaveLength(0);
  }
  expect(screen.getAllByText("COMMON CORRIDOR").length).toBeGreaterThan(0);
  if(count>1){
    expect(screen.getByText("SERVICE WING")).toBeTruthy();
    expect(screen.getByText("ROOF WING")).toBeTruthy();
  }
  rooms.forEach(([x,y,w,h],i)=>{
    expect(x>=0 && y>=0 && x+w<=width && y+h<=height && h>=110).toBe(true);
    for(const [a,b,c,d] of rooms.slice(i+1)) expect(x+w<=a || a+c<=x || y+h<=b || b+d<=y).toBe(true);
  });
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

it("shows the join code helper and validates required fields inline", () => {
  render(<AccountForm register/>);
  fireEvent.click(screen.getByRole("button", {name: "Join a Facility"}));
  expect(screen.getByText("Ask your building manager for your Facility Join Code, or try the live demo without one.")).toBeTruthy();
  enter("Your name", "Sample Member");
  const join = screen.getByRole("button", {name: "Join facility"});
  expect(join.closest("form")?.noValidate).toBe(true);
  fireEvent.click(join);
  expect(screen.getByText("Facility Join Code is required.")).toBeTruthy();
  expect(screen.getAllByRole("alert")).toHaveLength(3);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([false,true])("links all auth field errors and clears corrected fields (register %s)", register => {
  render(<AccountForm register={register}/>);
  fireEvent.click(screen.getByRole("button",{name:register?"Create Your Facility Account":"Sign In"}));
  const invalid = document.querySelectorAll('input[aria-invalid="true"]');
  expect(invalid).toHaveLength(register ? 4 : 2);
  expect(document.activeElement).toBe(invalid[0]);
  invalid.forEach(input => expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toMatch(/required/));
  enter(register?"Work email":"Email", "invalid");
  expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
  enter(register?"Work email":"Email", "member@example.test");
  expect(screen.queryByText("Enter a valid email address.")).toBeNull();
  expect(screen.getByText("Password is required.")).toBeTruthy();
  expect(fetcher).not.toHaveBeenCalled();
});

it.each(["Resident","Guard"])("switches a demo manager to %s with reporter navigation only", async label => {
  fetcher.mockImplementation(async url => String(url).endsWith("/api/session") ? Response.json({}) : new Response(null,{status:403}));
  render(<Workspace initialRole="manager" available={["manager","resident","guard","technician"]} trades={["Electrical","Plumbing","HVAC","Civil"]}/>);
  choose("Demo role",label);
  await screen.findByRole("heading",{name:"Report an Incident"});
  const nav = within(screen.getByRole("navigation"));
  expect(nav.getAllByRole("button").map(b=>b.getAttribute("aria-label"))).toEqual(["Report Incident","My Reports"]);
  fireEvent.click(nav.getByRole("button",{name:"My Reports"}));
  expect(await screen.findByText("No reports submitted yet.")).toBeTruthy();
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

it("shows the join code and live team lists alongside the technician form",async()=>{
  fetcher.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json({
    technicians:[{id:"t",display_name:"Sample Tech",email:"tech@example.com",trade:"plumbing",active:true}],
    residents_and_guards:[{id:"r",name:"Sample Resident",email:"resident@example.com",role:"resident"}],
  }));
  render(<FacilitySetup slug="west-towers"/>);
  fireEvent.click(screen.getByRole("button",{name:/Team & Roster/}));
  expect(await screen.findByText("Technicians (1)")).toBeTruthy();
  expect(screen.getByText("Residents & Guards (1)")).toBeTruthy();
  expect(screen.getByText("tech@example.com")).toBeTruthy();
  expect(screen.getByText("Sample Tech").closest("li")?.textContent).toContain("Plumber");
  expect(screen.queryByText("resident@example.com")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"Residents & Guards (1)"}));
  expect(screen.getByText("resident@example.com")).toBeTruthy();
  expect(screen.getByText("west-towers")).toBeTruthy();
  expect(screen.queryByRole("button",{name:"Create technician account"})).toBeNull();
});


it("plays the incident sequence, loops and replays on request",()=>{
  vi.useFakeTimers();
  try {
    render(<Landing/>);
    expect(screen.getByText(/Floor 2 · Electrical fault/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText("Technician assigned")).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText("Response deadline started")).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText(/Floor 2 · Electrical fault/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(3000));
    fireEvent.click(screen.getByRole("button", {name:"Replay incident"}));
    expect(screen.getByText(/Floor 2 · Electrical fault/)).toBeTruthy();
  } finally {vi.useRealTimers();}
});

it("offers the judge quickstart, lifecycle, evidence and demo",async()=>{
  render(<JudgesPage/>);
  expect(screen.getByRole("heading",{name:"Judge Quickstart"})).toBeTruthy();
  await checkDemoVideo("Watch 5-min Demo");
  expect(screen.getByRole("link", {name: "Android APK (v1.0.1)"}).getAttribute("href")).toBe(expectedApk);
  expect(screen.getByText("08")).toBeTruthy();
  expect(screen.getByText("Automate")).toBeTruthy();
  expect(screen.getByText("Run CI, auto-deploy to AWS EC2, and schedule 15-min SLA sweeps.")).toBeTruthy();
  for (const file of ["README.md","CODEX_EVIDENCE.md"]) {
    expect(screen.getByRole("link",{name:file}).getAttribute("href")).toMatch(file);
  }
  fireEvent.click(screen.getByRole("button",{name:"Try the demo"}));
  await waitFor(()=>expect(router.push).toHaveBeenCalledWith("/workspace"));
});

it.each([
  ["Open demo", "/workspace"],
  ["Open Report Incident", "/workspace?view=intake"],
  ["View Agent & MCP Trace", "/workspace?view=trace"],
])("launches the manager demo for %s", async (name, path) => {
  render(<JudgesPage/>);
  fireEvent.click(screen.getByRole("button", {name}));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith(path));
  expect(fetcher).toHaveBeenCalledWith("/api/session", expect.objectContaining({body: JSON.stringify({role:"manager"})}));
});

it("returns to /judges on Sign out when the demo was opened from /judges", async () => {
  window.history.replaceState(null, "", "/judges");
  const {unmount} = render(<JudgesPage/>);
  fireEvent.click(screen.getByRole("button", {name: "Open demo"}));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workspace"));
  unmount();

  router.replace.mockReset();
  render(<Workspace initialRole="manager" available={["manager"]} facilityName="Demo Building"/>);
  fireEvent.click(screen.getAllByRole("button", {name: "Sign out"})[0]);
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/judges"));
  window.history.replaceState(null, "", "/");
});

it.each([
  ["manager", "intake", "Report an Incident"],
  ["manager", "setup", "Digital Twin"],
  ["guard", "trace", "Report an Incident"],
  ["resident", "trace", "Report an Incident"],
])("routes a demo %s requesting %s to an allowed workspace", async (role, view, title) => {
  demoSession.mockResolvedValueOnce({role});
  fetcher.mockImplementation(async () => new Response(null, {status:403}));
  render(await WorkspacePage({searchParams: Promise.resolve({view})}));
  expect(screen.getByRole("heading", {name:title})).toBeTruthy();
  expect(screen.queryByRole("button", {name:"Facility Setup"})).toBeNull();
  if (title === "Report an Incident") expect(fetcher).not.toHaveBeenCalled();
});

it("switches persona workflows by click and keyboard",()=>{
  render(<Landing/>);
  expect(screen.getByRole("tabpanel").textContent).toContain("Report a fault");
  const manager = screen.getByRole("tab",{name:"Facility Managers"});
  fireEvent.click(manager);
  expect(screen.getByRole("tabpanel",{name:"Facility Managers"}).textContent).toContain("Report incidents, review evidence, configure blocks and teams, and track response deadlines across floors.");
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
  fetcher.mockResolvedValueOnce(Response.json([{...zoneSeeds[0],building_code:"North Block",floor_code:"Floor-2",label:"Pump gallery"},{...zoneSeeds[1],building_code:"South Block",floor_code:"Terrace",label:"Roof tank"}]));
  render(<Workspace initialRole="manager" initialSetup available={[]} signedIn facilityName="North Campus"/>);
  const list=(await screen.findByText("Configured Zones (2)")).closest("section")!;
  expect(list.textContent).toContain("Floor-2Pump gallery");
  expect(list.textContent).not.toContain("Roof tank");
  fireEvent.click(screen.getByRole("button",{name:"South Block"}));
  expect(list.textContent).toContain("TerraceRoof tank");
  expect(list.textContent).not.toContain("Pump gallery");
  expect(document.querySelector(".breadcrumb")?.textContent).toBe("North Campus / Facility Setup");
  fireEvent.click(screen.getByRole("button",{name:"Report Incident"}));
  expect(document.querySelector(".breadcrumb")?.textContent).toBe("North Campus / Report Incident");
});

it("maps zone labels to domain icons",()=>{
  expect([zoneDomain("Panel"),zoneDomain("Pump Room"),zoneDomain("AHU"),zoneDomain("Stairwell")]).toEqual(["electrical","water","hvac","common"]);
});

it("clears a selected starter chip or manually edited location",()=>{
  render(<FacilitySetup/>);
  const chip=screen.getByRole("button",{name:"Pump room"});
  fireEvent.click(chip);
  expect(chip.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(chip);
  expect((screen.getByLabelText("Zone name") as HTMLInputElement).value).toBe("");
  enter("Floor","4");
  fireEvent.click(screen.getByRole("button",{name:"Clear"}));
  expect((screen.getByLabelText("Floor") as HTMLInputElement).value).toBe("");
});

it("opens a dedicated settings page from the sidebar",()=>{
  render(<Workspace initialRole="manager" initialSetup available={[]} signedIn/>);
  expect(screen.getByRole("button",{name:"View Digital Twin"}).closest(".page-header")).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Account settings"}));
  expect(router.push).toHaveBeenCalledWith("/settings");
});

it("changes the password on the settings page",async()=>{
  render(<Workspace initialRole="manager" settings available={[]} signedIn/>);
  expect(screen.getByRole("heading",{level:1,name:"Account settings"})).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  enter("Current password","temporary fixture");
  fireEvent.change(screen.getByLabelText(/New password/),{target:{value:"replacement fixture"}});
  enter("Confirm password","different fixture");
  fireEvent.click(screen.getByRole("button",{name:"Update password"}));
  expect(screen.getByRole("alert").textContent).toBe("New password and confirm password do not match.");
  expect(fetcher).not.toHaveBeenCalledWith("/api/backend/auth/change-password",expect.anything());
  enter("Confirm password","replacement fixture");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"Update password"}));
  await screen.findByText("Password updated.");
  const call=fetcher.mock.calls.find(([path])=>path==="/api/backend/auth/change-password");
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({current_password:"temporary fixture",new_password:"replacement fixture"});
  expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("");
});

it("validates, cancels, and saves an inline display name change",async()=>{
  render(<Workspace initialRole="technician" settings available={[]} signedIn userName="Original Name"/>);
  const profile = within(screen.getByRole("heading",{name:"Profile"}).closest("section")!);
  const editName=profile.getByRole("button",{name:"Edit name"});
  expect(editName.getAttribute("title")).toBe("Edit name");
  fireEvent.click(editName);
  expect((profile.getByLabelText("Display name") as HTMLInputElement).value).toBe("Original Name");
  for (const value of [" a ", "x".repeat(81)]) {
    enter("Display name",value);
    fireEvent.click(profile.getByRole("button",{name:"Save"}));
    expect(profile.getByRole("alert").textContent).toContain("2 and 80");
  }
  expect(fetcher).not.toHaveBeenCalledWith("/api/backend/auth/me",expect.anything());
  fireEvent.keyDown(profile.getByLabelText("Display name"),{key:"Escape"});
  expect(profile.queryByLabelText("Display name")).toBeNull();
  expect(document.activeElement).toBe(profile.getByRole("button",{name:"Edit name"}));
  expect(profile.getByText("Original Name")).toBeTruthy();

  fireEvent.click(profile.getByRole("button",{name:"Edit name"}));
  enter("Display name","  Updated Name  ");
  fetcher.mockRejectedValueOnce(new Error("Network unavailable"));
  fireEvent.click(profile.getByRole("button",{name:"Save"}));
  const failure=await profile.findByRole("alert");
  expect(failure.textContent).toBe("Network unavailable");

  vi.useFakeTimers();
  try {
    act(()=>vi.advanceTimersByTime(3000));
    expect(profile.getByRole("alert")).toBe(failure);
    enter("Display name"," Updated Name ");
    expect(profile.queryByRole("alert")).toBeNull();
    fetcher.mockResolvedValueOnce(Response.json({name:"Updated Name"}));
    await act(async()=>fireEvent.submit(profile.getByLabelText("Display name").closest("form")!));
    expect(profile.queryByRole("status")).toBeNull();
    expect(screen.getByText("Display name updated").getAttribute("role")).toBe("status");
    expect(profile.getByText("Updated Name")).toBeTruthy();
    expect(profile.queryByLabelText("Display name")).toBeNull();
    expect(fetcher).toHaveBeenCalledWith("/api/backend/auth/me",expect.objectContaining({
      method:"PATCH",body:JSON.stringify({name:"Updated Name"}),
    }));
    act(()=>vi.advanceTimersByTime(2999));
    expect(screen.queryByText("Display name updated")).toBeTruthy();
    act(()=>vi.advanceTimersByTime(1));
    expect(screen.queryByText("Display name updated")).toBeNull();
  } finally {vi.useRealTimers();}
});

it("confirms zone deletion, explains history conflicts and refreshes the list",async()=>{
  const row={...zoneSeeds[0],label:"Fixture room"};
  fetcher.mockResolvedValueOnce(Response.json([row]))
    .mockResolvedValueOnce(Response.json({detail:"Existing incident history."},{status:409}))
    .mockResolvedValueOnce(new Response(null,{status:204}));
  render(<FacilitySetup/>);
  fireEvent.click(await screen.findByRole("button",{name:"Delete Fixture room"}));
  const confirm=screen.getByRole("button",{name:"Confirm delete"});
  fireEvent.click(confirm);
  await screen.findByText("Existing incident history.");
  fireEvent.click(confirm);
  await screen.findByText("No zones configured yet.");
  expect(fetcher).toHaveBeenCalledWith("/api/backend/facility/zones/"+row.id,expect.objectContaining({method:"DELETE"}));
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it("requires managers to transfer before deletion",()=>{
  render(<Workspace initialRole="manager" settings available={[]} signedIn/>);
  expect(screen.getByText("Transfer management before deleting your account.")).toBeTruthy();
  const button=screen.getByRole("button",{name:"Delete account"});
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByText("Permanently delete")).toBeNull();
});

it.each(["resident","guard"] as const)("requires a password before deleting a %s account",async role=>{
  render(<Workspace initialRole={role} settings available={[]} signedIn userName="Sample" userEmail="sample@example.org" facilityName="North"/>);
  expect(screen.queryByText(/Demo activity and jobs/)).toBeNull();
  expect(screen.getByText("sample@example.org")).toBeTruthy();
  fireEvent.click(screen.getByText("Delete account"));
  const field="Current password to delete account";
  const submit=screen.getByText("Permanently delete");
  expect(screen.getByLabelText(field).getAttribute("placeholder")).toBe("Enter your current password");
  expect(submit.hasAttribute("disabled")).toBe(true);
  enter(field,"test");
  expect(submit.hasAttribute("disabled")).toBe(false);
  enter(field,"");
  expect(submit.hasAttribute("disabled")).toBe(true);
  enter(field,"fixture password");
  fetcher.mockResolvedValueOnce(Response.json({detail:"Current password is incorrect"},{status:400}))
    .mockResolvedValueOnce(new Response(null,{status:204}));
  fireEvent.click(screen.getByText("Permanently delete"));
  expect(submit.hasAttribute("disabled")).toBe(true);
  await screen.findByText("Current password is incorrect");
  expect(router.replace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Permanently delete"));
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/"));
  expect(fetcher).toHaveBeenCalledWith("/api/backend/auth/me",expect.objectContaining({
    method:"DELETE",body:JSON.stringify({current_password:"fixture password"})
  }));
});

it("confirms a management transfer with the selected member and a password",async()=>{
  const member={id:"member-1",role:"guard",name:"Example",email:"guard@example.org"};
  let respond!: (response:Response)=>void;
  fetcher.mockImplementationOnce(()=>new Promise(resolve=>{respond=resolve;}))
    .mockResolvedValueOnce(Response.json({detail:"Current password is incorrect"},{status:400}))
    .mockResolvedValueOnce(new Response(null,{status:204}));
  render(<Workspace initialRole="manager" settings available={[]} signedIn/>);
  fireEvent.click(screen.getByText("Choose successor"));
  const dialog=screen.getByRole("dialog",{name:"Transfer management"});
  fireEvent.keyDown(dialog,{key:"Escape"});
  expect(within(dialog).getByRole<HTMLButtonElement>("button",{name:"Cancel"}).disabled).toBe(true);
  expect(screen.getByRole("dialog",{name:"Transfer management"})).toBe(dialog);
  respond(Response.json({residents_and_guards:[member]}));
  await screen.findByRole("combobox",{name:"New facility manager"});
  choose("New facility manager","Example · guard · guard@example.org");
  expect(screen.getByText("Make Example the manager? Your account will become a resident account.")).toBeTruthy();
  const confirm=screen.getByText("Confirm transfer");
  fireEvent.click(confirm);
  expect(fetcher).toHaveBeenCalledTimes(1);
  enter("Current password to transfer management","wrong");
  fireEvent.click(confirm);
  await screen.findByText("Current password is incorrect");
  expect(router.replace).not.toHaveBeenCalled();
  enter("Current password to transfer management","fixture password");
  fireEvent.click(confirm);
  await waitFor(()=>expect(router.replace).toHaveBeenCalledWith("/login?transferred=1"));
  expect(fetcher).toHaveBeenLastCalledWith("/api/backend/facility/transfer-management",expect.objectContaining({
    method:"POST",body:JSON.stringify({successor_id:member.id,current_password:"fixture password"})
  }));
});

it("clears the deletion dialog on Escape and locks it while submitting",async()=>{
  render(<Workspace initialRole="resident" settings available={[]} signedIn/>);
  const trigger=screen.getByRole("button",{name:"Delete account"});
  fireEvent.click(trigger);
  const field="Current password to delete account";
  let dialog=screen.getByRole("dialog",{name:"Delete account"});
  enter(field,"fixture password");
  fireEvent.keyDown(within(dialog).getByLabelText(field),{key:"Escape"});
  await waitFor(()=>expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(trigger);
  dialog=screen.getByRole("dialog",{name:"Delete account"});
  const input=within(dialog).getByLabelText<HTMLInputElement>(field);
  expect(input.value).toBe("");
  enter(field,"fixture password");
  let respond!: (response:Response)=>void;
  fetcher.mockImplementationOnce(()=>new Promise(resolve=>{respond=resolve;}));
  const form=input.closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  fireEvent.keyDown(input,{key:"Escape"});
  expect(within(dialog).getByRole<HTMLButtonElement>("button",{name:"Cancel"}).disabled).toBe(true);
  expect(fetcher.mock.calls.filter(([path])=>path==="/api/backend/auth/me")).toHaveLength(1);
  respond(Response.json({detail:"Current password is incorrect"},{status:400}));
  expect((await within(dialog).findByRole("alert")).textContent).toBe("Current password is incorrect");
  fireEvent.click(within(dialog).getByRole("button",{name:"Cancel"}));
  await waitFor(()=>expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["resident","guard","technician"] as const)("hides management transfer for %s",role=>{
  render(<Workspace initialRole={role} settings available={[]} signedIn/>);
  expect(screen.queryByText("Choose successor")).toBeNull();
});

it("shows an unfinished work order conflict inline when a technician tries to delete their account",async()=>{
  const detail="Cannot delete account while you have active assigned work orders. Complete them or contact your facility manager first.";
  fetcher.mockResolvedValueOnce(Response.json({detail},{status:409}));
  render(<Workspace initialRole="technician" settings available={[]} signedIn/>);
  fireEvent.click(screen.getByRole("button",{name:"Delete account"}));
  enter("Current password to delete account","fixture password");
  fireEvent.click(screen.getByRole("button",{name:"Permanently delete"}));
  expect((await screen.findByRole("alert")).textContent).toBe(detail);
  expect(router.replace).not.toHaveBeenCalled();
});
