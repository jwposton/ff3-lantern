"""Access log events, retention prune, and admin GET (AUTH-15, #140)."""

from __future__ import annotations

import importlib
import json
import logging
from datetime import datetime, timedelta, timezone

import aiosqlite
import pytest
from auth.cookies import REFRESH_COOKIE_NAME
from fastapi.testclient import TestClient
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


async def _insert_logs(rows: list[tuple]) -> None:
    await init_db()
    async with aiosqlite.connect(get_db_path()) as db:
        await db.executemany(
            """
            INSERT INTO lantern_access_log (
              id, occurred_at, event_type, user_id, actor_user_id,
              ip_address, user_agent, detail_json
            )
            VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)
            """,
            rows,
        )
        await db.commit()


@pytest.mark.asyncio
async def test_admin_get_envelope_newest_first(admin_client):
    await _insert_logs(
        [
            (10, "2024-06-01T00:00:00+00:00", "login_success", 1, None, None),
            (11, "2024-06-03T00:00:00+00:00", "logout", 1, None, None),
            (12, "2024-06-03T00:00:00+00:00", "login_failed", 2, None, None),
        ]
    )
    with admin_client:
        response = admin_client.get("/api/admin/access-log")
        page = admin_client.get("/api/admin/access-log?limit=1&offset=0")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"data", "total", "limit", "offset"}
    assert body["limit"] == 50
    assert body["offset"] == 0
    assert body["total"] == 3
    assert [row["id"] for row in body["data"]] == [12, 11, 10]
    assert page.status_code == 200
    paged = page.json()
    assert paged["total"] == 3
    assert len(paged["data"]) == 1
    assert paged["data"][0]["id"] == 12
    assert paged["limit"] == 1
    assert paged["offset"] == 0


@pytest.mark.asyncio
async def test_admin_get_filters_event_user_and_dates(admin_client):
    await _insert_logs(
        [
            (20, "2020-01-15T12:00:00+00:00", "login_success", 7, None, None),
            (
                21,
                "2020-01-16T12:00:00+00:00",
                "user_admin_action",
                8,
                7,
                None,
            ),
            (22, "2020-01-16T23:30:00+00:00", "logout", 9, None, None),
            (23, "2020-01-17T00:30:00+00:00", "logout", 7, None, None),
        ]
    )
    with admin_client:
        by_event = admin_client.get("/api/admin/access-log?event=logout")
        by_user = admin_client.get("/api/admin/access-log?user=7")
        by_date = admin_client.get(
            "/api/admin/access-log?date_from=2020-01-16&date_to=2020-01-16"
        )
    assert by_event.status_code == 200
    assert [row["id"] for row in by_event.json()["data"]] == [23, 22]
    assert by_user.status_code == 200
    assert {row["id"] for row in by_user.json()["data"]} == {20, 21, 23}
    assert by_date.status_code == 200
    assert {row["id"] for row in by_date.json()["data"]} == {21, 22}


@pytest.mark.asyncio
async def test_admin_get_rejects_bad_filters(admin_client):
    with admin_client:
        unknown = admin_client.get(
            "/api/admin/access-log",
            params={"event": "login_success' OR 1=1"},
        )
        bad_date = admin_client.get(
            "/api/admin/access-log", params={"date_from": "01-16-2020"}
        )
        bad_limit = admin_client.get("/api/admin/access-log", params={"limit": 201})
    assert unknown.status_code == 422
    assert bad_date.status_code == 422
    assert "YYYY-MM-DD" in bad_date.json()["detail"]
    assert bad_limit.status_code == 422


@pytest.mark.asyncio
async def test_admin_get_returns_stored_detail_text(admin_client):
    stored = '{"password":"secret-value"}'
    await _insert_logs(
        [
            (30, "2024-01-01T00:00:00+00:00", "login_failed", 1, None, stored),
        ]
    )
    with admin_client:
        response = admin_client.get("/api/admin/access-log")
    assert response.status_code == 200
    row = response.json()["data"][0]
    assert row["detail_json"] == stored
    assert isinstance(row["detail_json"], str)


def test_viewer_access_log_forbidden(viewer_client):
    response = viewer_client.get("/api/admin/access-log")
    assert response.status_code == 403


def test_none_mode_access_log_is_401_without_query(monkeypatch, tmp_path):
    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "none")
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    import main
    import sidecar_db

    importlib.reload(main)

    def boom(*_args, **_kwargs):
        raise AssertionError("list_access_log must not be called")

    monkeypatch.setattr(sidecar_db, "list_access_log", boom)
    with TestClient(main.app) as client:
        response = client.get("/api/admin/access-log")
    assert response.status_code == 401
