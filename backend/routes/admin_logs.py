"""System-admin system log read API (OPS-02, OPS-03)."""

from __future__ import annotations

import asyncio

from auth.config import load_auth_settings
from auth.dependencies import get_current_user_id, require_system_admin
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response, StreamingResponse

from logging_setup import log_file_settings
from system_logs import (
    LEVELS,
    encode_sse,
    log_file_missing,
    parse_log_line,
    read_appended_text,
    read_log_download,
    read_log_page,
    redact_line,
    valid_record_id,
)
from system_logs import LogRecord

router = APIRouter()


async def _require_logs_admin(request: Request) -> int:
    if load_auth_settings().auth_mode == "none":
        raise HTTPException(status_code=404, detail="Not found")
    user_id = await get_current_user_id(request)
    return await require_system_admin(user_id=user_id)


def _clean_level(level: str | None) -> str:
    if level is None or not level.strip():
        return ""
    token = level.strip().upper()
    if token not in LEVELS:
        raise HTTPException(status_code=422, detail="Unknown log level.")
    return token


@router.get("/admin/logs")
async def list_system_logs(
    request: Request,
    level: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    before_id: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
) -> dict[str, object]:
    await _require_logs_admin(request)
    if before_id is not None and not valid_record_id(before_id):
        raise HTTPException(status_code=422, detail="before_id is invalid.")
    if log_file_missing():
        return {
            "data": [],
            "total": 0,
            "limit": limit,
            "next_before_id": None,
        }
    return read_log_page(
        level=_clean_level(level),
        query=(q or "").strip(),
        before_id=before_id,
        limit=limit,
    )


@router.get("/admin/logs/download")
async def download_system_logs(
    request: Request,
    lines: int = Query(default=1000, ge=1, le=5000),
) -> Response:
    await _require_logs_admin(request)
    body = "" if log_file_missing() else read_log_download(lines=lines)
    return Response(
        content=body,
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="lantern-backend.log"'},
    )


@router.get("/admin/logs/stream")
async def stream_system_logs(request: Request) -> StreamingResponse:
    await _require_logs_admin(request)
    path = log_file_settings().path

    async def events():
        position = path.stat().st_size if path.is_file() else 0
        yield ": connected\n\n"
        while True:
            position, lines = read_appended_text(path, position)
            for line in lines:
                timestamp, level, logger_name, message = parse_log_line(redact_line(line))
                record = LogRecord(
                    id=f"0:{position}",
                    timestamp=timestamp,
                    level=level,
                    logger=logger_name,
                    message=message or redact_line(line),
                )
                yield encode_sse(record)
            await asyncio.sleep(0.25)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
