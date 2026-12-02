import {beforeEach,afterEach,expect,it,vi} from "vitest";
import {currentDemo,demoTrades,setRole,tokenFor} from "@/lib/session";

const jar=vi.hoisted(()=>new Map<string,string>());
vi.mock("server-only",()=>({}));
vi.mock("next/headers",()=>({cookies:async()=>({
  get:(name:string)=>jar.has(name)?{value:jar.get(name)}:undefined,
  set:(name:string,value:string)=>jar.set(name,value),
  delete:(name:string)=>jar.delete(name),
})}));
const trades=["Electrical","Plumbing","HVAC","Civil"];
const request=new Request("http://localhost/api/session");
beforeEach(()=>{
  jar.clear();
  vi.stubEnv("WEB_DEMO_ENABLED","true");
  vi.stubEnv("WEB_DEMO_SESSION_SECRET","synthetic-test-key".repeat(3));
  for(const trade of trades) vi.stubEnv("WEB_DEMO_TECHNICIAN_"+trade.toUpperCase()+"_TOKEN","fixture-"+trade);
});
afterEach(()=>vi.unstubAllEnvs());

it("binds each seeded technician credential to the signed demo selection",async()=>{
  expect(demoTrades()).toEqual(trades);
  for(const trade of trades){
    expect(await setRole("technician",request,trade)).toBe(true);
    const demo=await currentDemo();
    expect(demo).toEqual({role:"technician",trade});
    expect(tokenFor(demo!.role,demo!.trade)).toBe("fixture-"+trade);
  }
  jar.set("sitetwin_demo",jar.get("sitetwin_demo")!.replace("Civil","HVAC"));
  expect(await currentDemo()).toBeNull();
});

it("preserves a real account session when a demo trade is requested",async()=>{
  jar.set("sitetwin_session","synthetic-account");
  expect(await setRole("technician",request,"HVAC")).toBe(false);
  expect(jar.get("sitetwin_session")).toBe("synthetic-account");
  expect(jar.has("sitetwin_demo")).toBe(false);
});
