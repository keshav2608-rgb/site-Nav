from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from app.security.privacy import check_sensitive


class Instruction(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    instruction: str = Field(min_length=1, max_length=8000)

    _safe = field_validator("instruction")(check_sensitive)


class Output(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class TaskView(Output):
    id: str
    instruction: str
    status: str
    created_at: datetime
    updated_at: datetime
    plan: dict | None
    usage: dict
    result: dict | None
    error: str | None


class ApprovalView(Output):
    id: str
    task_id: str
    action: dict
    destination: str
    status: str
    expires_at: datetime


class EventView(Output):
    id: str
    task_id: str
    type: str
    version: int
    sequence: int
    timestamp: datetime
    payload: dict


class Tab(BaseModel):
    url: str = ""
    title: str = ""


class Browser(Tab):
    tabs: list[Tab] = Field(default_factory=list)


Domain = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        to_lower=True,
        max_length=253,
        pattern=r"^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[A-Za-z]{2,63}$",
    ),
]


class Preferences(Output):
    model_config = ConfigDict(extra="forbid")
    model: Literal["offline", "configured"] = "offline"
    max_steps: int = Field(default=20, ge=1, le=100)
    max_seconds: int = Field(default=300, ge=5, le=1800)
    allowed_domains: list[Domain] = Field(default_factory=list, max_length=25)
    use_memory: bool = True
    share_context: bool = False
    share_frames: bool = False
    external_embeddings: bool = False
    stream: bool = True

    @field_validator("allowed_domains")
    @classmethod
    def validate_domains(cls, domains: list[str]) -> list[str]:
        if any(domain.endswith((".local", ".localhost", ".internal")) for domain in domains):
            raise ValueError("Only public domains are permitted")
        return sorted(set(domains))
