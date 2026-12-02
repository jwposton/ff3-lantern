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
