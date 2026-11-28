# Stage 1 — Understand SiteTwin

SiteTwin is a software-defined facility operations copilot for residential apartments and campuses. The solo, open-source challenge ends on **December 22, 2026**.

## Problem statement

Residents and guards report building faults through WhatsApp photos and basic ticket forms. A blurry image can hide the severity, a room name can be ambiguous, and useful clues such as a motor's unusual sound may never reach the facility manager. The manager spends time asking for better evidence, finding the right site safety procedure, and deciding whom to send. A technician can arrive without the right spare, while a critical incident can sit unacknowledged until its service-level agreement (SLA) deadline passes.

SiteTwin should turn a phone report into a triage decision the manager can verify and a work order the technician can act on. It should keep the incident visible by location and automatically escalate an unacknowledged critical incident at its configured deadline.

## Where existing tools fall short

| Tool | Documented capabilities | Gap for this workflow |
| --- | --- | --- |
| MyGate Helpdesk | Residents can attach photos and choose a unit or common area. The admin helpdesk supports assignment rules, escalations, and SLA reporting. | The documented flow begins with a reporter-selected category and ticket details. SiteTwin needs to turn phone evidence into a priority, a cited site SOP, and a parts shortlist before dispatch. [Resident Helpdesk](https://mygate.com/helpdesks/) · [Admin Helpdesk](https://mygate.com/society-erp/helpdesk/) |
| Jira Service Management | Request forms, queues, a knowledge base, automation, SLA goals, and asset tracking are available. Atlassian also documents AI-assisted support and request categorization. | These are building blocks. A site would still need a custom workflow that combines camera, acoustic, and location evidence, retrieves the applicable facility SOP, and updates a live floor plan during dispatch. [Atlassian feature guide](https://support.atlassian.com/jira-service-management-cloud/docs/get-to-know-the-main-jira-service-management-features/) · [Atlassian ITSM capabilities](https://www.atlassian.com/software/jira/service-management/features/itsm) |
| Google Forms | Forms collect structured responses and file uploads, offer response notifications, and can link responses to Sheets. File uploads require respondents to sign in. | The form collects the report. Evidence-based triage, SOP lookup, technician assignment, and SLA tracking require a separate workflow. [Response management](https://support.google.com/docs/answer/139706?hl=en) · [File uploads](https://support.google.com/docs/answer/15473134?hl=en) |

## Target users

| User | What they need |
| --- | --- |
| Resident or guard | Report what they observe from a smartphone browser, select the affected building, floor, and zone, and get a reference they can use to follow up. |
| Facility manager | See evidence, urgency, uncertainties, the cited site SOP, the proposed assignee, and the acknowledgement deadline in one place. Correct the priority or routing when needed. |
| Technician | Get a work order with the zone, the suspected fault, a link to the applicable SOP, and any likely spares or on-site checks needed to confirm the part. Acknowledge the work and update its status. |

## Fault domains

| Domain | Representative reports | What the work order should establish |
| --- | --- | --- |
| Electrical and motor | Repeated breaker trips, a pump motor that hums without starting, smoke at a motor enclosure. | Suspected equipment, urgency, electrical technician routing, and any spare that can be supported by the asset record or SOP. |
| Plumbing | A leaking pipe joint, an overflowing tank, or water spreading toward occupied or electrical areas. | Source or affected zone, severity, plumbing technician routing, and likely fittings or seals where the evidence supports them. |
| HVAC and AC | An AC unit failing to cool, abnormal fan noise, or smoke from an air-handling unit. | Affected unit or area, urgency, HVAC technician routing, and a model-specific part check where applicable. |
| Civil and safety | A blocked exit, a loose overhead fixture, or ceiling material falling into a walkway. | Exposure to occupants, affected zone, urgency, and the team responsible for inspection or clearance. |

## Challenge scope

- A smartphone progressive web app (PWA) uses the phone as a sensor with no additional hardware. The planned signal emphasis is **70% vision photo, 20% three-second acoustic profile captured via the Web Audio API, and 10% GPS plus a building/floor/zone tag**. These percentages describe the intended emphasis. The tag anchors the indoor location, and the report can proceed when microphone or GPS permission is declined.
- A PydanticAI backend uses retrieval-augmented generation (RAG) over site standard operating procedures (SOPs) stored in PostgreSQL with pgvector. It returns a structured domain, priority, rationale, SOP citation, and parts recommendation or an explicit need for on-site verification.
- A standalone FastMCP server exposes `search_facility_sops`, `create_work_order`, `assign_technician`, `update_digital_twin`, and `escalate_sla`. Work orders can be routed when the evidence supports them. Ambiguous reports go to the manager for review, and suspected P1 hazards are surfaced promptly for human action.
- The live 2D SVG digital twin shows the state of each affected zone. An in-app `agent_traces` drawer shows SOP retrieval, tool calls, and outcomes for the incident. A scheduled backend job escalates an unacknowledged P1 without an active browser session.

## Strict non-goals

- No 3D WebGL. The digital twin is a 2D SVG floor plan.
- No paid IoT hardware. Reporting uses existing smartphones and browser APIs.
- No fake or cached-only demos. Seeded maps, SOPs, rosters, and test inputs can support a demo. Fresh reports must run through the live backend, produce real tool calls, and change persisted state.
- No automated equipment control or emergency response. People remain responsible for on-site verification, safety decisions, and repairs.

## Measurable success criteria

These are proposed acceptance targets for the challenge. Use 12 scripted, independently labeled reports, three per domain, including four clear P1 examples and eight non-P1 cases. Label the expected domain, priority, and applicable SOP before running the evaluation. Use staged or fixture evidence for hazardous scenarios.

| Measure | Pass condition |
| --- | --- |
| Smartphone intake | On Android Chrome and iOS Safari, complete one newly captured report per browser with a photo, a three-second acoustic profile, GPS, and a zone tag. Complete one more report per browser with microphone and GPS permissions denied using the zone tag. Persist all four reports. |
| Triage speed and accuracy | From accepted submission to saved triage result, median latency is at most 30 seconds across the 12 labeled reports. At least 10 of 12 match the expected domain and priority. All four clear P1 cases surface as P1, and at most one of the eight non-P1 cases is labeled P1. |
| SOP and dispatch | For at least 10 of the 12 cases, the cited SOP section matches the pre-labeled procedure. On one supported case per domain, a persisted work order includes the expected zone and technician trade, an acknowledgement deadline, and a supported parts shortlist or an explicit need for verification. Two additional ambiguous or unsupported cases route to manager review with no speculative part identifier. |
| Live twin and trace | For the four dispatch cases, a manager session already viewing the twin shows the correct zone state within five seconds of the persisted update, without a refresh. The `agent_traces` drawer shows the corresponding SOP lookup, work-order creation, assignment, and twin update by incident ID. |
| Scheduled P1 escalation | Leave one P1 unacknowledged and acknowledge a second before the configured deadline. With all browser sessions closed, the scheduler calls `escalate_sla` and records one manager-visible escalation within 60 seconds after the first deadline. A subsequent run creates zero duplicates, and the acknowledged case creates zero escalations. |
| Live demo | Submit a previously unused report from a phone, observe a fresh agent run and persisted work order, and reopen the app to verify the same incident state and trace. Demonstrate successful calls to all five FastMCP tools across the report and escalation flows. |
