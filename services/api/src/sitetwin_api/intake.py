import base64
import hashlib
import hmac
import json
import math
import unicodedata
from collections.abc import AsyncIterator
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from time import time
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import HTTPException, Request
from PIL import Image, ImageFilter, ImageOps, ImageStat, UnidentifiedImageError
from pydantic import Field, StringConstraints, field_validator, model_validator
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from sitetwin_api.settings import Settings
from sitetwin_contracts.mcp import Contract

MAX_PHOTO_BYTES = 5 * 1024 * 1024
MAX_BASE64_LENGTH = 4 * ((MAX_PHOTO_BYTES + 2) // 3)
MAX_BODY_BYTES = MAX_BASE64_LENGTH + 16 * 1024
MAX_IMAGE_PIXELS = 25_000_000
PHOTO_FORMATS = ("JPEG", "PNG", "WEBP")
Code = Annotated[
    str, StringConstraints(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
]
Danger = Literal[
    "smoke_at_motor",
    "smoke_at_air_handler",
    "flooding_near_electrical",
    "falling_material",
]
GpsStatus = Literal["match", "mismatch", "unavailable"]
PhotoIssue = Literal["missing_photo", "unreadable_photo", "dark_photo", "blurry_photo"]


class AcousticProfile(Contract):
    duration_seconds: float = Field(ge=2.9, le=3.1, strict=True)
    rms_dbfs: float = Field(ge=-120, le=0, strict=True)
    dominant_frequency_hz: float | None = Field(
        default=None, gt=0, le=8000, strict=True
    )
    spectral_centroid_hz: float | None = Field(default=None, gt=0, le=8000, strict=True)
    clipping_ratio: float = Field(ge=0, le=1, strict=True)
    peak_dbfs: float | None = Field(default=None, ge=-120, le=0, strict=True)
    band_energy: (
        tuple[
            Annotated[float, Field(ge=0, le=1, strict=True)],
            Annotated[float, Field(ge=0, le=1, strict=True)],
            Annotated[float, Field(ge=0, le=1, strict=True)],
        ]
        | None
    ) = None
    pattern: Literal["quiet", "steady", "rattling", "hiss"] | None = None

    def captured_features(self) -> dict:
        # Keep the original wire shape, including nullable frequencies, on legacy replay.
        extras = ("peak_dbfs", "band_energy", "pattern")
        return self.model_dump(
            mode="json",
            exclude={name for name in extras if getattr(self, name) is None},
        )


class GPS(Contract):
    lat: float = Field(ge=-90, le=90, strict=True)
    lng: float = Field(ge=-180, le=180, strict=True)


class ZoneTag(Contract):
    building_code: Code
    floor_code: Code
    zone_code: Code


class ReportFields(ZoneTag):
    reporter_note: str | None = Field(default=None, max_length=200)

    @field_validator("reporter_note")
    @classmethod
    def normalize_note(cls, value: str | None) -> str | None:
        if not value:
            return None
        clean = "".join(
            " " if unicodedata.category(c) in {"Cc", "Cf", "Cs"} else c for c in value
        )
        return " ".join(clean.split()) or None

    incident_id: UUID
    submission_id: UUID | None = None
    acoustic_profile: AcousticProfile | None = None
    gps: GPS | None = None
    zone_confirmed: bool = False
    immediate_danger: Danger | None = None

    @model_validator(mode="after")
    def separate_submission_id(self) -> "ReportFields":
        if self.submission_id == self.incident_id:
            raise ValueError("A retake requires a distinct submission_id")
        return self


class JSONReport(ReportFields):
    photo: str | None = Field(
        default=None,
        json_schema_extra={"maxLength": MAX_BASE64_LENGTH},
        description="Base64-encoded JPEG, PNG or WebP bytes.",
    )


class Evidence(Contract):
    reporter_note: str | None = None
    zone: ZoneTag
    acoustic_profile: AcousticProfile | None
    gps_status: GpsStatus
    zone_confirmed: bool
    immediate_danger: Danger | None
    photo_issue: PhotoIssue | None
    photo_key: UUID | None = None


@dataclass(frozen=True)
class PreparedReport:
    fields: ReportFields
    evidence: Evidence
    photo: bytes | None
    request_hash: str


async def bounded_body(request: Request) -> AsyncIterator[bytes]:
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise HTTPException(413, "Report body is too large")
        yield chunk


class ReportFormParser(MultiPartParser):
    # Starlette's parser closes partial files on its own parse errors.
    # Also close them if our stream limit or a disconnect interrupts parsing.
    async def parse(self):
        try:
            return await super().parse()
        except BaseException:
            for file in self._files_to_close_on_error:
                file.close()
            raise


async def parse_report(request: Request) -> tuple[ReportFields, bytes | None]:
    media_type = (
        request.headers.get("content-type", "").partition(";")[0].strip().lower()
    )
    if media_type not in {"application/json", "multipart/form-data"}:
        raise HTTPException(415, "Use application/json or multipart/form-data")
    length = request.headers.get("content-length", "")
    if length.isdecimal() and int(length) > MAX_BODY_BYTES:
        raise HTTPException(413, "Report body is too large")
    try:
        if media_type == "application/json":
            body = b"".join([chunk async for chunk in bounded_body(request)])
            report = JSONReport.model_validate_json(body)
            if report.photo and len(report.photo) > MAX_BASE64_LENGTH:
                raise HTTPException(413, "Photo exceeds 5 MiB")
            photo = (
                base64.b64decode(report.photo, validate=True) if report.photo else None
            )
            fields = ReportFields.model_validate(report.model_dump(exclude={"photo"}))
        else:
            form = await ReportFormParser(
                request.headers,
                bounded_body(request),
                max_files=1,
                max_fields=10,
                max_part_size=8192,
            ).parse()
            try:
                values = dict(form)
                if len(values) != len(form.multi_items()):
                    raise ValueError("Duplicate form field")
                uploaded = values.pop("photo", None)
                if uploaded is not None and not isinstance(uploaded, UploadFile):
                    raise ValueError("Photo must be an uploaded file")
                for key in ("acoustic_profile", "gps"):
                    if key in values:
                        values[key] = json.loads(values[key])
                fields = ReportFields.model_validate(values)
                photo = await uploaded.read(MAX_PHOTO_BYTES + 1) if uploaded else None
            finally:
                await form.close()
    except (ValueError, TypeError, MultiPartException):
        raise HTTPException(422, "Invalid report fields or photo encoding") from None
    if photo and len(photo) > MAX_PHOTO_BYTES:
        raise HTTPException(413, "Photo exceeds 5 MiB")
    return fields, photo


def corroborate(gps: GPS | None, settings: Settings) -> GpsStatus:
    if gps is None or settings.site_latitude is None:
        return "unavailable"
    site_lat, lat = map(math.radians, (settings.site_latitude, gps.lat))
    delta_lng = math.radians(gps.lng - settings.site_longitude)
    haversine = (
        math.sin((lat - site_lat) / 2) ** 2
        + math.cos(site_lat) * math.cos(lat) * math.sin(delta_lng / 2) ** 2
    )
    distance = 12_742_000 * math.asin(min(1, math.sqrt(haversine)))
    return "match" if distance <= settings.site_radius_meters else "mismatch"


def normalize_photo(raw: bytes | None) -> tuple[bytes | None, PhotoIssue | None]:
    if not raw:
        return None, "missing_photo"
    try:
        with Image.open(BytesIO(raw), formats=PHOTO_FORMATS) as opened:
            if opened.width * opened.height > MAX_IMAGE_PIXELS or getattr(
                opened, "is_animated", False
            ):
                return None, "unreadable_photo"
            image = ImageOps.exif_transpose(opened).convert("RGB")
        image.thumbnail((1600, 1600))
        sample = image.convert("L")
        sample.thumbnail((512, 512))
        issue = None
        if min(sample.size) < 64:
            issue = "blurry_photo"
        elif sample.getextrema()[1] < 40:
            issue = "dark_photo"
        else:
            edges = sample.filter(ImageFilter.FIND_EDGES)
            interior = edges.crop((1, 1, edges.width - 1, edges.height - 1))
            if ImageStat.Stat(interior).stddev[0] < 3:
                issue = "blurry_photo"
        output = BytesIO()
        # Clear copied EXIF, including GPS, before retention or provider upload.
        image.info.clear()
        image.save(output, "JPEG", quality=88)
        return output.getvalue(), issue
    except (
        Image.DecompressionBombError,
        UnidentifiedImageError,
        OSError,
        ValueError,
        SyntaxError,
    ):
        return None, "unreadable_photo"


def prepare(
    fields: ReportFields,
    raw: bytes | None,
    settings: Settings,
    *,
    use_demo_geofence: bool = True,
) -> PreparedReport:
    payload = fields.model_dump(mode="json")
    if fields.reporter_note is None:
        payload.pop("reporter_note")  # Preserve request hashes for existing reports.
    if fields.acoustic_profile is not None:
        payload["acoustic_profile"] = fields.acoustic_profile.captured_features()
    payload["photo_sha256"] = hashlib.sha256(raw).hexdigest() if raw else None
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    receipt = hmac.digest(
        settings.session_secret.get_secret_value().encode(), encoded, "sha256"
    )
    photo, issue = normalize_photo(raw)
    evidence = Evidence(
        zone=ZoneTag.model_validate(
            fields.model_dump(include=set(ZoneTag.model_fields))
        ),
        acoustic_profile=fields.acoustic_profile,
        reporter_note=fields.reporter_note,
        gps_status=corroborate(fields.gps, settings)
        if use_demo_geofence
        else "unavailable",
        zone_confirmed=fields.zone_confirmed,
        immediate_danger=fields.immediate_danger,
        photo_issue=issue,
    )
    return PreparedReport(fields, evidence, photo, receipt.hex())


class PhotoStore:
    def __init__(self, root: Path, retention_seconds: int) -> None:
        self.root = root
        self.retention_seconds = retention_seconds

    def put(self, photo: bytes) -> UUID:
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        key = uuid4()
        with (self.root / f"{key}.jpg").open("xb") as file:
            file.write(photo)
        return key

    def get(self, key: UUID | None) -> bytes | None:
        path = self.retained_path(key)
        if path is None:
            return None
        try:
            return path.read_bytes()
        except FileNotFoundError:
            return None

    def retained_path(self, key: UUID | None) -> Path | None:
        if key is None:
            return None
        path = self.root / f"{key}.jpg"
        try:
            return (
                path
                if path.stat().st_mtime >= time() - self.retention_seconds
                else None
            )
        except FileNotFoundError:
            return None

    def expire(self) -> None:
        cutoff = time() - self.retention_seconds
        for path in self.root.glob("*.jpg"):
            try:
                UUID(path.stem)
                if path.stat().st_mtime < cutoff:
                    path.unlink(missing_ok=True)
            except (FileNotFoundError, ValueError):
                continue

    def thumbnail(self, key: UUID) -> bytes | None:
        photo = self.get(key)
        if photo is None:
            return None
        try:
            with Image.open(BytesIO(photo)) as image:
                image.thumbnail((480, 480))
                output = BytesIO()
                image.save(output, "JPEG", quality=78)
                return output.getvalue()
        except OSError:
            return None
