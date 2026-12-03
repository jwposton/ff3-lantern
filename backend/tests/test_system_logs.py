"""Rotating backend logs and the admin system-log API (OPS-01, OPS-02, OPS-03)."""

from __future__ import annotations

import importlib
import logging

from fastapi.testclient import TestClient


def _append(path, lines: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        for line in lines:
            handle.write(line + "\n")


def test_rotation_keeps_a_bounded_file(tmp_path, monkeypatch):
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FF3LANTERN_LOG_MAX_BYTES", "400")
    monkeypatch.setenv("FF3LANTERN_LOG_BACKUP_COUNT", "2")
    import logging_setup

    logging_setup.remove_backend_log_handler()
    path = logging_setup.configure_backend_logging()
    try:
        logger = logging.getLogger("ff3.rotation")
        for index in range(40):
            logger.info("rotation-line %s %s", index, "x" * 30)
        assert path.is_file()
        assert path.stat().st_size < 400 + 200
        assert Path_backup(path).is_file()
    finally:
        logging_setup.remove_backend_log_handler()


def Path_backup(path):
    return path.with_name(path.name + ".1")


def test_invalid_rotation_env_uses_defaults(monkeypatch, caplog):
    monkeypatch.setenv("FF3LANTERN_LOG_MAX_BYTES", "0")
    monkeypatch.setenv("FF3LANTERN_LOG_BACKUP_COUNT", "nope")
    import logging_setup

    caplog.set_level(logging.WARNING, logger="uvicorn.error")
    settings = logging_setup.log_file_settings()
    assert settings.max_bytes == logging_setup.DEFAULT_MAX_BYTES
    assert settings.backup_count == logging_setup.DEFAULT_BACKUP_COUNT


def test_admin_page_redacts_on_read_and_keeps_disk_line(admin_client, data_dir):
    path = data_dir / "logs" / "lantern-backend.log"
    secret = "super-secret-token-value"
    _append(
        path,
        [
            "2026-12-03T00:00:01 INFO app.older marker older line",
            f"2026-12-03T00:00:02 ERROR app.auth marker login Bearer {secret}",
            "2026-12-03T00:00:03 INFO app.config marker FIREFLY_API_TOKEN=ff-token-value",
            "2026-12-03T00:00:04 INFO app.page marker-4",
            "2026-12-03T00:00:05 INFO app.page marker-5",
            "2026-12-03T00:00:06 INFO app.page marker-6",
        ],
    )
    with admin_client:
        page = admin_client.get("/api/admin/logs", params={"limit": 2, "q": "marker-"})
        older = admin_client.get(
            "/api/admin/logs",
            params={
                "limit": 2,
                "q": "marker-",
                "before_id": page.json()["next_before_id"],
            },
        )
        errors = admin_client.get(
            "/api/admin/logs",
            params={"level": "ERROR", "q": "login"},
        )
        download = admin_client.get("/api/admin/logs/download", params={"lines": 1000})
    assert page.status_code == 200
    body = page.json()
    assert [row["message"] for row in body["data"]] == ["marker-6", "marker-5"]
    assert body["next_before_id"]
    assert older.status_code == 200
    assert older.json()["data"][0]["message"] == "marker-4"
    assert errors.status_code == 200
    assert errors.json()["data"][0]["level"] == "ERROR"
    assert secret not in errors.json()["data"][0]["message"]
    assert "Bearer [redacted]" in errors.json()["data"][0]["message"]
    assert secret not in download.text
    assert "ff-token-value" not in download.text
    disk = path.read_text(encoding="utf-8")
    assert secret in disk
    assert "ff-token-value" in disk


def test_missing_log_file_is_empty(admin_client, data_dir):
    path = data_dir / "logs" / "lantern-backend.log"
    if path.exists():
        path.unlink()
    with admin_client:
        response = admin_client.get("/api/admin/logs")
    assert response.status_code == 200
    assert response.json()["data"] == []
    assert response.json()["total"] == 0


def test_unknown_level_and_before_id_are_422(admin_client):
    with admin_client:
        bad_level = admin_client.get("/api/admin/logs", params={"level": "TRACE"})
        bad_id = admin_client.get("/api/admin/logs", params={"before_id": "nope"})
    assert bad_level.status_code == 422
    assert bad_id.status_code == 422


def test_viewer_system_logs_forbidden(viewer_client):
    response = viewer_client.get("/api/admin/logs")
    assert response.status_code == 403


def test_none_mode_system_logs_are_404_without_read(monkeypatch, tmp_path):
    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "none")
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    import main
    import routes.admin_logs as admin_logs

    importlib.reload(main)

    def boom(*_args, **_kwargs):
        raise AssertionError("read_log_page must not be called")

    monkeypatch.setattr(admin_logs, "read_log_page", boom)
    client = TestClient(main.app)
    response = client.get("/api/admin/logs")
    assert response.status_code == 404


def test_appended_lines_are_redacted_for_the_tail(tmp_path):
    path = tmp_path / "lantern-backend.log"
    secret = "stream-secret-token"
    path.write_text(
        f"2026-12-03T00:00:04 INFO app.stream hello Bearer {secret}\n",
        encoding="utf-8",
    )
    from system_logs import encode_sse, parse_log_line, read_appended_text, redact_line
    from system_logs import LogRecord

    position, lines = read_appended_text(path, 0)
    assert position == path.stat().st_size
    assert len(lines) == 1
    timestamp, level, logger_name, message = parse_log_line(redact_line(lines[0]))
    payload = encode_sse(
        LogRecord(
            id=f"0:{position}",
            timestamp=timestamp,
            level=level,
            logger=logger_name,
            message=message,
        )
    )
    assert payload.startswith("data: ")
    assert "Bearer [redacted]" in payload
    assert secret not in payload
    again_pos, again_lines = read_appended_text(path, position)
    assert again_pos == position
    assert again_lines == []
