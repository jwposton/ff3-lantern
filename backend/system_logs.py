"""Read rotating backend logs and redact secrets on the way out (OPS-02)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from logging_setup import log_file_settings

LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")
MAX_LINE_CHARS = 2000

_BEARER = re.compile(r"(?i)\bBearer\s+\S+")
_NAMED_SECRET = re.compile(
    r"(?i)\b("
    r"FIREFLY_API_TOKEN|OIDC_CLIENT_SECRET|OPENROUTER_API_KEY|"
    r"FF3LANTERN_BOOTSTRAP_ADMIN_PASSWORD|"
    r"api[_-]?key|api[_-]?token|client[_-]?secret|password"
    r")\b(\s*[=:]\s*)(\S+)"
)
_TOKENISH = re.compile(r"\b(?:sk-|eyJ)[A-Za-z0-9._\-]{8,}")


@dataclass(frozen=True)
class LogRecord:
    id: str
    timestamp: str
    level: str
    logger: str
    message: str

    def as_dict(self) -> dict[str, str]:
        return {
            "id": self.id,
            "timestamp": self.timestamp,
            "level": self.level,
            "logger": self.logger,
            "message": self.message,
        }


def redact_line(line: str) -> str:
    text = _BEARER.sub("Bearer [redacted]", line)
    text = _NAMED_SECRET.sub(r"\1\2[redacted]", text)
    text = _TOKENISH.sub("[redacted]", text)
    if len(text) > MAX_LINE_CHARS:
        return text[:MAX_LINE_CHARS] + "…"
    return text


def parse_log_line(line: str) -> tuple[str, str, str, str]:
    parts = line.split(" ", 3)
    if len(parts) == 4 and parts[1] in LEVELS:
        return parts[0], parts[1], parts[2], parts[3]
    if len(parts) >= 2 and parts[1] in LEVELS:
        return parts[0], parts[1], "", " ".join(parts[2:])
    return "", "", "", line


def _log_paths() -> list[Path]:
    settings = log_file_settings()
    paths = [settings.path]
    for index in range(1, settings.backup_count + 1):
        paths.append(Path(f"{settings.path}.{index}"))
    return paths


def _iter_newest_first():
    for rank, path in enumerate(_log_paths()):
        if not path.is_file():
            continue
        entries: list[tuple[int, str]] = []
        offset = 0
        with path.open("rb") as handle:
            for raw in handle:
                text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if text:
                    entries.append((offset, text))
                offset += len(raw)
        for line_offset, text in reversed(entries):
            yield f"{rank}:{line_offset}", text


def _id_key(record_id: str) -> tuple[int, int]:
    rank_text, offset_text = record_id.split(":", 1)
    return int(rank_text), int(offset_text)


def valid_record_id(record_id: str) -> bool:
    if ":" not in record_id:
        return False
    rank_text, offset_text = record_id.split(":", 1)
    return rank_text.isdigit() and offset_text.isdigit()


def _is_older(candidate: str, cursor: str) -> bool:
    candidate_rank, candidate_offset = _id_key(candidate)
    cursor_rank, cursor_offset = _id_key(cursor)
    if candidate_rank != cursor_rank:
        return candidate_rank > cursor_rank
    return candidate_offset < cursor_offset


def _matches(record: LogRecord, *, level: str, query: str) -> bool:
    if level and record.level != level:
        return False
    if query and query.casefold() not in record.message.casefold():
        return False
    return True


def _to_record(record_id: str, raw_line: str) -> LogRecord:
    timestamp, level, logger_name, message = parse_log_line(redact_line(raw_line))
    if not message and level:
        message = ""
    return LogRecord(
        id=record_id,
        timestamp=timestamp,
        level=level,
        logger=logger_name,
        message=message if message or level else redact_line(raw_line),
    )


def read_log_page(
    *,
    level: str = "",
    query: str = "",
    before_id: str | None = None,
    limit: int = 100,
) -> dict[str, object]:
    matched: list[LogRecord] = []
    total = 0
    for record_id, raw_line in _iter_newest_first():
        record = _to_record(record_id, raw_line)
        if not _matches(record, level=level, query=query):
            continue
        if before_id is not None and not _is_older(record.id, before_id):
            continue
        total += 1
        if len(matched) < limit:
            matched.append(record)
    next_before_id = matched[-1].id if len(matched) == limit and total > limit else None
    return {
        "data": [record.as_dict() for record in matched],
        "total": total,
        "limit": limit,
        "next_before_id": next_before_id,
    }


def read_log_download(*, lines: int) -> str:
    chosen: list[str] = []
    for _record_id, raw_line in _iter_newest_first():
        chosen.append(redact_line(raw_line))
        if len(chosen) >= lines:
            break
    chosen.reverse()
    body = "\n".join(chosen)
    return f"{body}\n" if body else ""


def log_file_missing() -> bool:
    return not log_file_settings().path.is_file()


def read_appended_text(path: Path, position: int) -> tuple[int, list[str]]:
    if not path.is_file():
        return position, []
    size = path.stat().st_size
    if size < position:
        position = 0
        size = path.stat().st_size
    if size <= position:
        return position, []
    with path.open("rb") as handle:
        handle.seek(position)
        chunk = handle.read(size - position)
    lines = [
        line
        for line in chunk.decode("utf-8", errors="replace").splitlines()
        if line.strip()
    ]
    return size, lines


def encode_sse(record: LogRecord) -> str:
    return f"data: {json.dumps(record.as_dict(), separators=(',', ':'))}\n\n"
