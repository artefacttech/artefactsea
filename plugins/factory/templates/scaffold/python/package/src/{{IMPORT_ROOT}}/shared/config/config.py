"""The configuration of a deployable, read from the environment once at start."""

import os
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

type Environment = Literal["local", "test", "staging", "production"]
type LogLevel = Literal["debug", "info", "warn", "error"]


class Config(BaseModel):
    """The configuration of one deployable. A missing or bad value fails at start."""

    model_config = ConfigDict(frozen=True)

    env: Environment = Field(alias="{{PROD_UPPER}}_ENV")
    service: str = Field(alias="{{PROD_UPPER}}_SERVICE", min_length=1)
    version: str = Field(alias="{{PROD_UPPER}}_VERSION", min_length=1)
    log_level: LogLevel = Field(default="info", alias="{{PROD_UPPER}}_LOG_LEVEL")
    time_zone: str = Field(default="UTC", alias="{{PROD_UPPER}}_TIME_ZONE", min_length=1)


def load_config() -> Config:
    """Read and check the environment variables. The entrypoint calls it once at start."""
    raw = {
        "{{PROD_UPPER}}_ENV": os.environ.get("{{PROD_UPPER}}_ENV"),
        "{{PROD_UPPER}}_SERVICE": os.environ.get("{{PROD_UPPER}}_SERVICE"),
        "{{PROD_UPPER}}_VERSION": os.environ.get("{{PROD_UPPER}}_VERSION"),
        "{{PROD_UPPER}}_LOG_LEVEL": os.environ.get("{{PROD_UPPER}}_LOG_LEVEL"),
        "{{PROD_UPPER}}_TIME_ZONE": os.environ.get("{{PROD_UPPER}}_TIME_ZONE"),
    }
    present = {name: value for name, value in raw.items() if value is not None}
    return Config.model_validate(present)
