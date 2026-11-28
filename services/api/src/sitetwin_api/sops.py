import re
from dataclasses import dataclass
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

from sitetwin_api.models import DOMAINS

PROCEDURE = re.compile(
    r'^<a id="(?P<anchor>[a-z0-9-]+)"></a>\n## (?P<citation>SOP-[A-Z]+-\d+) — .+$',
    re.MULTILINE,
)
REQUIRED_FIELDS = ("P1", "P2", "P3", "Safety", "Trade", "Verification", "Common spares")


@dataclass(frozen=True)
class SopSection:
    id: UUID
    sop_key: str
    version: str
    domain: str
    source_path: str
    section_anchor: str
    citation_id: str
    body: str


def parse_pack(path: Path) -> list[SopSection]:
    document = path.read_text(encoding="utf-8")
    headings = list(PROCEDURE.finditer(document))
    if not headings or len(re.findall(r"^## ", document, re.MULTILINE)) != len(
        headings
    ):
        raise ValueError(
            f"{path.name}: each procedure requires an anchor and citation ID"
        )

    header = document[: headings[0].start()]
    metadata = {}
    for field in ("SOP key", "Version", "Domain"):
        match = re.search(rf"^{field}: `([a-z0-9_.-]+)`$", header, re.MULTILINE)
        if not match:
            raise ValueError(f"{path.name}: missing {field}")
        metadata[field] = match[1]
    domain = metadata["Domain"]
    if domain not in DOMAINS or not re.search(r"^Provenance: .+", header, re.MULTILINE):
        raise ValueError(f"{path.name}: invalid domain or missing provenance")

    sections = []
    for index, heading in enumerate(headings):
        end = (
            headings[index + 1].start() if index + 1 < len(headings) else len(document)
        )
        body = document[heading.start() : end].split("\n", 1)[1].strip()
        anchor, citation = heading["anchor"], heading["citation"]
        if len(body) > 2000 or any(
            not re.search(rf"^- {field}: \S", body, re.MULTILINE)
            for field in REQUIRED_FIELDS
        ):
            raise ValueError(f"{path.name}: invalid or oversized procedure {citation}")
        if f"- Trade: `{domain}`" not in body.splitlines():
            raise ValueError(f"{path.name}: trade must match pack domain")
        key, version = metadata["SOP key"], metadata["Version"]
        sections.append(
            SopSection(
                uuid5(NAMESPACE_URL, f"sitetwin/sop/{key}/{version}/{anchor}/0"),
                key,
                version,
                domain,
                f"data/sops/{path.name}",
                anchor,
                citation,
                body,
            )
        )
    return sections


def load_sections(root: Path) -> list[SopSection]:
    sections = []
    keys = set()
    citations = set()
    for path in sorted(root.glob("*.md")):
        pack = parse_pack(path)
        key = pack[0].sop_key
        if key in keys:
            raise ValueError(f"Duplicate SOP key: {key}")
        keys.add(key)
        anchors = set()
        for section in pack:
            if section.citation_id in citations or section.section_anchor in anchors:
                raise ValueError(f"Duplicate citation or anchor: {section.citation_id}")
            citations.add(section.citation_id)
            anchors.add(section.section_anchor)
        sections.extend(pack)
    if not sections:
        raise ValueError(f"No SOP packs found in {root}")
    return sections
