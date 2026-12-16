import { choose } from "./select-helper";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Workspace } from "@/components/workspace";
import { Intake } from "@/components/intake";
import { OrderActions, OrderDetail } from "@/components/orders";
import { FloorPlan } from "@/components/floor-plan";
import { TriageStepper } from "@/components/triage-progress";
import { activityTime, Twin } from "@/components/twin";
import { acousticFeatures, captureAudio, captureGps } from "@/lib/audio";
import type { Trace, WorkOrder } from "@/lib/contracts";
import { allowed } from "@/lib/proxy-policy";
import { useDemoReports } from "@/lib/demo-reports";
import { parseFrame, useTwin } from "@/lib/twin-store";
import { zoneSeeds } from "@/lib/zones";

vi.mock("@/lib/session", () => ({
  currentAccount: async () => ({role:"manager"}),
  accountToken: async () => "test-session",
  backendUrl: (path:string) => "http://api.test/api/v1/" + path,
}));

vi.mock("next/navigation", async importOriginal => ({...await importOriginal<typeof import("next/navigation")>(), useRouter:()=>({})}));

const request = vi.fn<typeof fetch>();
const zone = zoneSeeds[0];
const incidentId = "529da93c-6b00-4677-b038-38cd654863f4";
const order: WorkOrder = {
  display_code: "WO-529DA93C",
  id: incidentId, status: "needs_review", priority: null, ack_due_at: null,
  acknowledged_at: null, escalated_at: null, sla_state: "inactive",
  zone_id: zone.id, domain: null, technician_id: null, zone_confirmation_required: true,
  reported_at: "2026-11-29T10:00:00Z", issued_at: null, updated_at: "2026-11-29T10:00:00Z",
  repair_completed_at: null, repair_note: null,
  dispatch_ready: false, immediate_danger: null, parts: [], part_disposition: null,
  assessment: {reason: "zone_confirmation_required", citations: [], observations: [], confidence: null},
};

beforeEach(() => {
  useTwin.getState().reset();
  request.mockReset();
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("AudioContext", class {
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:http://localhost/test"; }
    static revokeObjectURL() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "geolocation");
  Reflect.deleteProperty(navigator, "mediaDevices");
});

function denySensors() {
  Object.defineProperty(navigator, "geolocation", {configurable: true, value: {
    getCurrentPosition: (_: unknown, fail: (error: {code: number}) => void) => fail({code: 1}),
  }});
  Object.defineProperty(navigator, "mediaDevices", {configurable: true, value: {
    getUserMedia: vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError")),
  }});
}

it("loads a joined resident's building, floor and zone from the reporter endpoint", async () => {
  const path = "facility/locations";
  expect(allowed("resident", "GET", path)).toBe(true);
  request.mockResolvedValueOnce(Response.json([{id:zone.id, building_code:"Tower-A", floor_code:"2", zone_code:"pump", label:"East pump"}]));
  render(<Workspace initialRole="resident" available={[]} signedIn facilityName="East"/>);
  expect(screen.getByRole("button", {name:"Submit report"}).hasAttribute("disabled")).toBe(true);
  await waitFor(()=>expect(screen.getByRole("combobox",{name:"Building"}).textContent).toContain("Tower-A"));
  choose("Floor","2");
  choose("Zone","East pump");
  expect(screen.getByRole("combobox",{name:"Zone"}).textContent).toContain("East pump");
  expect(request.mock.calls.map(([url])=>url)).toEqual(["/api/backend/"+path]);
});

it("keeps ?view=intake in the URL when navigating to Report Incident so refresh stays on intake", async () => {
  request.mockResolvedValue(Response.json([]));
  const replaceState = vi.spyOn(window.history, "replaceState");
  render(<Workspace initialRole="manager" available={["manager"]} facilityName="Demo Building"/>);
  fireEvent.click(screen.getAllByRole("button", {name: /Report Incident|Report/})[0]);
  expect(replaceState).toHaveBeenCalledWith(null, "", "/workspace?view=intake");
  fireEvent.click(screen.getAllByRole("button", {name: /Digital Twin/})[0]);
  expect(replaceState).toHaveBeenCalledWith(null, "", "/workspace");
  replaceState.mockRestore();
});

describe("phone evidence", () => {
  it.each([
    ["Smoke at motor", "smoke_at_motor"],
    ["Smoke at air handler", "smoke_at_air_handler"],
    ["Flooding near electrical equipment", "flooding_near_electrical"],
    ["Falling material", "falling_material"],
  ])("submits %s through the photo-free emergency path", async (label, value) => {
    request.mockResolvedValueOnce(Response.json({incident_id: incidentId, status: "assigned", priority: "P1"}));
    render(<Intake/>);
    expect((screen.getByRole("radio", {name: "None observed"}) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", {name: label}));
    choose("Floor", "Basement");
    choose("Zone", zone.label);
    fireEvent.click(screen.getByRole("button", {name: "Submit report"}));
    await screen.findByText("Report received");
    const body = request.mock.calls[0][1]?.body as FormData;
    expect(body.get("immediate_danger")).toBe(value);
    expect(body.has("photo")).toBe(false);
  });

  it("shows GPS accuracy without displaying coordinates", async()=>{
    Object.defineProperty(navigator,"geolocation",{configurable:true,value:{
      getCurrentPosition:(done:PositionCallback)=>done({coords:{latitude:12.34567,longitude:65.4321,accuracy:8.4}} as GeolocationPosition),
    }});
    render(<Intake/>);
    fireEvent.click(screen.getByRole("button",{name:"Use device location"}));
    expect(await screen.findByText("GPS signal captured (±9 m · coordinates kept private)")).toBeTruthy();
    expect(screen.queryByText(/12\.34567|65\.4321/)).toBeNull();
  });
  it.each([44100, 48000])("extracts Hann FFT features from 440 Hz at %i Hz", (rate) => {
    const tone = Float32Array.from({length: rate * 3}, (_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * i / rate));
    const metrics = acousticFeatures(tone, rate);
    expect(metrics.profile.duration_seconds).toBe(3);
    expect(Math.abs(metrics.profile.dominant_frequency_hz! - 440)).toBeLessThan(5);
    expect(Math.abs(metrics.profile.spectral_centroid_hz! - 440)).toBeLessThan(5);
    expect(metrics.profile.rms_dbfs).toBeCloseTo(-9.03, 1);
    expect(metrics.peakDb).toBeCloseTo(-6.02, 1);
    expect(metrics.bands[1]).toBeGreaterThan(.99);
    expect(metrics.pattern).toBe("Steady");
  });

  it("reports bounded silence and raw clipping", () => {
    const silence = acousticFeatures(new Float32Array(48000), 16000);
    expect(silence.profile.rms_dbfs).toBe(-120);
    expect(silence.profile.dominant_frequency_hz).toBeNull();
    expect(silence.profile.spectral_centroid_hz).toBeNull();
    const clipped = new Float32Array(48000);
    clipped[0] = 1; clipped[1] = -1;
    expect(acousticFeatures(clipped, 16000).profile.clipping_ratio).toBe(2 / 48000);
  });

  it("returns no capture when permission is denied", async () => {
    denySensors();
    expect(await captureGps()).toBeNull();
    expect(await captureAudio(vi.fn(), new AbortController().signal)).toBeNull();
  });

  it("submits multipart evidence with the seeded tag when mic and GPS are declined", async () => {
    denySensors();
    request.mockResolvedValueOnce(Response.json({
      incident_id: incidentId, evidence_revision: 0, status: "needs_review", branch: "manager_review",
      reason: "assessment_unavailable", zone_confirmation_required: false, priority: null,
    }));
    render(<Intake/>);
    fireEvent.click(screen.getByRole("button", {name: "Record 3 seconds"}));
    fireEvent.click(screen.getByRole("button", {name: "Use device location"}));
    await screen.findByText(/continue without audio/);
    await screen.findByText(/Location unavailable/);
    fireEvent.change(screen.getByLabelText("Upload evidence file"), {
      target: {files: [new File(["synthetic evidence"], "evidence.png", {type: "image/png"})]},
    });
    choose("Floor","Basement");
    choose("Zone",zone.label);
    fireEvent.change(screen.getByLabelText("Field note"),{target:{value:"  Pump hums  "}});
    fireEvent.click(screen.getByRole("button", {name: "Submit report"}));
    await screen.findByText("Report received");
    expect(screen.getByText("Saved for manager review")).toBeTruthy();
    expect(screen.queryByText("Unavailable", {exact:true})).toBeNull();
    const [url, init] = request.mock.calls[0];
    const body = init?.body as FormData;
    expect(url).toBe("/api/backend/reports");
    expect(init?.method).toBe("POST");
    expect(body.get("building_code")).toBe("demo");
    expect(body.get("floor_code")).toBe("B");
    expect(body.get("zone_code")).toBe("pump-room");
    expect(body.get("reporter_note")).toBe("Pump hums");
    expect((body.get("photo") as File).name).toBe("evidence.png");
    expect(body.has("immediate_danger")).toBe(false);
    expect(body.has("gps")).toBe(false);
    expect(body.has("acoustic_profile")).toBe(false);
  });

  it("hides sample evidence for configured real facilities and shows Building selector for multiple blocks",async()=>{
    request.mockResolvedValueOnce(Response.json([
      {...zone,id:"custom-zone",building_code:"North",floor_code:"F2"},
      {...zone,id:"custom-zone-2",building_code:"South",floor_code:"F1",label:"South tank"},
    ]));
    render(<Intake demo={false}/>);
    await waitFor(()=>expect(screen.getByRole("combobox",{name:"Building"}).hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText(/Try a sample/)).toBeNull();
  });

  it("returns the acoustic sensor to idle when removed or its sample photo is removed", async () => {
    request.mockResolvedValueOnce(new Response("fixture image"))
      .mockResolvedValueOnce(new Response("fixture image"));
    render(<Intake/>);
    expect(screen.getByText("Try a sample fault")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", {name:"Electrical"}));
    await screen.findByRole("button", {name: "Re-record"});
    expect(screen.getByText("3.0s sample audio captured · Ready for AI triage")).toBeTruthy();
    expect(screen.queryByText("Details")).toBeNull();
    expect(screen.queryByText("Acoustic Signature")).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Remove"}));
    expect(screen.getByRole("button", {name: "Record 3 seconds"})).toBeTruthy();
    expect(screen.getByText("3-second capture")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", {name:"Remove photo"}));
    expect(screen.getByRole("combobox",{name:"Floor"}).textContent).toContain("Select floor");
    expect((screen.getByRole("combobox",{name:"Zone"}) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", {name:"Electrical"}));
    await screen.findByRole("button", {name: "Re-record"});
    fireEvent.click(screen.getByRole("button", {name:"Remove photo"}));
    expect(screen.getByText("3-second capture")).toBeTruthy();
    expect(screen.queryByText("Acoustic Signature")).toBeNull();
    expect(screen.queryByText("Synthetic acoustic profile loaded")).toBeNull();
  });

  it("places the sample chips inside the demo banner in Workspace without showing them in signed-in accounts", async () => {
    const {rerender} = render(<Workspace initialRole="resident" available={["manager","resident"]} facilityName="Demo Building"/>);
    const notice = screen.getByText(/Demo activity and jobs are shared across visitors/).closest<HTMLElement>(".demo-notice")!;
    expect(within(notice).getByText("Try a sample fault")).toBeTruthy();
    expect(within(notice).getByRole("button", {name: "Electrical"})).toBeTruthy();
    expect(within(notice).getByRole("button", {name: "Plumbing"})).toBeTruthy();
    expect(within(notice).getByRole("button", {name: "HVAC"})).toBeTruthy();
    expect(within(notice).getByRole("button", {name: "Civil"})).toBeTruthy();

    request.mockResolvedValueOnce(Response.json([{id:zone.id, building_code:"Main-Block", floor_code:"2", zone_code:"pump", label:"East pump"}]));
    rerender(<Workspace initialRole="resident" available={[]} signedIn facilityName="East"/>);
    await waitFor(()=>expect(screen.getByRole("combobox",{name:"Building"}).textContent).toContain("Main-Block"));
    expect(screen.queryByText(/Try a sample/)).toBeNull();
  });

  it("loads a sample image and submits its exact backend acoustic profile", async () => {
    request.mockResolvedValueOnce(new Response("fixture image", {headers: {"Content-Type": "image/jpeg"}}))
      .mockResolvedValueOnce(Response.json({
        incident_id: incidentId, status: "reported", priority: null, reason: null,
        branch: "processing", zone_confirmation_required: false, evidence_revision: 0,
      }));
    render(<Intake/>);
    fireEvent.click(screen.getByRole("button", {name: "Plumbing"}));
    await screen.findByRole("button", {name: "Re-record"});
    fireEvent.click(screen.getByRole("button", {name: "Submit report"}));
    await screen.findByText("Report received");
    const [path, init] = request.mock.calls[1];
    expect(path).toBe("/api/backend/reports");
    const body = init?.body as FormData;
    expect(body.get("zone_code")).toBe("water-tank");
    expect((body.get("photo") as File).name).toBe("plumbing.jpg");
    expect(Object.keys(JSON.parse(String(body.get("acoustic_profile")))).sort()).toEqual([
      "band_energy", "clipping_ratio", "dominant_frequency_hz", "duration_seconds", "pattern", "peak_dbfs", "rms_dbfs", "spectral_centroid_hz",
    ]);
  });

  it("shows persisted triage progress while the report submission is still open", async () => {
    let completePost!: (response: Response) => void;
    const report = {incident_id: incidentId, evidence_revision: 0, status: "reported"};
    request.mockImplementation(async (url) => {
      if (String(url).includes("/samples/")) return new Response("fixture");
      if (String(url).endsWith("/reports")) return new Promise((resolve) => {completePost = resolve;});
      return Response.json({
        report, sensors: "complete", sops: "complete", work_order: "active", twin: "waiting", finished: false,
      });
    });
    render(<Intake/>);
    fireEvent.click(screen.getByRole("button", {name: "Plumbing"}));
    await screen.findByRole("button", {name: "Re-record"});
    fireEvent.click(screen.getByRole("button", {name: "Submit report"}));
    expect(screen.getByRole("heading",{name:"Triage progress"})).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Submit report"})).toBeNull();
    const step = await screen.findByText("Executing MCP work-order tools");
    await waitFor(() => expect(within(step.closest("li")!).getByText("In progress")).toBeTruthy());
    expect(screen.queryByText("Report received")).toBeNull();
    completePost(Response.json({...report, status: "assigned"}));
    await screen.findByText("Report received");
  });
});

describe("live digital twin", () => {
  it("renders state, incident count and keyboard selection for all seven zones", () => {
    const select = vi.fn();
    render(<FloorPlan zones={[{...zone, view_state: "critical", active_incidents: [order]}]} onSelect={select}/>);
    expect(screen.getAllByRole("button")).toHaveLength(7);
    const room = screen.getByRole("button", {name: /Basement Pump Room · 1 Critical Work Order/});
    expect(room.id).toBe(zone.svg_element_id);
    expect(room.classList.contains("state-critical")).toBe(true);
    expect(within(room).getByText("1")).toBeTruthy();
    fireEvent.keyDown(room, {key: "Enter"});
    expect(select).toHaveBeenCalledWith(zone.id);
  });

  it("shows the live deadline and filters out rooms on other floors", () => {
    render(<FloorPlan floors={["B", "G"]} zones={[{
      ...zone, view_state: "urgent",
      active_incidents: [{...order, priority: "P2", sla_state: "awaiting_ack", ack_due_at: new Date(Date.now() + 1200000).toISOString()}],
    }]} onSelect={vi.fn()}/>);
    expect(screen.getAllByRole("button")).toHaveLength(3);
    const pump = screen.getByRole("button", {name: /1 Urgent Work Order/});
    expect(within(pump).getByText("20m")).toBeTruthy();
    expect(pump.querySelector(".room-radar")).toBeTruthy();
  });

  it("applies SSE deltas and replaces dismissed orders on a new snapshot", () => {
    function apply(type: string, data: unknown) {
      const event = parseFrame("event: " + type + "\r\ndata: " + JSON.stringify(data));
      if (!event) throw new Error("Expected an SSE event");
      useTwin.getState().apply(event);
    }
    const snapshot = {zones: [zone], work_orders: [order], server_time: "2026-11-29T10:00:00Z"};
    apply("snapshot", snapshot);
    apply("zone", {...zone, view_state: "urgent"});
    apply("work_order", {...order, priority: "P2", status: "assigned"});
    apply("escalation", {...order, priority: "P1", sla_state: "escalated"});
    expect(useTwin.getState().zones[0].view_state).toBe("urgent");
    expect(useTwin.getState().orders[0].sla_state).toBe("escalated");
    expect(useTwin.getState().connection).toBe("live");
    apply("snapshot", {...snapshot, work_orders: []});
    expect(useTwin.getState().orders).toEqual([]);
    expect(parseFrame(": keep-alive")).toBeNull();
  });
});

describe("manager and technician actions", () => {
  it("lets the manager select an eligible technician after recording P1 safety clearance", async () => {
    const held: WorkOrder = {...order, status: "open", priority: "P1", domain: "plumbing", issued_at: order.reported_at,
      zone_confirmation_required: false, assessment: {...order.assessment!, reason: "critical_reported"}};
    const techId = "0c6da73c-33fb-45ad-b7b9-29edfec18a35";
    const assigned = {...held, status: "assigned", technician_id: techId, dispatch_ready: true};
    request.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith("/assignment-options")) return Response.json([{id: techId, display_name: "Sample Plumber", trade: "plumbing", on_duty: true}]);
      if (url.endsWith("/assign")) return Response.json(assigned);
      return Response.json({...held, grounded_sops: []});
    });
    render(<OrderDetail order={held} role="manager"/>);
    expect(screen.getByText("Dispatch held — P1 safety clearance required before technician entry.")).toBeTruthy();
    await screen.findByRole("combobox", {name: "Technician"});
    choose("Technician", "Sample Plumber · Plumbing");
    const submit = screen.getByRole<HTMLButtonElement>("button", {name: "Assign Technician"});
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", {name: /confirm safety clearance/i}));
    fireEvent.click(submit);
    await screen.findByText("Technician assigned.");
    expect(request).toHaveBeenCalledWith("/api/backend/work-orders/" + incidentId + "/assign",
      expect.objectContaining({method: "POST", body: JSON.stringify({technician_id: techId, safety_cleared: true})}));
    expect(screen.queryByText(/Dispatch held —/)).toBeNull();
  });

  it("shows the technician's field repair brief with the exact location, reporter note and SOP guidance", async () => {
    const assigned: WorkOrder = {...order, status: "assigned", priority: "P1", issued_at: order.reported_at};
    request.mockResolvedValue(Response.json({
      ...assigned, location: {building_code: "Tower-A", floor_code: "B2", label: "South riser"},
      reporter_note: "Water came through the riser.",
      grounded_sops: [{chunk_id: "chunk-1", safety: ["Confirm isolation."], common_spares: ["Coupling."]}],
    }));
    render(<OrderDetail order={assigned} role="technician"/>);
    expect(screen.getByRole("heading", {name: "Field Repair Brief"})).toBeTruthy();
    expect(await screen.findByText("Tower-A · B2 · South riser")).toBeTruthy();
    expect(screen.getByText("Reporter Field Note")).toBeTruthy();
    expect(screen.getByText("Water came through the riser.")).toBeTruthy();
    expect(screen.getByText("Confirm isolation.")).toBeTruthy();
    expect(screen.getByText("Coupling.")).toBeTruthy();
    expect(screen.queryByText("Assigned Technician")).toBeNull();
    expect(screen.queryByRole("button", {name: "Assign Technician"})).toBeNull();
  });

  it("shows one spares bullet when proposed and SOP spares overlap", async () => {
    const text = "Correct-size filter, approved temperature sensor";
    const withParts = {...order, parts: [
      {name:"CORRECT-SIZE FILTER", part_number:null, evidence_chunk_id:"chunk"},
      {name:"Approved temperature sensor", part_number:"TS-10", evidence_chunk_id:"chunk"},
    ]};
    request.mockResolvedValue(Response.json({...withParts, grounded_sops:[
      {chunk_id:"chunk", safety:[], common_spares:[text, text.toUpperCase()]},
    ]}));
    render(<OrderDetail order={withParts} role="manager"/>);
    const spares = screen.getByRole("heading",{name:"Suggested Spares to Carry"}).parentElement!;
    await within(spares).findByText(text + " · TS-10");
    expect(within(spares).getAllByRole("listitem")).toHaveLength(1);
  });

  it.each(["resident", "guard"] as const)("shows a signed-in %s their reports without opening the twin", async role => {
    request.mockImplementation(async url => String(url).includes("reports/mine?") ? Response.json([
      {incident_id: incidentId, location: {...zone, label: "South riser"}, reported_at: order.reported_at, status: "repair_complete"},
    ]) : Response.json([]));
    render(<Workspace initialRole={role} available={[]} signedIn facilityName="East"/>);
    fireEvent.click(screen.getByRole("button", {name: "My Reports"}));
    expect(screen.getByRole("heading", {name: "My Reports"})).toBeTruthy();
    expect(await screen.findByText("South riser")).toBeTruthy();
    expect(screen.getByText("Repair Complete").getAttribute("aria-current")).toBe("step");
    expect(screen.queryByRole("button", {name: "Digital Twin"})).toBeNull();
    expect(request.mock.calls.some(([url]) => String(url).includes("twin/"))).toBe(false);
  });

  it.each(["resident", "guard"] as const)("tracks only the demo %s's submitted incidents across view changes", async role => {
    useDemoReports.getState().clear();
    const report = {incident_id: incidentId, status:"assigned", priority:"P1", evidence_revision:0};
    request.mockImplementation(async url => String(url).endsWith("/reports") ? Response.json(report)
      : Response.json({report: {...report, status:"resolved"}, finished:true}));
    const view = render(<Workspace initialRole={role} available={[]}/>);
    fireEvent.click(screen.getByRole("radio", {name:"Smoke at motor"}));
    choose("Floor", "Basement");
    choose("Zone", zone.label);
    fireEvent.click(screen.getByRole("button", {name:"Submit report"}));
    await screen.findByText("Report received");
    fireEvent.click(within(screen.getByText("Report received").parentElement!).getByRole("button", {name:"My Reports"}));
    const list = within(screen.getByRole("region", {name:"Your submitted incidents"}));
    expect((await list.findByText("Resolved")).getAttribute("aria-current")).toBe("step");
    expect(list.getByText(/Demo Building .* Basement/)).toBeTruthy();
    expect(list.getByText("P1")).toBeTruthy();
    expect(list.getByText(zone.label)).toBeTruthy();
    expect(screen.queryByRole("button", {name:"Digital Twin"})).toBeNull();
    expect(request).toHaveBeenCalledWith("/api/backend/incidents/" + incidentId + "/progress", expect.anything());
    expect(request.mock.calls.some(([url]) => /twin\/|traces|work-orders/.test(String(url)))).toBe(false);
    fireEvent.click(screen.getByRole("button",{name:"Report incident"}));
    expect(screen.getByRole("button",{name:"Submit report"})).toBeTruthy();
    view.unmount();
    render(<Workspace initialRole={role === "guard" ? "resident" : "guard"} available={[]}/>);
    fireEvent.click(screen.getByRole("button", {name:"My Reports"}));
    expect(await screen.findByText("No reports submitted yet.")).toBeTruthy();
    useDemoReports.getState().clear();
  });

  it("shows an empty detail panel for each technician queue", async () => {
    request.mockImplementation(async () => Response.json([]));
    render(<Workspace initialRole="technician" available={[]}/>);
    await screen.findByText(/Standing by/);
    fireEvent.click(screen.getByRole("button", {name:"Completed (0)"}));
    expect(screen.getByText(/Resolved jobs will appear here/)).toBeTruthy();
    expect(screen.queryByText(/Standing by/)).toBeNull();
  });

  it("shows one Resolved badge in a completed technician job and keeps manager actions private", async () => {
    const resolved = {...order, status:"resolved", issued_at: order.reported_at, priority:"P2"};
    request.mockImplementation(async url => Response.json(String(url).includes("work-orders?") ? [resolved] : {...resolved, grounded_sops:[]}));
    render(<Workspace initialRole="technician" available={[]}/>);
    await screen.findByText(/All caught up/);
    fireEvent.click(screen.getByRole("button", {name:"Completed (1)"}));
    const timestamp=document.querySelector(".queue-item time");
    expect(timestamp?.getAttribute("datetime")).toBe(order.reported_at);
    expect(timestamp?.textContent).toMatch(/Nov \d+ · \d+:\d+ [AP]M/);
    const job = within(screen.getByRole("article", {name:"Selected job"}));
    expect(await job.findByText(/Photo auto-purged/)).toBeTruthy();
    expect(job.getAllByText("Resolved")).toHaveLength(1);
    expect(job.queryByRole("button", {name:"Resolve"})).toBeNull();
    expect(job.getByRole("link", {name:/Share via WhatsApp/})).toBeTruthy();
  });

  it("distinguishes local calendar days even just after midnight", () => {
    const today = new Date(2026, 11, 15, 0, 1);
    const stamp = (day: number) => new Date(2026, 11, day, 18, 17).toISOString();
    expect(activityTime(stamp(15), today)).toBe("06:17 PM");
    expect(activityTime(stamp(14), today)).toBe("Yesterday · 06:17 PM");
    expect(activityTime(stamp(11), today)).toBe("Dec 11 · 06:17 PM");
  });

  it.each([true, false])("opens the latest demo trace only when an incident exists (%s)", async exists => {
    const latest = {...order, status:"resolved", grounded_sops:[]};
    request.mockImplementation(async url => {
      if (String(url).endsWith("twin/stream")) return new Response(null, {status:403});
      if (String(url).endsWith("twin/activity")) return Response.json({items:[]});
      if (String(url).endsWith("/detail")) return Response.json(latest);
      if (String(url).endsWith("/traces")) return Response.json([]);
      return Response.json(exists ? [latest] : []);
    });
    render(<Workspace initialRole="manager" available={[]} initialView="trace"/>);
    await screen.findByText("Feed unavailable", {selector:".connection"});
    expect(request).toHaveBeenCalledWith("/api/backend/work-orders?limit=1&offset=0", expect.anything());
    if (exists) {
      expect(await screen.findByRole("tab", {name:"Agent & MCP Trace", selected:true})).toBeTruthy();
      expect(request).toHaveBeenCalledWith("/api/backend/incidents/" + incidentId + "/traces", expect.anything());
    } else {
      expect(screen.getByRole("heading", {name:"Digital Twin"})).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  });

  it("labels bypassed sensors for an explicit P1 emergency even after assignment", () => {
    const {rerender} = render(<TriageStepper progress={{sensors:"skipped", sops:"complete", work_order:"complete", twin:"complete", finished:true,
      report:{incident_id:incidentId, evidence_revision:0, status:"open", priority:"P1", branch:"work_order", reason:"critical_reported", zone_confirmation_required:false}}}/>);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    expect(screen.getByText("Bypassed (P1 emergency fast-path)")).toBeTruthy();
    rerender(<TriageStepper progress={null} issued reason="critical_visible"/>);
    expect(screen.queryByText("Bypassed (P1 emergency fast-path)")).toBeNull();
  });

  it.each([
    ["Work order resolved", "Operations"], ["Technician acknowledged","Operations"],
    ["Repair ready for verification","Operations"], ["Technician assigned by manager","Operations"],
    ["Triage result · P1","Agent & MCP Trace"], ["Work order issued via MCP","Agent & MCP Trace"],
    ["Technician dispatched via MCP","Agent & MCP Trace"],
  ])("opens %s in %s", async (message, tab) => {
    request.mockImplementation(async url => {
      if (String(url).endsWith("twin/stream")) return new Response(null, {status: 403});
      if (String(url).endsWith("twin/activity")) return Response.json({items: [
        {id: 1, order_id: incidentId, zone_id: zone.id, message, created_at: order.updated_at},
      ]});
      if (String(url).endsWith("/traces")) return Response.json([]);
      return Response.json({...order, status: "resolved", grounded_sops: []});
    });
    render(<Twin/>);
    act(() => {
      useTwin.getState().apply({type: "snapshot", data: {zones: [zone], work_orders: [], server_time: order.updated_at}});
    });
    fireEvent.click(await screen.findByRole("button", {name: new RegExp(message)}));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByRole("tab", {name:tab, selected:true})).toBeTruthy();
    if (tab === "Operations") expect(await within(drawer).findByText("Photo auto-purged after 24h (privacy policy)")).toBeTruthy();
  });

  it("limits the newest-first activity feed to twelve events", async () => {
    const items = Array.from({length:16}, (_,id)=>({id,order_id:incidentId,zone_id:zone.id,message:"Event "+id,created_at:order.updated_at}));
    request.mockImplementation(async url => String(url).endsWith("twin/activity") ? Response.json({items}) : new Response(null,{status:403}));
    render(<Twin/>);
    await screen.findByText("Event 0");
    expect(screen.getAllByText(/^Event /)).toHaveLength(12);
    expect(screen.getByText("Event 11")).toBeTruthy();
    expect(screen.queryByText("Event 12")).toBeNull();
  });

  it("lists Facility Manager first in the demo role picker", () => {
    render(<Workspace initialRole="resident" available={["resident", "guard", "manager", "technician"]}
      trades={["Electrical", "Plumbing", "HVAC", "Civil"]}/>);
    fireEvent.keyDown(screen.getByRole("combobox", {name: "Demo role"}), {key: "Enter"});
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual([
      "Facility Manager", "Resident", "Guard", "Technician · Electrical", "Technician · Plumbing",
      "Technician · HVAC", "Technician · Civil",
    ]);
  });

  it("opens Operations by default and reveals real citations and retry details in the trace tab", async () => {
    const issued: WorkOrder = {...order, priority: "P1", status: "assigned", issued_at: order.reported_at};
    const receipt: Trace = {
      id: 1, event: "tool.failed", tool_name: "search_facility_sops", incident_id: incidentId, run_id: incidentId,
      idempotency_key: null, created_at: order.updated_at, details: {code: "connection"},
    };
    request.mockImplementation(async (url) => {
      if (String(url).endsWith("/traces")) return Response.json([
        receipt, {...receipt, id: 2, event: "tool.requested"}, {...receipt, id: 3, event: "tool.returned"},
      ]);
      if (String(url).endsWith("/simulate-sla-breach")) return Response.json({escalated: 1});
      return Response.json({
        ...issued, model_name: "fixture-multimodal", can_simulate_sla_breach: true, has_photo_thumbnail: true,
        technician: {name: "Demo Roster Name", trade: "electrical_motor"},
        grounded_sops: [{chunk_id: "chunk-1", citation_id: "SOP-ELEC-01", version: "1", title: "Motor",
          excerpt: "## SOP-ELEC-01 — Motor\n- Safety: Clear the area.", safety: ["Clear the area."], common_spares: ["Compatible relay."]}],
      });
    });
    render(<OrderDetail order={issued} role="manager"/>);
    expect(screen.getByRole("tab", {name: "Operations"}).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("Demo Roster Name · Electrical")).toBeTruthy();
    expect(screen.getByText("Compatible relay.")).toBeTruthy();
    expect(screen.getByRole("img", {name: "Reported facility fault"}).getAttribute("src")).toContain("/thumbnail");
    expect(screen.queryByText("fixture-multimodal")).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Simulate SLA Breach"}));
    await screen.findByText("SLA breach recorded and escalated.");
    fireEvent.click(screen.getByRole("tab", {name: "Agent & MCP Trace"}));
    expect(await screen.findByText("Retried & succeeded (1 retry)")).toBeTruthy();
    expect(screen.getByText("fixture-multimodal")).toBeTruthy();
    const citation = screen.getByText("SOP-ELEC-01 v1").closest("summary")!;
    fireEvent.click(citation);
    expect(screen.getByText(/## SOP-ELEC-01 — Motor/)).toBeTruthy();
  });

  it("confirms the matched facility zone from a shared held P1 job", async () => {
    const {default: JobPage} = await import("@/app/jobs/[id]/page");
    const held = {...order, issued_at:order.reported_at, status:"open", priority:"P1"};
    request.mockImplementation(async url => {
      if (String(url).endsWith("/twin/zones")) return Response.json({zones:[zoneSeeds[1], zone]});
      return Response.json(held);
    });
    render(await JobPage({params:Promise.resolve({id:incidentId})}));
    fireEvent.click(screen.getByRole("button", {name:"Confirm Zone"}));
    await screen.findByText("Zone confirmation recorded.");
    const call = request.mock.calls.find(([url]) => String(url).endsWith("/confirm-zone"));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      building_code:zone.building_code, floor_code:zone.floor_code, zone_code:zone.zone_code,
    });
  });

  it("calls confirmation, rerun, and dismissal with the backend's exact payloads", async () => {
    request.mockImplementation(async () => Response.json({}));
    render(<OrderActions order={order} tag={zone} role="manager"/>);
    fireEvent.click(screen.getByRole("button", {name: "Confirm Zone"}));
    await screen.findByText("Zone confirmation recorded.");
    expect(request.mock.calls[0][0]).toBe("/api/backend/incidents/" + incidentId + "/confirm-zone");
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      building_code: "demo", floor_code: "B", zone_code: "pump-room",
    });
    fireEvent.click(screen.getByRole("button", {name: "Rerun Review"}));
    await screen.findByText("Triage rerun accepted.");
    fireEvent.click(screen.getByRole("button", {name: "Dismiss Review"}));
    fireEvent.click(screen.getByRole("button", {name: "Confirm dismissal"}));
    await screen.findByText("Incident closed.");
    const calls = request.mock.calls.slice(1);
    expect(calls.map(([path]) => path)).toEqual(Array(2).fill("/api/backend/incidents/" + incidentId + "/review"));
    const bodies = calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies.map(({action}) => action)).toEqual(["rerun", "dismiss"]);
    expect(bodies[0].request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(bodies[0].request_id).not.toBe(bodies[1].request_id);
  });

  it("allows a technician to acknowledge without exposing manager controls", async () => {
    request.mockResolvedValueOnce(Response.json({...order, status: "acknowledged"}));
    render(<OrderActions order={{...order, status: "assigned", issued_at: order.reported_at}} tag={zone} role="technician"/>);
    expect(screen.queryByRole("button", {name: "Mark Repair Complete"})).toBeNull();
    expect(screen.queryByRole("button", {name: "Resolve"})).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Acknowledge"}));
    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/backend/work-orders/" + incidentId + "/acknowledge", expect.objectContaining({method: "POST"})));
  });

  it("submits a technician's repair note and shows it in manager Operations", async () => {
    const acknowledged: WorkOrder = {...order, status: "acknowledged", issued_at: order.reported_at,
      acknowledged_at: order.reported_at, sla_state: "acknowledged"};
    const repaired = {...acknowledged, repair_completed_at: order.updated_at, repair_note: "Fitting replaced."};
    request.mockImplementation(async () => Response.json(repaired));
    const onChanged = vi.fn();
    const {rerender} = render(<OrderActions order={acknowledged} role="technician" onChanged={onChanged}/>);
    fireEvent.change(screen.getByRole("textbox", {name: "Repair note (optional)"}), {target: {value: " Fitting replaced. "}});
    fireEvent.click(screen.getByRole("button", {name: "Mark Repair Complete"}));
    await screen.findByText("Repair submitted for manager verification.");
    expect(request).toHaveBeenCalledWith("/api/backend/work-orders/" + incidentId + "/complete-work",
      expect.objectContaining({method: "POST", body: JSON.stringify({repair_note: repaired.repair_note})}));
    expect(onChanged).toHaveBeenCalledWith(repaired);

    rerender(<OrderDetail order={repaired} role="manager"/>);
    expect(screen.getByText("Ready for verification")).toBeTruthy();
    expect(screen.getByText(repaired.repair_note)).toBeTruthy();
    expect(screen.getByRole("button", {name: "Resolve"})).toBeTruthy();
    expect(screen.queryByRole("button", {name: "Mark Repair Complete"})).toBeNull();
  });

  it("lets a manager rerun an ungrounded held P1 or resolve an issued order", async () => {
    request.mockImplementation(async url => String(url).endsWith("/assignment-options")
      ? Response.json([]) : Response.json({...order, status: "resolved"}));
    render(<OrderActions order={{
      ...order, status: "open", priority: "P1", issued_at: order.reported_at,
      zone_confirmation_required: false, assessment: {...order.assessment!, reason: "sop_unavailable"},
    }} role="manager"/>);
    expect(screen.getByRole("button", {name: "Rerun Review"})).toBeTruthy();
    expect(screen.queryByRole("button", {name: "Dismiss Review"})).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Resolve"}));
    expect(screen.queryByRole("button", {name: "Resolve"})).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Confirm Resolution"}));
    const confirmation = screen.getByRole("group", {name: "Confirm incident action"});
    expect(within(confirmation).getByRole("status").textContent).toBe("Resolving work order…");
    expect(screen.queryByText("Updating incident…")).toBeNull();
    await screen.findByText("Incident closed.");
    const review = request.mock.calls.find(([url]) => String(url).endsWith("/review"));
    expect(JSON.parse(String(review?.[1]?.body)).action).toBe("resolve");
  });

  it("keeps internal, unknown, and manager-only routes outside other roles", () => {
    expect(allowed("manager", "GET", "twin/activity")).toBe(true);
    expect(allowed("resident", "GET", "twin/activity")).toBe(false);
    expect(allowed("manager", "POST", "work-orders/" + incidentId + "/assign")).toBe(true);
    expect(allowed("manager", "DELETE", "facility/zones/" + incidentId)).toBe(true);
    expect(allowed("technician", "DELETE", "facility/zones/" + incidentId)).toBe(false);
    expect(allowed("manager", "DELETE", "facility/zones/not-a-uuid")).toBe(false);
    expect(allowed("resident", "DELETE", "auth/me")).toBe(true);
    expect(allowed("technician", "POST", "work-orders/" + incidentId + "/assign")).toBe(false);
    expect(allowed("guard", "GET", "reports/mine")).toBe(true);
    expect(allowed("technician", "GET", "reports/mine")).toBe(false);
    expect(allowed("manager", "GET", "twin/stream")).toBe(true);
    expect(allowed("manager", "POST", "sla/sweep")).toBe(false);
    expect(allowed("technician", "POST", "incidents/" + incidentId + "/review")).toBe(false);
    expect(allowed("resident", "GET", "incidents/" + incidentId + "/traces")).toBe(false);
    expect(allowed("resident", "GET", "incidents/" + incidentId + "/progress")).toBe(true);
    expect(allowed("technician", "GET", "work-orders/" + incidentId + "/thumbnail")).toBe(true);
    expect(allowed("resident", "GET", "work-orders/" + incidentId + "/thumbnail")).toBe(false);
    expect(allowed("technician", "POST", "work-orders/" + incidentId + "/simulate-sla-breach")).toBe(false);
    expect(allowed("technician", "POST", "work-orders/" + incidentId + "/complete-work")).toBe(true);
    expect(allowed("manager", "POST", "work-orders/" + incidentId + "/complete-work")).toBe(false);
    expect(allowed("guard", "POST", "reports")).toBe(true);
    expect(allowed("manager", "GET", "../health")).toBe(false);
  });
});
