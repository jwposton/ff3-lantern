"""System-admin access log read API (AUTH-15, D-07, D-15)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from auth.access_log import ACCESS_LOG_EVENTS
from auth.dependencies import AdminUserId
from fastapi import APIRouter, HTTPException, Query

import sidecar_db

router = APIRouter()


def _parse_calendar_day(value: str) -> datetime:
    try:
        day = datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail="Dates must be in YYYY-MM-DD format.",
        ) from exc
    return datetime(day.year, day.month, day.day, tzinfo=timezone.utc)


@router.get("/admin/access-log")
async def list_access_log_route(
    _admin_user_id: AdminUserId,
    user: int | None = Query(default=None),
    event: str | None = Query(default=None),
    date_from: str | None = Query(default=None),
    date_to: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, object]:
    event_filter = event.strip() if event is not None else ""
    if event_filter and event_filter not in ACCESS_LOG_EVENTS:
        raise HTTPException(status_code=422, detail="Unknown access log event.")
    occurred_from = (
        _parse_calendar_day(date_from).isoformat() if date_from else None
    )
    occurred_before = (
        (_parse_calendar_day(date_to) + timedelta(days=1)).isoformat()
        if date_to
        else None
    )
    data, total = await sidecar_db.list_access_log(
        user_id=user,
        event_type=event_filter or None,
        occurred_from=occurred_from,
        occurred_before=occurred_before,
        limit=limit,
        offset=offset,
    )
    return {"data": data, "total": total, "limit": limit, "offset": offset}
