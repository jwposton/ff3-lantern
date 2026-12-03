"""Auth mode and cookie settings from environment (AUTH-01, D-01, D-02)."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass

logger = logging.getLogger("uvicorn.error")

_VALID_MODES = frozenset({"none", "local", "oidc"})
_DEFAULT_OIDC_SCOPES = "openid email profile"
_DEFAULT_OIDC_ROLE_SLUG = "viewer"
_DEFAULT_ACCESS_LOG_RETENTION_DAYS = 90


@dataclass(frozen=True, slots=True)
class AuthSettings:
    auth_mode: str
    cookie_secure: bool
    bootstrap_username: str | None = None
    bootstrap_password: str | None = None
    bootstrap_admin_email: str | None = None
    oidc_issuer: str | None = None
    oidc_client_id: str | None = None
    oidc_client_secret: str | None = None
    oidc_redirect_uri: str | None = None
    oidc_scopes: str = _DEFAULT_OIDC_SCOPES
    oidc_auto_provision: bool = True
    oidc_default_role_slug: str = _DEFAULT_OIDC_ROLE_SLUG
    access_log_retention_days: int = _DEFAULT_ACCESS_LOG_RETENTION_DAYS

    @property
    def secured(self) -> bool:
        return self.auth_mode != "none"


def _optional_stripped_env(name: str) -> str | None:
    raw = os.environ.get(name, "").strip()
    return raw or None


def _parse_bool_env(name: str, *, default: bool = False) -> bool:
    raw = os.environ.get(name, "").strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes")


def _parse_access_log_retention_days() -> int:
    """Positive day count; invalid values warn and fall back to 90."""
    raw = os.environ.get("FF3LANTERN_ACCESS_LOG_RETENTION_DAYS")
    if raw is None or not raw.strip():
        return _DEFAULT_ACCESS_LOG_RETENTION_DAYS
    try:
        value = int(raw.strip())
    except ValueError:
        value = 0
    if value <= 0:
        logger.warning(
            "Invalid FF3LANTERN_ACCESS_LOG_RETENTION_DAYS=%r — using %s",
            raw,
            _DEFAULT_ACCESS_LOG_RETENTION_DAYS,
        )
        return _DEFAULT_ACCESS_LOG_RETENTION_DAYS
    return value


def load_auth_settings() -> AuthSettings:
    """Parse FF3LANTERN_AUTH_MODE and cookie flags; exit on invalid mode."""
    raw_mode = os.environ.get("FF3LANTERN_AUTH_MODE", "none").strip().lower()
    if raw_mode not in _VALID_MODES:
        logger.error(
            "Invalid FF3LANTERN_AUTH_MODE=%r — must be one of: %s",
            os.environ.get("FF3LANTERN_AUTH_MODE", ""),
            ", ".join(sorted(_VALID_MODES)),
        )
        raise SystemExit(1)

    oidc_scopes = _optional_stripped_env("OIDC_SCOPES") or _DEFAULT_OIDC_SCOPES
    oidc_default_role_slug = (
        _optional_stripped_env("FF3LANTERN_OIDC_DEFAULT_ROLE_SLUG")
        or _DEFAULT_OIDC_ROLE_SLUG
    )

    settings = AuthSettings(
        auth_mode=raw_mode,
        cookie_secure=_parse_bool_env("FF3LANTERN_COOKIE_SECURE"),
        bootstrap_username=_optional_stripped_env("FF3LANTERN_BOOTSTRAP_ADMIN_USERNAME"),
        bootstrap_password=_optional_stripped_env("FF3LANTERN_BOOTSTRAP_ADMIN_PASSWORD"),
        bootstrap_admin_email=_optional_stripped_env("FF3LANTERN_BOOTSTRAP_ADMIN_EMAIL"),
        oidc_issuer=_optional_stripped_env("OIDC_ISSUER"),
        oidc_client_id=_optional_stripped_env("OIDC_CLIENT_ID"),
        oidc_client_secret=_optional_stripped_env("OIDC_CLIENT_SECRET"),
        oidc_redirect_uri=_optional_stripped_env("OIDC_REDIRECT_URI"),
        oidc_scopes=oidc_scopes,
        oidc_auto_provision=_parse_bool_env(
            "FF3LANTERN_OIDC_AUTO_PROVISION", default=True
        ),
        oidc_default_role_slug=oidc_default_role_slug,
        access_log_retention_days=_parse_access_log_retention_days(),
    )

    if settings.auth_mode == "oidc":
        missing: list[str] = []
        if settings.oidc_issuer is None:
            missing.append("OIDC_ISSUER")
        if settings.oidc_client_id is None:
            missing.append("OIDC_CLIENT_ID")
        if settings.oidc_client_secret is None:
            missing.append("OIDC_CLIENT_SECRET")
        if settings.oidc_redirect_uri is None:
            missing.append("OIDC_REDIRECT_URI")
        if missing:
            logger.error(
                "FF3LANTERN_AUTH_MODE=oidc requires OIDC env vars; missing: %s",
                ", ".join(missing),
            )
            raise SystemExit(1)

    return settings
