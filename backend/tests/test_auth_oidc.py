"""OIDC auth settings, identity helpers, and (later) route coverage (AUTH-12)."""

from __future__ import annotations

import importlib

import pytest


def _clear_oidc_env(monkeypatch) -> None:
    for key in (
        "OIDC_ISSUER",
        "OIDC_CLIENT_ID",
        "OIDC_CLIENT_SECRET",
        "OIDC_REDIRECT_URI",
        "OIDC_SCOPES",
        "FF3LANTERN_OIDC_AUTO_PROVISION",
        "FF3LANTERN_OIDC_DEFAULT_ROLE_SLUG",
        "FF3LANTERN_BOOTSTRAP_ADMIN_EMAIL",
    ):
        monkeypatch.delenv(key, raising=False)


def test_oidc_settings_fail_fast(monkeypatch):
    """auth_mode=oidc without required OIDC env vars raises SystemExit(1)."""
    _clear_oidc_env(monkeypatch)
    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "oidc")
    monkeypatch.setenv("OIDC_ISSUER", "https://idp.test")
    monkeypatch.setenv("OIDC_CLIENT_ID", "lantern")
    # missing CLIENT_SECRET and REDIRECT_URI
    import auth.config

    importlib.reload(auth.config)
    with pytest.raises(SystemExit) as exc_info:
        auth.config.load_auth_settings()
    assert exc_info.value.code == 1


def test_oidc_settings_loads_when_complete(monkeypatch):
    """auth_mode=oidc with all required vars returns populated AuthSettings."""
    _clear_oidc_env(monkeypatch)
    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "oidc")
    monkeypatch.setenv("OIDC_ISSUER", "https://idp.test")
    monkeypatch.setenv("OIDC_CLIENT_ID", "lantern-client")
    monkeypatch.setenv("OIDC_CLIENT_SECRET", "secret-value")
    monkeypatch.setenv("OIDC_REDIRECT_URI", "https://lantern.test/api/auth/oidc/callback")
    monkeypatch.setenv("FF3LANTERN_BOOTSTRAP_ADMIN_EMAIL", "admin@example.com")
    import auth.config

    importlib.reload(auth.config)
    settings = auth.config.load_auth_settings()
    assert settings.auth_mode == "oidc"
    assert settings.oidc_issuer == "https://idp.test"
    assert settings.oidc_client_id == "lantern-client"
    assert settings.oidc_client_secret == "secret-value"
    assert settings.oidc_redirect_uri == "https://lantern.test/api/auth/oidc/callback"
    assert settings.oidc_scopes == "openid email profile"
    assert settings.oidc_auto_provision is True
    assert settings.oidc_default_role_slug == "viewer"
    assert settings.bootstrap_admin_email == "admin@example.com"


def test_oidc_settings_not_required_in_local_mode(monkeypatch):
    """auth_mode=local does not require OIDC env vars."""
    _clear_oidc_env(monkeypatch)
    monkeypatch.setenv("FF3LANTERN_AUTH_MODE", "local")
    import auth.config

    importlib.reload(auth.config)
    settings = auth.config.load_auth_settings()
    assert settings.auth_mode == "local"
    assert settings.oidc_issuer is None


@pytest.mark.asyncio
async def test_get_user_by_email_case_insensitive(monkeypatch, tmp_path):
    """get_user_by_email matches LOWER(email)=LOWER(?)."""
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    from sidecar_db import (
        ConflictError,
        bind_oidc_sub,
        get_user_by_email,
        get_user_by_oidc_sub,
        init_db,
        insert_role,
        insert_user,
    )

    await init_db()
    await insert_role(id=1, name="admin", slug="admin", is_system=1)
    user_id = await insert_user(
        {
            "username": "alice",
            "email": "Alice@Example.COM",
            "role_id": 1,
            "enabled": 1,
            "must_change_password": 0,
            "password_hash": None,
        }
    )
    found = await get_user_by_email("alice@example.com")
    assert found is not None
    assert found["id"] == user_id
    assert found["email"] == "Alice@Example.COM"
    assert await get_user_by_email("missing@example.com") is None


@pytest.mark.asyncio
async def test_bind_oidc_sub_then_get_by_oidc_sub(monkeypatch, tmp_path):
    """bind_oidc_sub persists sub; get_user_by_oidc_sub resolves it."""
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    from sidecar_db import (
        ConflictError,
        bind_oidc_sub,
        get_user_by_email,
        get_user_by_oidc_sub,
        init_db,
        insert_role,
        insert_user,
    )

    await init_db()
    await insert_role(id=1, name="admin", slug="admin", is_system=1)
    user_id = await insert_user(
        {
            "username": "bob",
            "email": "bob@example.com",
            "role_id": 1,
            "enabled": 1,
            "must_change_password": 0,
            "password_hash": None,
        }
    )
    assert await get_user_by_oidc_sub("sub-bob") is None
    await bind_oidc_sub(user_id, "sub-bob")
    found = await get_user_by_oidc_sub("sub-bob")
    assert found is not None
    assert found["id"] == user_id
    assert found["oidc_sub"] == "sub-bob"
    # email still finds the same user after bind
    assert (await get_user_by_email("bob@example.com"))["oidc_sub"] == "sub-bob"


@pytest.mark.asyncio
async def test_bind_oidc_sub_conflict(monkeypatch, tmp_path):
    """Duplicate oidc_sub raises ConflictError."""
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    from sidecar_db import (
        ConflictError,
        bind_oidc_sub,
        init_db,
        insert_role,
        insert_user,
    )

    await init_db()
    await insert_role(id=1, name="admin", slug="admin", is_system=1)
    first_id = await insert_user(
        {
            "username": "one",
            "email": "one@example.com",
            "role_id": 1,
            "enabled": 1,
            "must_change_password": 0,
            "password_hash": None,
        }
    )
    second_id = await insert_user(
        {
            "username": "two",
            "email": "two@example.com",
            "role_id": 1,
            "enabled": 1,
            "must_change_password": 0,
            "password_hash": None,
        }
    )
    await bind_oidc_sub(first_id, "shared-sub")
    with pytest.raises(ConflictError):
        await bind_oidc_sub(second_id, "shared-sub")


@pytest.mark.asyncio
async def test_update_user_allows_oidc_sub_and_email(monkeypatch, tmp_path):
    """update_user accepts oidc_sub and email fields."""
    monkeypatch.setenv("FF3LANTERN_DATA_DIR", str(tmp_path))
    from sidecar_db import (
        get_user,
        init_db,
        insert_role,
        insert_user,
        update_user,
    )

    await init_db()
    await insert_role(id=1, name="admin", slug="admin", is_system=1)
    user_id = await insert_user(
        {
            "username": "carol",
            "email": "carol@example.com",
            "role_id": 1,
            "enabled": 1,
            "must_change_password": 0,
            "password_hash": None,
        }
    )
    await update_user(user_id, {"email": "carol.new@example.com", "oidc_sub": "sub-carol"})
    user = await get_user(user_id)
    assert user is not None
    assert user["email"] == "carol.new@example.com"
    assert user["oidc_sub"] == "sub-carol"
