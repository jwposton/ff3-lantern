"""Access log events, retention prune, and admin GET (AUTH-15, #140)."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone

import aiosqlite
import pytest
from auth.cookies import REFRESH_COOKIE_NAME
from sidecar_db import get_db_path, get_user_by_username, init_db
from starlette.requests import Request


def _replace_refresh(client, value: str) -> None:
    jar = client.cookies.jar
    stale = [cookie for cookie in jar if cookie.name == REFRESH_COOKIE_NAME]
    for cookie in stale:
        jar.clear(cookie.domain, cookie.path, cookie.name)
    client.cookies.set(REFRESH_COOKIE_NAME, value)


def _request() -> Request:
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/auth/refresh",
        "headers": [(b"user-agent", b"pytest")],
        "client": ("127.0.0.1", 1234),
        "query_string": b"",
        "scheme": "http",
        "server": ("test", 80),
    }
    return Request(scope)


async def _rows(event_type: str | None = None) -> list[dict]:
    await init_db()
    async with aiosqlite.connect(get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        if event_type is None:
            cursor = await db.execute(
                "SELECT * FROM lantern_access_log ORDER BY id ASC"
            )
        else:
            cursor = await db.execute(
                """
                SELECT * FROM lantern_access_log
                WHERE event_type = ?
                ORDER BY id ASC
                """,
                (event_type,),
            )
        return [dict(row) for row in await cursor.fetchall()]


def test_retention_days_invalid_uses_90(monkeypatch, caplog):
    from auth.config import load_auth_settings

    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "none")
    monkeypatch.delenv("FF3LANTERN_ACCESS_LOG_RETENTION_DAYS", raising=False)
    assert load_auth_settings().access_log_retention_days == 90

    caplog.set_level(logging.WARNING, logger="uvicorn.error")
    for raw in ("abc", "0", "-3"):
        caplog.clear()
        monkeypatch.setenv("FF3LANTERN_ACCESS_LOG_RETENTION_DAYS", raw)
        settings = load_auth_settings()
        assert settings.access_log_retention_days == 90
        assert any(
            "FF3LANTERN_ACCESS_LOG_RETENTION_DAYS" in record.message
            for record in caplog.records
        )


@pytest.mark.asyncio
async def test_insert_prunes_rows_older_than_cutoff(data_dir):
    from sidecar_db import insert_access_log

    await init_db()
    old = (datetime.now(timezone.utc) - timedelta(days=200)).isoformat()
    recent = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    async with aiosqlite.connect(get_db_path()) as db:
        await db.execute(
            """
            INSERT INTO lantern_access_log (id, occurred_at, event_type)
            VALUES (1, ?, 'login_failed')
            """,
            (old,),
        )
        await db.execute(
            """
            INSERT INTO lantern_access_log (id, occurred_at, event_type)
            VALUES (2, ?, 'logout')
            """,
            (recent,),
        )
        await db.commit()

    await insert_access_log("login_success", user_id=1)
    rows = await _rows()
    ids = {row["id"] for row in rows}
    events = {row["event_type"] for row in rows}
    assert 1 not in ids
    assert 2 in ids
    assert "login_success" in events


@pytest.mark.asyncio
async def test_refresh_success_appends_row(admin_client):
    presented = admin_client.cookies.get(REFRESH_COOKIE_NAME)
    with admin_client:
        response = admin_client.post("/api/auth/refresh")
    assert response.status_code == 200
    rows = await _rows("refresh_success")
    assert len(rows) == 1
    admin = await get_user_by_username("bootstrapadmin")
    assert admin is not None
    assert rows[0]["user_id"] == admin["id"]
    detail = rows[0]["detail_json"] or ""
    assert "session_id" in detail
    if presented:
        assert presented not in detail


@pytest.mark.asyncio
async def test_refresh_reuse_appends_row_and_401(admin_client):
    original = admin_client.cookies.get(REFRESH_COOKIE_NAME)
    assert original
    with admin_client:
        first = admin_client.post("/api/auth/refresh")
        assert first.status_code == 200
        _replace_refresh(admin_client, original)
        replay = admin_client.post("/api/auth/refresh")
    assert replay.status_code == 401
    rows = await _rows("refresh_reuse")
    assert len(rows) == 1
    admin = await get_user_by_username("bootstrapadmin")
    assert admin is not None
    assert rows[0]["user_id"] == admin["id"]
    detail = (rows[0]["detail_json"] or "").lower()
    assert original not in (rows[0]["detail_json"] or "")
    assert "token" not in detail


@pytest.mark.asyncio
async def test_refresh_reuse_without_user_id_still_inserts(data_dir):
    from auth.access_log import append_refresh_reuse

    await append_refresh_reuse(_request(), None)
    rows = await _rows("refresh_reuse")
    assert len(rows) == 1
    assert rows[0]["user_id"] is None


@pytest.mark.asyncio
async def test_invalid_refresh_does_not_write_reuse(admin_client):
    with admin_client:
        _replace_refresh(admin_client, "not-a-real-refresh-token")
        response = admin_client.post("/api/auth/refresh")
    assert response.status_code == 401
    assert await _rows("refresh_reuse") == []


@pytest.mark.asyncio
async def test_user_create_writes_admin_action_without_secrets(admin_client):
    password = "audituserpass1"
    with admin_client:
        response = admin_client.post(
            "/api/admin/users",
            json={
                "username": "audituser",
                "password": password,
                "role_id": 2,
            },
        )
    assert response.status_code == 201
    target_id = response.json()["id"]
    rows = await _rows("user_admin_action")
    assert len(rows) == 1
    admin = await get_user_by_username("bootstrapadmin")
    assert admin is not None
    assert rows[0]["actor_user_id"] == admin["id"]
    assert rows[0]["user_id"] == target_id
    detail = rows[0]["detail_json"] or ""
    parsed = json.loads(detail)
    assert parsed["action"] == "created"
    assert parsed["target_user_id"] == target_id
    lowered = detail.lower()
    for secret in ("password", "hash", "token", password):
        assert secret not in lowered
