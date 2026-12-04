import json
import os
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from dotenv import load_dotenv
from pydantic import (
    BaseModel,
    Field,
    HttpUrl,
    IPvAnyAddress,
    SecretStr,
    StringConstraints,
    model_validator,
)

from sitetwin_facility_db.models import DEMO_FACILITY_ID

Role = Literal["resident", "guard", "manager", "technician", "internal"]


class Principal(BaseModel):
    role: Role
    subject: Annotated[str, StringConstraints(min_length=1, max_length=120)]
    facility_id: UUID = DEMO_FACILITY_ID
    user_id: UUID | None = None

    @model_validator(mode="after")
    def technician_identity(self) -> "Principal":
        if self.role == "technician":
            UUID(self.subject)
        return self


class Settings(BaseModel):
    mcp_url: str = "http://localhost:8001/mcp"
    mcp_auth_token: SecretStr
    session_secret: SecretStr
    auth_tokens: dict[SecretStr, Principal]
    require_email_verification: bool = False
    email_provider: Literal["auto", "resend", "smtp", "dry_run"] = "auto"
    resend_api_key: SecretStr | None = None
    resend_from_email: str = ""
    smtp_host: str = ""
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_user: str = ""
    smtp_password: SecretStr | None = None
    smtp_from_email: str = ""
    app_base_url: HttpUrl = HttpUrl("http://localhost:3000")
    web_origins: list[str] = ["http://localhost:3000"]
    forwarded_allow_ips: frozenset[IPvAnyAddress] = frozenset()
    upload_dir: Path = Path("./uploads")
    photo_retention_seconds: int = Field(default=86400, ge=60)
    reports_per_ip: int = Field(default=10, ge=1)
    report_rate_window_seconds: int = Field(default=60, ge=1)
    sla_poll_seconds: float = Field(default=15, ge=0)
    enable_demo_sla_simulation: bool = False
    sse_poll_seconds: float = Field(default=1, gt=0, le=5)
    site_latitude: float | None = Field(default=None, ge=-90, le=90)
    site_longitude: float | None = Field(default=None, ge=-180, le=180)
    site_radius_meters: float = Field(default=250, gt=0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_configuration(self) -> "Settings":
        if (self.site_latitude is None) != (self.site_longitude is None):
            raise ValueError("Set both site coordinates")
        if (
            not self.mcp_auth_token.get_secret_value().strip()
            or not self.session_secret.get_secret_value().strip()
            or any(not key.get_secret_value().strip() for key in self.auth_tokens)
        ):
            raise ValueError("Authentication secrets must be nonempty")
        if (
            self.app_base_url.username
            or self.app_base_url.query
            or self.app_base_url.fragment
        ):
            raise ValueError("APP_BASE_URL must be a public application URL")
        if any(
            p.user_id is not None or p.facility_id != DEMO_FACILITY_ID
            for p in self.auth_tokens.values()
        ):
            raise ValueError("Static bearer tokens belong to the demo facility")
        return self

    @classmethod
    def from_env(cls) -> "Settings":
        load_dotenv()
        values = {
            field: value
            for field in cls.model_fields
            if (value := os.getenv(field.upper()))
        }
        values["web_origins"] = [
            origin.strip()
            for origin in (os.getenv("WEB_ORIGIN") or "http://localhost:3000").split(
                ","
            )
            if origin.strip()
        ]
        values["forwarded_allow_ips"] = [
            address.strip()
            for address in (os.getenv("API_FORWARDED_ALLOW_IPS") or "").split(",")
            if address.strip()
        ]
        # Parse secrets without echoing the original environment in validation errors.
        try:
            values["auth_tokens"] = json.loads(os.getenv("API_AUTH_TOKENS") or "{}")
            return cls.model_validate(values)
        except ValueError:
            raise ValueError("Invalid API environment configuration") from None
