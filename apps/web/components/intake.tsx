"use client";

import { SelectField } from "./ui/select-field";

import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Camera, CheckCircle2, LocateFixed, MapPin, MessageSquare, Mic, Play, Send, ShieldAlert, Upload, X, type LucideIcon } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref, type FormEvent } from "react";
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

export type IntakeHandle = {
  startNew: () => void;
  loadSample: (slug: string) => void;
};

export function SampleFaultRow({disabled, onSelect}: {disabled: boolean; onSelect: (slug: string) => void}) {
  return <div className="demo-sample-row">
    <span>Try a sample fault</span>
    <div className="sample-chips">{samples.map(sample => <button type="button" key={sample.slug}
      disabled={disabled} onClick={() => onSelect(sample.slug)}>{sample.name}</button>)}</div>
  </div>;
}

const hazards = {
  smoke_at_motor: "Smoke at motor",
  smoke_at_air_handler: "Smoke at air handler",
  flooding_near_electrical: "Flooding near electrical equipment",
  falling_material: "Falling material",
} satisfies Record<Danger, string>;

function SectionHeading({icon: Icon, title, required = false}: {icon: LucideIcon; title: string; required?: boolean}) {
  return <header className="report-section-heading">
    <h2><Icon size={18} aria-hidden="true"/>{title}</h2>
    <span>{required ? "Required" : "Optional"}</span>
  </header>;
}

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

export function Intake({ref, demo = true, onViewReports, onConfigure, onViewTwin, onSubmitted, onSampleStateChange}: {
  ref?: Ref<IntakeHandle>; onViewReports?:()=>void;
  demo?: boolean; onConfigure?: () => void; onViewTwin?:(incident:string,zone:string)=>void;
  onSubmitted?: (incident: string, zone: string) => void;
  onSampleStateChange?: (state: {visible: boolean; disabled: boolean}) => void;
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
  const [isSampleAudio, setIsSampleAudio] = useState(false);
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
  const activeBuilding = building || (buildings.length === 1 ? buildings[0] : "");
  const floors = demo ? ["B", "G", "1", "2", "3", "T"] :
    [...new Set(zones.filter((entry) => entry.building_code === activeBuilding).map(({floor_code}) => floor_code))];

  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    void api<ReportLocation[]>("facility/locations", {signal: controller.signal})
      .then((loaded) => {
        setTenantZones(loaded);
        const uniqueBuildings = [...new Set(loaded.map(({building_code}) => building_code))];
        if (uniqueBuildings.length === 1) setBuilding(uniqueBuildings[0]);
      })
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
    setIsSampleAudio(false);
    setAudio(null);
    setAudioMessage("");
    setWave([]);
    setRemaining(3);
  }

  function removeAudio() {
    request.current = null;
    sampleAudio.current = false;
    setIsSampleAudio(false);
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
    setIsSampleAudio(false);
    setWave([]); setRemaining(3); setRecording(true); setAudio(null); setAudioMessage("");
    const controller = new AbortController();
    capture.current = controller;
    const sample = await captureAudio((points, seconds) => { setWave(points); setRemaining(seconds); }, controller.signal);
    if (controller.signal.aborted) return;
    setRecording(false);
    setAudio(sample);
    setAudioMessage(sample ? "" : "Microphone unavailable. You can continue without audio.");
  }

  async function location() {
    const attempt = ++gpsAttempt.current;
    request.current = null;
    setLocating(true);
    const position = await captureGps();
    if (attempt !== gpsAttempt.current) return;
    setGps(position ? {lat:position.lat,lng:position.lng} : null);
    setGpsMessage(position ? "GPS signal captured ("+(Number.isFinite(position.accuracy) ? "±"+Math.ceil(position.accuracy)+" m · " : "")+"coordinates kept private)" : "Location unavailable. Select the indoor location.");
    setLocating(false);
  }

  async function loadSample(sample: (typeof samples)[number]) {
    if (!demo) return;
    const target = zoneSeeds[sample.zoneIndex];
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
      setIsSampleAudio(true);
      setAudioMessage("");
      setGps(null);
      setGpsMessage("");
      setWave([]);
      setDanger("");
      previousLocation.current ??= {building: activeBuilding, floor, zoneId};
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
      onSubmitted?.(accepted.incident_id, zone.id);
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
    if (!isRetake) { setNote(""); setResult(null); setGps(null); setGpsMessage(""); setIsSampleAudio(false); setAudio(null); setAudioMessage(""); setWave([]); setRemaining(3); setDanger(""); setFloor(""); setZoneId(""); }
  }

  const samplesVisible = demo && !retake && !busy && !(result && !retake);
  const samplesDisabled = !zones.length || loadingSample || recording || locating || busy;
  useEffect(() => {
    onSampleStateChange?.({visible: samplesVisible, disabled: samplesDisabled});
  }, [onSampleStateChange, samplesVisible, samplesDisabled]);

  // Returning from My Reports should preserve an unfinished draft.
  useImperativeHandle(ref, () => ({
    startNew() { if (result && !busy && !retake) newCapture(false); },
    loadSample(slug: string) {
      const match = samples.find(item => item.slug === slug);
      if (match && !busy && !loadingSample && !recording && !locating && !retake && !(result && !retake)) {
        void loadSample(match);
      }
    },
  }));

  if (busy && (!result || retake)) return <TriageStepper progress={progress}/>;

  if (result && !retake) return <section className="panel intake-form">
    <h2>Report received</h2>
    <p className="muted">Incident <span className="mono">{"WO-"+result.incident_id.slice(0,8).toUpperCase()}</span></p>
    {result.status !== "needs_review" && <p>{result.priority && <strong>{result.priority} · </strong>}{result.status.replaceAll("_", " ")}{result.reason ? " · " + result.reason.replaceAll("_", " ") : ""}</p>}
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
      {onViewReports && <Button disabled={busy} onClick={onViewReports}>My Reports <ArrowRight size={16}/></Button>}
    </div>
  </section>;

  const missingEvidence = !zone || (!photo && !danger);
  const submitButton = <Button type="submit" disabled={busy || loadingSample || recording || locating || missingEvidence} aria-describedby={missingEvidence ? "submit-help" : undefined}>
    <Send size={17}/>Submit report
  </Button>;
  const audioSeconds = audio ? Math.round(audio.profile.duration_seconds) : 3;
  const audioTimestamp = Math.floor(audioSeconds / 60) + ":" + String(audioSeconds % 60).padStart(2, "0");

  return <form className="report-form" noValidate onSubmit={send}>
    {noZones && <div className="zone-callout">
      <p role="status">{onConfigure ? "Configure at least one zone in Facility Setup before submitting an incident"
        : "Ask your facility manager to configure a zone before submitting an incident."}</p>
      {onConfigure && <Link className="button button-outline" href="/setup" onNavigate={event => {
        event.preventDefault();
        onConfigure();
      }}>Open Facility Setup <ArrowRight size={16} aria-hidden="true"/></Link>}
    </div>}
    {(busy || progress) && <TriageStepper progress={progress}/>}
    {demo && !retake && !onSampleStateChange && <aside className="demo-notice">
      <SampleFaultRow disabled={samplesDisabled} onSelect={(slug) => {
        const match = samples.find(item => item.slug === slug);
        if (match) void loadSample(match);
      }}/>
    </aside>}
    <fieldset disabled={busy || loadingSample} className="report-grid">
      <div className="report-col report-evidence-col">
        <section className="report-card report-photo">
          <SectionHeading icon={Camera} title={retake ? "Replace photo" : "Photo"} required={!danger}/>
          {photo ? <div className="report-preview">
            {preview && <Image src={preview} alt="Selected evidence" fill unoptimized/>}
            <Button className="photo-remove" aria-label="Remove photo" onClick={() => {
              clearSampleAudio(); restoreSampleLocation(); setPhoto(null); setPreview(""); request.current = null;
            }}><X size={16}/></Button>
          </div> : <div className="photo-capture">
            <Camera size={28} strokeWidth={1.5} aria-hidden="true"/>
            <Button onClick={() => camera.current?.click()}>Take photo</Button>
            <Button variant="ghost" onClick={() => upload.current?.click()}><Upload size={15}/>Upload file</Button>
            <small>JPEG, PNG or WebP · 5 MiB max</small>
          </div>}
          <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" ref={camera}
            hidden aria-label="Rear camera" onChange={e => changePhoto(e.target.files?.[0])}/>
          <input type="file" accept="image/jpeg,image/png,image/webp" ref={upload}
            hidden aria-label="Upload evidence file" onChange={e => changePhoto(e.target.files?.[0])}/>
        </section>
        <section className="report-card report-audio">
          <SectionHeading icon={Mic} title="Audio"/>
          <div className="audio-overview">
            <Button variant="ghost" className="audio-play" disabled aria-label="Play recording"><Play size={16}/></Button>
            <div className="sensor-screen" data-state={recording ? "recording" : audio ? "captured" : "idle"} aria-hidden="true">
              {Array.from({length: 32}, (_, index) => {
                // Spread each captured band's energy across a group of bars in the small preview.
                const bandPosition = (index + .5) * 3 / 32;
                const strength = recording ? wave[index] ?? 0 : audio
                  ? Math.sqrt(audio.bands[Math.floor(bandPosition)]) * Math.abs(Math.sin(Math.PI * bandPosition))
                  : .15 + .65 * Math.sin(Math.PI * index / 31) ** 2;
                return <i key={index} style={{height: Math.max(24, strength * 100).toFixed(2) + "%"}}/>;
              })}
            </div>
            <small className="audio-duration">{audioTimestamp}</small>
          </div>
          {audio && !recording ? <>
            <p className="audio-status" role="status">
              <CheckCircle2 size={15} aria-hidden="true"/>
              <span>{audio.profile.duration_seconds.toFixed(1)}s {isSampleAudio ? "sample audio" : "audio"} captured · Ready for AI triage</span>
            </p>
            <div className="audio-actions">
              <Button variant="ghost" className="audio-action" onClick={microphone}>
                <Mic size={14} aria-hidden="true"/>Re-record
              </Button>
              <Button variant="ghost" className="audio-action audio-remove" onClick={removeAudio}>
                <X size={14} aria-hidden="true"/>Remove
              </Button>
            </div>
          </> : <>
            <small>{recording ? "Listening…" : "3-second capture"}</small>
            <Button variant="outline" disabled={recording} onClick={microphone}><Mic size={16}/>
              {recording ? (wave.length ? "Recording " + remaining.toFixed(1) + "s…" : "Opening mic…") : "Record 3 seconds"}
            </Button>
            {recording && <Button variant="ghost" onClick={() => {
              capture.current?.abort(); setRecording(false); setAudioMessage("Microphone skipped.");
            }}>Skip microphone</Button>}
            {audioMessage && <small role="status">{audioMessage}</small>}
          </>}
        </section>
        <section className="report-card report-hazard">
          <SectionHeading icon={ShieldAlert} title="Immediate hazard"/>
          <div className="hazard-chips" role="radiogroup" aria-label="Immediate hazard">
            {(["", ...Object.keys(hazards)] as (Danger | "")[]).map(value => <label key={value}>
              <input type="radio" name="immediate_danger" value={value} checked={danger === value}
                onChange={() => { setDanger(value); request.current = null; }}/>
              <span>{value ? hazards[value] : "None observed"}</span>
            </label>)}
          </div>
        </section>
      </div>
      <div className="report-col report-context-col">
        <section className="report-card report-location">
          <SectionHeading icon={MapPin} title="Location" required/>
          <div className="location-fields">
            <label className="location-building">Building<SelectField label="Building" required value={activeBuilding} disabled={retake} onValueChange={(value) => {
              previousLocation.current = null; setBuilding(value); setFloor(""); setZoneId(""); request.current = null;
            }}>
              {!demo && <option value="">Select building or block</option>}
              {buildings.map((code) => <option key={code} value={code}>{demo ? "Demo Building" : code}</option>)}
            </SelectField></label>
            <label>Floor<SelectField label="Floor" required value={floor} disabled={retake || !activeBuilding} onValueChange={(value) => {previousLocation.current = null; setFloor(value); setZoneId(""); request.current = null;}}>
              <option value="">Select floor</option>{floors.map((code) => <option key={code} value={code}>{demo ? floorLabels[code] : code}</option>)}
            </SelectField></label>
            <div className="zone-selector"><label>Zone<SelectField label="Zone" required value={zoneId} disabled={retake || !floor} onValueChange={(value) => {previousLocation.current = null; setZoneId(value); request.current = null;}}>
              <option value="">Select zone</option>{zones.filter((entry) => entry.building_code === activeBuilding && entry.floor_code === floor).map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </SelectField></label>
            {demo && <Button className="gps-button" variant="outline" disabled={locating} onClick={location}
              aria-label="Use device location" title="Use device location" aria-busy={locating}><LocateFixed size={18}/></Button>}
            </div>
            {locating && <Button variant="ghost" onClick={() => {
              gpsAttempt.current++; setLocating(false); setGps(null); setGpsMessage("Location skipped. Use the indoor tag.");
            }}>Skip location</Button>}
            {(locating || gpsMessage) && <small role="status">{locating ? "Locating…" : gpsMessage}</small>}
          </div>
        </section>
        <section className="report-card report-note">
          <SectionHeading icon={MessageSquare} title="Field note"/>
          <textarea aria-label="Field note" className="field-note" rows={2} maxLength={200} value={note}
            placeholder="Describe what you see or hear" onChange={event => {setNote(event.target.value); request.current = null;}}/>
        </section>
      </div>
    </fieldset>
    <div className="sticky-submit">
      {error && <p role="alert" className="error">{error}</p>}
      {missingEvidence && <small id="submit-help">Add a photo, floor and zone to submit.</small>}
      {submitButton}
    </div>
  </form>;
}
