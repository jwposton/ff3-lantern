"""Rotating backend log file under the data directory (OPS-01)."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from logging.handlers import RotatingFileHandler
from pathlib import Path

from sidecar_db import get_data_dir

LOG_FILENAME = "lantern-backend.log"
DEFAULT_MAX_BYTES = 10 * 1024 * 1024
DEFAULT_BACKUP_COUNT = 5
_HANDLER_FLAG = "_ff3lantern_file"
_LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"
_DATE_FORMAT = "%Y-%m-%dT%H:%M:%S"


@dataclass(frozen=True)
class LogFileSettings:
    path: Path
    max_bytes: int
    backup_count: int


def _positive_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        value = 0
    if value <= 0:
        logging.getLogger("uvicorn.error").warning(
            "%s=%s is invalid; using %s",
            name,
            raw,
            default,
        )
        return default
    return value


def log_file_settings() -> LogFileSettings:
    return LogFileSettings(
        path=get_data_dir() / "logs" / LOG_FILENAME,
        max_bytes=_positive_int("FF3LANTERN_LOG_MAX_BYTES", DEFAULT_MAX_BYTES),
        backup_count=_positive_int(
            "FF3LANTERN_LOG_BACKUP_COUNT",
            DEFAULT_BACKUP_COUNT,
        ),
    )


def configure_backend_logging() -> Path:
    """Attach one rotating file handler. Leave existing stream handlers in place."""
    settings = log_file_settings()
    settings.path.parent.mkdir(parents=True, exist_ok=True)
    settings.path.touch(exist_ok=True)

    root = logging.getLogger()
    target = str(settings.path)
    for handler in list(root.handlers):
        if not getattr(handler, _HANDLER_FLAG, False):
            continue
        if getattr(handler, "baseFilename", None) == target:
            _enable_uvicorn_propagate()
            return settings.path
        root.removeHandler(handler)
        handler.close()

    handler = RotatingFileHandler(
        target,
        maxBytes=settings.max_bytes,
        backupCount=settings.backup_count,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter(_LOG_FORMAT, datefmt=_DATE_FORMAT))
    setattr(handler, _HANDLER_FLAG, True)
    root.addHandler(handler)
    if root.level == logging.NOTSET or root.level > logging.INFO:
        root.setLevel(logging.INFO)
    _enable_uvicorn_propagate()
    return settings.path


def remove_backend_log_handler() -> None:
    root = logging.getLogger()
    for handler in list(root.handlers):
        if getattr(handler, _HANDLER_FLAG, False):
            root.removeHandler(handler)
            handler.close()


def _enable_uvicorn_propagate() -> None:
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        logging.getLogger(name).propagate = True
