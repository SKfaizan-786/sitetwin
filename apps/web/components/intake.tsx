"use client";

import { SelectField } from "./ui/select-field";

import Link from "next/link";
import { ArrowRight, Camera, LocateFixed, Mic, Send, UploadCloud, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { AcousticSignature } from "./orders";
import { Button } from "./ui/button";
import { acousticFeatures, captureAudio, captureGps, type AcousticCapture } from "@/lib/audio";
import { api, confirmZone, submitReport } from "@/lib/api";
import type { AcousticProfile, Danger, GPS, Report, TriageProgress, Zone, ZoneTag } from "@/lib/contracts";
import { floorLabels, zoneSeeds } from "@/lib/zones";
import { TriageStepper } from "./triage-progress";

const samples = [
  {name: "Electrical", slug: "electrical", zoneIndex: 0, frequency: 125},
  {name: "Plumbing", slug: "plumbing", zoneIndex: 6, frequency: 740},
  {name: "HVAC", slug: "hvac", zoneIndex: 3, frequency: 310},
  {name: "Civil", slug: "civil", zoneIndex: 1, frequency: 165},
];

type ReportLocation = Pick<Zone, "id" | "label" | keyof ZoneTag>;

export function reportData(tag: ZoneTag, incident: string, options: {
  note?: string; photo?: File | null; acoustic?: AcousticProfile; gps?: GPS | null; danger?: Danger | "";
  retake?: string;
}) {
  const data = new FormData();
  data.set("building_code", tag.building_code);
  data.set("floor_code", tag.floor_code);
  data.set("zone_code", tag.zone_code);
  data.set("incident_id", incident);
  if (options.photo) data.set("photo", options.photo);
  if (options.acoustic) data.set("acoustic_profile", JSON.stringify(options.acoustic));
  if (options.note?.trim()) data.set("reporter_note",options.note.trim());
  if (options.gps) data.set("gps", JSON.stringify(options.gps));
  if (options.danger) data.set("immediate_danger", options.danger);
  if (options.retake) data.set("submission_id", options.retake);
  return data;
}

export function Intake({demo = true, onConfigure, onViewTwin}: {
  demo?: boolean; onConfigure?: () => void; onViewTwin?:(incident:string,zone:string)=>void;
}) {
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [tenantZones, setTenantZones] = useState<ReportLocation[] | null>(null);
  const [building, setBuilding] = useState(demo ? "demo" : "");
  const [floor, setFloor] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [note,setNote]=useState("");
  const [danger, setDanger] = useState<Danger | "">("");
  const [gps, setGps] = useState<GPS | null>(null);
  const [gpsMessage, setGpsMessage] = useState("");
  const [audio, setAudio] = useState<AcousticCapture | null>(null);
  const [audioMessage, setAudioMessage] = useState("");
  const [wave, setWave] = useState<number[]>([]);
  const [remaining, setRemaining] = useState(3);
  const [recording, setRecording] = useState(false);
  const [locating, setLocating] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Report | null>(null);
  const [retake, setRetake] = useState(false);
  const [watch, setWatch] = useState<{id: string; minRevision: number} | null>(null);
  const [progress, setProgress] = useState<TriageProgress | null>(null);
  const request = useRef<FormData | null>(null);
  const capture = useRef<AbortController | null>(null);
  const gpsAttempt = useRef(0);
  const sending = useRef(false);
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const zones = demo ? zoneSeeds : tenantZones ?? [];
  const noZones = !demo && tenantZones?.length === 0;
  const zone = zones.find(({id}) => id === zoneId);
  const buildings = [...new Set(zones.map(({building_code}) => building_code))];
  const floors = demo ? ["B", "G", "1", "2", "3", "T"] :
    [...new Set(zones.filter((entry) => entry.building_code === building).map(({floor_code}) => floor_code))];

  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    void api<ReportLocation[]>("facility/locations", {signal: controller.signal})
      .then(setTenantZones)
      .catch(() => { if (!controller.signal.aborted) setError("Could not load facility zones."); });
    return () => controller.abort();
  }, [demo]);

  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url); // eslint-disable-line react-hooks/set-state-in-effect
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  useEffect(() => () => capture.current?.abort(), []);
  useEffect(() => {
    if (!watch) return;
    const {id, minRevision} = watch;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await api<TriageProgress>("incidents/" + id + "/progress", {signal: controller.signal});
        if (controller.signal.aborted) return;
        if (next.report.evidence_revision >= minRevision) {
          setProgress(next);
          setResult((current) => current?.incident_id === id && !sending.current ? next.report : current);
          if (next.finished) return;
        }
      } catch {
        // The incident might not exist yet while the image is uploading.
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 750);
    }
    timer = setTimeout(poll, 250);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [watch]);

  const sampleAudio = useRef(false);
  function clearSampleAudio() {
    if (!sampleAudio.current) return;
    sampleAudio.current = false;
    setAudio(null);
    setAudioMessage("");
    setWave([]);
    setRemaining(3);
  }

  const previousLocation = useRef<{building:string; floor:string; zoneId:string} | null>(null);
  function restoreSampleLocation() {
    const previous = previousLocation.current;
    if (!previous) return;
    setBuilding(previous.building);
    setFloor(previous.floor);
    setZoneId(previous.zoneId);
    previousLocation.current = null;
  }

  function changePhoto(file?: File, fromSample = false) {
    if (!file) return;
    if (camera.current) camera.current.value = "";
    if (upload.current) upload.current.value = "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError("Choose a JPEG, PNG, or WebP image.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("Choose an image up to 5 MiB.");
      return;
    }
    request.current = null;
    clearSampleAudio();
    if (!fromSample) restoreSampleLocation();
    setPhoto(file);
    setError("");
  }

  async function microphone() {
    if (recording) return;
    request.current = null;
    sampleAudio.current = false;
    setWave([]); setRemaining(3); setRecording(true); setAudio(null); setAudioMessage("");
    const controller = new AbortController();
    capture.current = controller;
    const sample = await captureAudio((points, seconds) => { setWave(points); setRemaining(seconds); }, controller.signal);
    if (controller.signal.aborted) return;
    setRecording(false);
    setAudio(sample);
    setAudioMessage(sample ? "Acoustic profile captured" : "Microphone unavailable. You can continue without audio.");
  }

  async function location() {
    const attempt = ++gpsAttempt.current;
    request.current = null;
    setLocating(true);
    const position = await captureGps();
    if (attempt !== gpsAttempt.current) return;
    setGps(position ? {lat:position.lat,lng:position.lng} : null);
    setGpsMessage(position ? "GPS signal captured ("+(Number.isFinite(position.accuracy) ? "±"+Math.ceil(position.accuracy)+" m · " : "")+"coordinates kept private)" : "Location unavailable. Use the building, floor, and zone below.");
    setLocating(false);
  }

  async function loadSample(sample: (typeof samples)[number]) {
    const target = demo ? zoneSeeds[sample.zoneIndex] : zone ?? zones[0];
    if (!target) return;
    setLoadingSample(true);
    setError("");
    try {
      const response = await fetch("/samples/" + sample.slug + ".jpg");
      if (!response.ok) throw new Error("The sample image is unavailable.");
      changePhoto(new File([await response.blob()], sample.slug + ".jpg", {type: "image/jpeg"}), true);
      const rate = 16000;
      const tone = Float32Array.from({length: rate * 3}, (_, i) =>
        .14 * Math.sin(2 * Math.PI * sample.frequency * i / rate));
      setAudio(acousticFeatures(tone, rate));
      sampleAudio.current = true;
      setAudioMessage("Synthetic acoustic profile loaded");
      setGps(null);
      setGpsMessage("");
      setWave([]);
      setDanger("");
      previousLocation.current ??= {building, floor, zoneId};
      setBuilding(target.building_code);
      setFloor(target.floor_code);
      setZoneId(target.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The sample case could not be loaded.");
    } finally { setLoadingSample(false); }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    if (!zone) { setError("Select a building, floor, and zone."); return; }
    if (!photo && !danger && !request.current) { setError("Add a photo or select an immediate hazard."); return; }
    sending.current = true; setBusy(true); setError("");
    try {
      request.current ??= reportData(zone, retake && result ? result.incident_id : crypto.randomUUID(), {
        photo, acoustic: audio?.profile, gps, danger, note, retake: retake ? crypto.randomUUID() : undefined,
      });
      const id = String(request.current.get("incident_id"));
      setProgress(null);
      setWatch({id, minRevision: retake && result ? result.evidence_revision + 1 : result?.evidence_revision ?? 0});
      const accepted = await submitReport(request.current);
      setResult(accepted);
      setRetake(false);
    } catch (err) {
      setWatch(null); setProgress(null);
      setError(err instanceof Error ? err.message : "Could not submit the report.");
    } finally { setBusy(false); sending.current = false; }
  }

  async function confirm() {
    if (!result || !zone || sending.current) return;
    sending.current = true; setBusy(true); setError("");
    try { setResult(await confirmZone(result.incident_id, zone)); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not confirm the zone."); }
    finally { setBusy(false); sending.current = false; }
  }

  function newCapture(isRetake: boolean) {
    previousLocation.current = null;
    request.current = null;
    setWatch(null); setProgress(null);
    clearSampleAudio();
    setPhoto(null); setPreview(""); setError(""); setRetake(isRetake);
    if (!isRetake) { setNote(""); setResult(null); setGps(null); setGpsMessage(""); setAudio(null); setAudioMessage(""); setWave([]); setRemaining(3); setDanger(""); setFloor(""); setZoneId(""); }
  }

  if (busy && (!result || retake)) return <TriageStepper progress={progress}/>;

  if (result && !retake) return <section className="panel intake-form">
    <h2>Report received</h2>
    <p className="muted">Incident <span className="mono">{"WO-"+result.incident_id.slice(0,8).toUpperCase()}</span></p>
    <p>{result.priority && <strong>{result.priority} · </strong>}{result.status.replaceAll("_", " ")}{result.reason ? " · " + result.reason.replaceAll("_", " ") : ""}</p>
    <TriageStepper progress={progress} reason={result.reason} needsReview={result.status==="needs_review"} issued={result.branch==="work_order" && result.status==="assigned"}/>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="button-row">
      {result.zone_confirmation_required && (result.reason === "zone_confirmation_required" ||
        (result.priority === "P1" && result.branch === "manager_review" && (result.status === "open" || result.status === "acknowledged"))) &&
        <Button disabled={busy} onClick={confirm}>Confirm zone</Button>}
      {result.status === "needs_retake" && <Button onClick={() => newCapture(true)}>Retake photo</Button>}
      {result.status === "reported" && <form onSubmit={send}><Button type="submit" disabled={busy}>Refresh report status</Button></form>}
      {onViewTwin && <Button disabled={busy} onClick={()=>onViewTwin(result.incident_id,zoneId)}>View on Digital Twin <ArrowRight size={16}/></Button>}
      <Button variant="outline" disabled={busy} onClick={() => newCapture(false)}>Start new report</Button>
    </div>
  </section>;

  return <form className="intake-grid" noValidate onSubmit={send}>
    {noZones && <div className="zone-callout">
      <p role="status">{onConfigure ? "Configure at least one zone in Facility Setup before submitting an incident"
        : "Ask your facility manager to configure a zone before submitting an incident."}</p>
      {onConfigure && <Link className="button button-outline" href="/setup" onNavigate={event => {
        event.preventDefault();
        onConfigure();
      }}>Open Facility Setup <ArrowRight size={16} aria-hidden="true"/></Link>}
    </div>}
    {(busy || progress) && <TriageStepper progress={progress}/>}
    <fieldset disabled={busy || loadingSample} className="panel intake-form">
      <h2>{retake ? "Replace photo" : "Site evidence"}</h2>
      <p className="muted">Capture the affected equipment or area.</p>
      <div className="upload-target">
        {photo ? <>
          {/* eslint-disable-next-line @next/next/no-img-element -- temporary local blob */}
          {preview && <img src={preview} alt="Selected evidence" />}
          <Button variant="outline" onClick={() => {clearSampleAudio(); restoreSampleLocation(); setPhoto(null); setPreview(""); request.current = null;}}><X size={15} />Remove photo</Button>
        </> : <>
          <UploadCloud size={34} /><strong>Add a photo</strong><small>JPEG, PNG, or WebP · up to 5 MiB</small>
          <div className="button-row"><Button onClick={() => camera.current?.click()}><Camera size={17} />Take photo</Button>
            <Button variant="outline" onClick={() => upload.current?.click()}>Upload file</Button></div>
        </>}
        <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" ref={camera}
          hidden aria-label="Rear camera" onChange={(e) => changePhoto(e.target.files?.[0])}/>
        <input type="file" accept="image/jpeg,image/png,image/webp" ref={upload}
          hidden aria-label="Upload evidence file" onChange={(e) => changePhoto(e.target.files?.[0])}/>
      </div>
      {!retake && <details className="samples">
        <summary>Test with sample sensor data</summary>
        <div className="button-row">{samples.map((sample) => <Button key={sample.slug} variant="outline"
          disabled={!zones.length || recording || locating} onClick={() => loadSample(sample)}>{sample.name}</Button>)}</div>
      </details>}
      <div className="sensor">
        <div className="row"><h3><Mic size={17}/> Acoustic capture</h3><Button variant={audio ? "ghost" : "outline"} className={recording ? "sensor-recording" : undefined} disabled={recording} onClick={microphone}>
          {recording ? <><i aria-hidden="true"/>{wave.length ? "Recording "+remaining.toFixed(1)+"s…" : "Opening mic…"}</> : audio ? "Re-record" : "Record 3 seconds"}
        </Button></div>
        <div className="sensor-screen" data-state={recording ? "recording" : audio ? "captured" : "idle"}>
          {Array.from({length:32},(_,index)=>{
            const strength=recording ? wave[index] ?? 0 : audio?.displayBars[index] ?? (.12+.64*Math.sin(Math.PI*index/31)**2);
            return <i key={index} aria-hidden="true" data-peak={recording && strength>.85} style={{height:Math.max(6,strength*100)+"%"}}/>;
          })}
          {!recording && !audio && <span className="sensor-ready">Ready · 3.0s ambient sample</span>}
        </div>
        {audio && <span className="sensor-telemetry">Peak: {audio.peakDb.toFixed(1)} dBFS · {audio.profile.pattern==="quiet" ? "Quiet" :
          ["Low","Mid","High"][audio.bands.indexOf(Math.max(...audio.bands))]+"-Band "+(audio.profile.pattern==="steady" ? "Hum" : audio.pattern)}</span>}
        {recording && <Button variant="ghost" onClick={() => {
          capture.current?.abort(); setRecording(false); setAudioMessage("Microphone skipped.");
        }}>Skip microphone</Button>}
        <small role="status" className="text-xs text-stone-500">{audioMessage || "Optional · Extracts dB & frequency features only (no raw audio stored)"}</small>
        {audio && <AcousticSignature profile={audio.profile}/>}
      </div>
    </fieldset>
    <fieldset disabled={busy || loadingSample} className="panel intake-form">
      <h2>Location</h2><p className="muted">Select the indoor location of the fault.</p>
      <label>Building<SelectField label="Building" required value={building} disabled={retake} onValueChange={(value) => {
        previousLocation.current = null; setBuilding(value); setFloor(""); setZoneId(""); request.current = null;
      }}>
        {!demo && <option value="">Select building or block</option>}
        {buildings.map((code) => <option key={code} value={code}>{demo ? "Demo Building" : code}</option>)}
      </SelectField></label>
      <label>Floor<SelectField label="Floor" required value={floor} disabled={retake || !building} onValueChange={(value) => {previousLocation.current = null; setFloor(value); setZoneId(""); request.current = null;}}>
        <option value="">Select floor</option>{floors.map((code) => <option key={code} value={code}>{demo ? floorLabels[code] : code}</option>)}
      </SelectField></label>
      <label>Zone<SelectField label="Zone" required value={zoneId} disabled={retake || !floor} onValueChange={(value) => {previousLocation.current = null; setZoneId(value); request.current = null;}}>
        <option value="">Select zone</option>{zones.filter((entry) => entry.building_code === building && entry.floor_code === floor).map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
      </SelectField></label>
      {demo && <><Button variant="outline" disabled={locating} onClick={location}><LocateFixed size={16}/>{locating ? "Locating…" : "Use device location"}</Button>
      {locating && <Button variant="ghost" onClick={() => {
        gpsAttempt.current++; setLocating(false); setGps(null); setGpsMessage("Location skipped. Use the indoor tag.");
      }}>Skip location</Button>}
      <small role="status">{gpsMessage || "Optional · corroborates the indoor tag"}</small></>}
      {!demo && <small className="muted">GPS corroboration is optional. Without building coordinates, your selected building, floor, and zone identify the location.</small>}
      <label>Immediate hazard<SelectField label="Immediate hazard" value={danger} onValueChange={(value) => {setDanger(value as Danger | ""); request.current = null;}}>
        <option value="">None observed</option><option value="smoke_at_motor">Smoke at motor</option>
        <option value="smoke_at_air_handler">Smoke at air handler</option>
        <option value="flooding_near_electrical">Flooding near electrical equipment</option>
        <option value="falling_material">Falling material</option>
      </SelectField></label>
      {error && <p role="alert" className="error">{error}</p>}
      <label>Field note <input className="field-note" type="text" maxLength={200} value={note}
        placeholder="Optional: describe what you see or hear" onChange={event=>{setNote(event.target.value);request.current=null;}}/></label>
      <Button type="submit" disabled={busy || recording || locating || zones.length === 0}><Send size={17}/>{busy ? "Submitting…" : "Submit report"}</Button>
    </fieldset>
  </form>;
}
