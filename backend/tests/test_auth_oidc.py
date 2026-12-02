"""OIDC auth settings, identity helpers, and (later) route coverage (AUTH-12)."""

from __future__ import annotations

import importlib
import time
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from authlib.jose import JsonWebKey, jwt
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from starlette.responses import Response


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


# ---------------------------------------------------------------------------
# Plan 37-02: PKCE client + signed transaction cookie
# ---------------------------------------------------------------------------

_ISSUER = "https://idp.test"
_CLIENT_ID = "lantern-client"
_CLIENT_SECRET = "oidc-client-secret"
_REDIRECT_URI = "https://lantern.test/api/auth/oidc/callback"


def _oidc_settings():
    from auth.config import AuthSettings

    return AuthSettings(
        auth_mode="oidc",
        cookie_secure=False,
        oidc_issuer=_ISSUER,
        oidc_client_id=_CLIENT_ID,
        oidc_client_secret=_CLIENT_SECRET,
        oidc_redirect_uri=_REDIRECT_URI,
        oidc_scopes="openid email profile",
        oidc_auto_provision=True,
        oidc_default_role_slug="viewer",
    )


def _rsa_keypair():
    private_key = rsa.generate_private_key(
        public_exponent=65537, key_size=2048, backend=default_backend()
    )
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_pem = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    jwk = JsonWebKey.import_key(
        public_pem, {"kty": "RSA", "kid": "test-key", "use": "sig", "alg": "RS256"}
    )
    return private_pem, {"keys": [jwk.as_dict()]}


def _sign_id_token(private_pem, *, nonce: str, sub: str = "user-sub-1") -> str:
    now = int(time.time())
    payload = {
        "iss": _ISSUER,
        "sub": sub,
        "aud": _CLIENT_ID,
        "exp": now + 3600,
        "iat": now,
        "nonce": nonce,
        "email": "user@example.com",
    }
    token = jwt.encode({"alg": "RS256", "kid": "test-key"}, payload, private_pem)
    return token.decode("ascii") if isinstance(token, bytes) else token


def _discovery_transport(jwks: dict, *, id_token: str | None = None):
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/.well-known/openid-configuration"):
            return httpx.Response(
                200,
                json={
                    "issuer": _ISSUER,
                    "authorization_endpoint": f"{_ISSUER}/auth",
                    "token_endpoint": f"{_ISSUER}/token",
                    "jwks_uri": f"{_ISSUER}/jwks",
                },
            )
        if path.endswith("/jwks"):
            return httpx.Response(200, json=jwks)
        if path.endswith("/token"):
            assert id_token is not None
            return httpx.Response(
                200,
                json={
                    "access_token": "at-test",
                    "token_type": "Bearer",
                    "id_token": id_token,
                },
            )
        return httpx.Response(404)

    return httpx.MockTransport(handler)


@pytest.mark.asyncio
async def test_oidc_login_redirect_sets_cookie_and_authorization_s256():
    """start_login builds S256 authorize URL and sets signed ff3lantern_oidc cookie."""
    from auth.oidc import OIDC_TX_COOKIE_NAME, start_login

    private_pem, jwks = _rsa_keypair()
    del private_pem  # discovery only for login start
    transport = _discovery_transport(jwks)
    settings = _oidc_settings()
    response = Response()

    authorize_url = await start_login(settings, response, transport=transport)

    parsed = urlparse(authorize_url)
    assert parsed.scheme == "https"
    assert parsed.netloc == "idp.test"
    assert parsed.path == "/auth"
    qs = parse_qs(parsed.query)
    assert qs["response_type"] == ["code"]
    assert qs["client_id"] == [_CLIENT_ID]
    assert qs["redirect_uri"] == [_REDIRECT_URI]
    assert qs["code_challenge_method"] == ["S256"]
    assert "code_challenge" in qs and qs["code_challenge"][0]
    assert "state" in qs and qs["state"][0]
    assert "nonce" in qs and qs["nonce"][0]

    set_cookie = response.headers.get("set-cookie", "")
    assert f"{OIDC_TX_COOKIE_NAME}=" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "Path=/" in set_cookie


def test_oidc_tx_cookie_load_and_state_mismatch():
    """Signed tx cookie round-trips; state mismatch raises typed error."""
    from auth.oidc import (
        OIDC_TX_COOKIE_NAME,
        OidcTxError,
        attach_oidc_tx_cookie,
        clear_oidc_tx_cookie,
        load_and_clear_oidc_tx_cookie,
    )

    response = Response()
    payload = {
        "state": "state-abc",
        "nonce": "nonce-xyz",
        "code_verifier": "verifier-1234567890",
        "created_at": int(time.time()),
    }
    attach_oidc_tx_cookie(
        response, payload, secure=False, secret=_CLIENT_SECRET
    )
    cookie_header = response.headers.get("set-cookie", "")
    assert OIDC_TX_COOKIE_NAME in cookie_header
    # Extract cookie value from Set-Cookie
    cookie_value = cookie_header.split(";", 1)[0].split("=", 1)[1]

    clear_response = Response()
    loaded = load_and_clear_oidc_tx_cookie(
        cookie_value,
        expected_state="state-abc",
        secret=_CLIENT_SECRET,
        response=clear_response,
        secure=False,
    )
    assert loaded["state"] == "state-abc"
    assert loaded["nonce"] == "nonce-xyz"
    assert loaded["code_verifier"] == "verifier-1234567890"
    clear_header = clear_response.headers.get("set-cookie", "")
    assert OIDC_TX_COOKIE_NAME in clear_header

    with pytest.raises(OidcTxError):
        load_and_clear_oidc_tx_cookie(
            cookie_value,
            expected_state="wrong-state",
            secret=_CLIENT_SECRET,
            response=Response(),
            secure=False,
        )


@pytest.mark.asyncio
async def test_oidc_complete_login_exchanges_code_for_claims():
    """complete_login validates id_token via JWKS and returns claims with sub."""
    from auth.oidc import OIDC_TX_COOKIE_NAME, complete_login, start_login

    private_pem, jwks = _rsa_keypair()
    # First start_login to get real state/nonce/verifier in cookie
    discovery = _discovery_transport(jwks)
    settings = _oidc_settings()
    start_response = Response()
    authorize_url = await start_login(settings, start_response, transport=discovery)
    qs = parse_qs(urlparse(authorize_url).query)
    state = qs["state"][0]
    nonce = qs["nonce"][0]
    cookie_value = (
        start_response.headers.get("set-cookie", "").split(";", 1)[0].split("=", 1)[1]
    )

    id_token = _sign_id_token(private_pem, nonce=nonce)
    transport = _discovery_transport(jwks, id_token=id_token)
    callback_url = (
        f"{_REDIRECT_URI}?code=auth-code-1&state={state}"
    )
    claims = await complete_login(
        settings,
        callback_url,
        state,
        cookie_value,
        transport=transport,
    )
    assert claims["sub"] == "user-sub-1"
    assert claims.get("email") == "user@example.com"
    assert OIDC_TX_COOKIE_NAME  # constant imported / used by helpers


def test_oidc_public_allowlist_includes_login_and_callback():
    """OIDC login/callback paths are on the middleware public allowlist."""
    from auth.middleware import _PUBLIC_AUTH_PATHS

    assert "/api/auth/oidc/login" in _PUBLIC_AUTH_PATHS
    assert "/api/auth/oidc/callback" in _PUBLIC_AUTH_PATHS
    # SSO users are not in must-change flow
    from auth.middleware import _MUST_CHANGE_ALLOWLIST

    assert "/api/auth/oidc/login" not in _MUST_CHANGE_ALLOWLIST
    assert "/api/auth/oidc/callback" not in _MUST_CHANGE_ALLOWLIST


def test_oidc_login_not_401_without_session(oidc_client, monkeypatch):
    """Unauthenticated GET /api/auth/oidc/login redirects to IdP (not 401)."""
    from auth import oidc as oidc_mod

    private_pem, jwks = _rsa_keypair()
    del private_pem
    transport = _discovery_transport(jwks)
    real_start = oidc_mod.start_login

    async def start_with_transport(settings, response, **kwargs):
        return await real_start(settings, response, transport=transport, **kwargs)

    monkeypatch.setattr(
        "routes.auth.start_login", start_with_transport, raising=False
    )
    response = oidc_client.get("/api/auth/oidc/login", follow_redirects=False)
    assert response.status_code != 401
    assert response.status_code == 302


# ---------------------------------------------------------------------------
# Plan 37-03: login/callback routes, resolve/JIT/bootstrap
# ---------------------------------------------------------------------------


def test_oidc_routes_404_when_not_oidc_mode(client):
    """OIDC routes return 404 when auth_mode is not oidc."""
    assert client.get("/api/auth/oidc/login", follow_redirects=False).status_code == 404
    assert (
        client.get("/api/auth/oidc/callback", follow_redirects=False).status_code == 404
    )


def test_oidc_login_redirect(oidc_client, monkeypatch):
    """GET /api/auth/oidc/login 302s to IdP with PKCE and sets ff3lantern_oidc."""
    from auth import oidc as oidc_mod
    from auth.oidc import OIDC_TX_COOKIE_NAME

    private_pem, jwks = _rsa_keypair()
    del private_pem
    transport = _discovery_transport(jwks)
    real_start = oidc_mod.start_login

    async def start_with_transport(settings, response, **kwargs):
        return await real_start(settings, response, transport=transport, **kwargs)

    monkeypatch.setattr(
        "routes.auth.start_login", start_with_transport, raising=False
    )

    response = oidc_client.get("/api/auth/oidc/login", follow_redirects=False)
    assert response.status_code == 302
    location = response.headers["location"]
    parsed = urlparse(location)
    assert parsed.netloc == "idp.test"
    assert parsed.path == "/auth"
    qs = parse_qs(parsed.query)
    assert qs["code_challenge_method"] == ["S256"]
    assert "code_challenge" in qs
    assert OIDC_TX_COOKIE_NAME in response.cookies


def _patch_complete_login(monkeypatch, claims: dict):
    async def fake_complete_login(*_args, **_kwargs):
        return claims

    monkeypatch.setattr(
        "routes.auth.complete_login", fake_complete_login, raising=False
    )


async def _await_oidc_roles() -> None:
    """Seed admin/viewer/member roles without waiting for TestClient lifespan."""
    from auth.bootstrap import ensure_local_auth_ready
    from auth.config import load_auth_settings

    await ensure_local_auth_ready(load_auth_settings())


def test_oidc_callback_issues_cookies(oidc_client, monkeypatch):
    """Successful callback issues access+refresh cookies and redirects to /."""
    import asyncio

    from auth.cookies import ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME
    from sidecar_db import get_role_by_slug, init_db, insert_user

    async def seed():
        await init_db()
        await _await_oidc_roles()
        role = await get_role_by_slug("viewer")
        assert role is not None
        await insert_user(
            {
                "username": "bound-user",
                "email": "bound@example.com",
                "oidc_sub": "sub-bound-1",
                "role_id": int(role["id"]),
                "enabled": 1,
                "must_change_password": 0,
                "password_hash": None,
            }
        )

    asyncio.run(seed())
    _patch_complete_login(
        monkeypatch,
        {"sub": "sub-bound-1", "email": "bound@example.com"},
    )

    response = oidc_client.get(
        "/api/auth/oidc/callback?code=x&state=s",
        follow_redirects=False,
    )
    assert response.status_code == 302
    assert response.headers["location"] == "/"
    assert ACCESS_COOKIE_NAME in response.cookies
    assert REFRESH_COOKIE_NAME in response.cookies


def test_oidc_jit_viewer(oidc_client, monkeypatch):
    """Unknown user + auto_provision creates viewer and logs oidc_jit_provision."""
    import asyncio
    import json

    import aiosqlite
    from auth.cookies import ACCESS_COOKIE_NAME
    from sidecar_db import get_db_path, get_role, get_user_by_oidc_sub, init_db

    async def seed():
        await init_db()
        await _await_oidc_roles()

    asyncio.run(seed())
    _patch_complete_login(
        monkeypatch,
        {"sub": "sub-jit-1", "email": "jit.user@example.com"},
    )

    response = oidc_client.get(
        "/api/auth/oidc/callback?code=x&state=s",
        follow_redirects=False,
    )
    assert response.status_code == 302
    assert response.headers["location"] == "/"
    assert ACCESS_COOKIE_NAME in response.cookies

    async def assert_user_and_log():
        user = await get_user_by_oidc_sub("sub-jit-1")
        assert user is not None
        assert user["email"] == "jit.user@example.com"
        assert user["username"] == "jit.user@example.com"
        role = await get_role(int(user["role_id"]))
        assert role is not None
        assert role["slug"] == "viewer"
        async with aiosqlite.connect(get_db_path()) as db:
            db.row_factory = aiosqlite.Row
            cursor = await db.execute(
                "SELECT detail_json FROM lantern_access_log "
                "WHERE event_type = ? ORDER BY id DESC LIMIT 1",
                ("oidc_jit_provision",),
            )
            row = await cursor.fetchone()
        assert row is not None
        detail = json.loads(row["detail_json"] or "{}")
        assert detail.get("email") == "jit.user@example.com"
        assert detail.get("oidc_sub") == "sub-jit-1"

    asyncio.run(assert_user_and_log())


def test_oidc_auto_provision_off_403(oidc_client, monkeypatch):
    """Unknown user with auto-provision off denies without session cookies."""
    import asyncio
    from dataclasses import replace

    from auth.config import load_auth_settings
    from auth.cookies import ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME
    from sidecar_db import init_db

    settings = replace(load_auth_settings(), oidc_auto_provision=False)
    monkeypatch.setattr("routes.auth.load_auth_settings", lambda: settings)

    async def seed():
        await init_db()
        await _await_oidc_roles()

    asyncio.run(seed())
    _patch_complete_login(
        monkeypatch,
        {"sub": "sub-denied-1", "email": "denied@example.com"},
    )

    response = oidc_client.get(
        "/api/auth/oidc/callback?code=x&state=s",
        follow_redirects=False,
    )
    # Prefer browser redirect; 403 also acceptable per plan
    assert response.status_code in (302, 403)
    if response.status_code == 302:
        assert "error=oidc" in response.headers["location"]
    assert ACCESS_COOKIE_NAME not in response.cookies
    assert REFRESH_COOKIE_NAME not in response.cookies


def test_oidc_bootstrap_admin_email(oidc_client, monkeypatch):
    """Bootstrap admin email promotes to system admin when no admins exist."""
    import asyncio
    from dataclasses import replace

    from auth.config import load_auth_settings
    from auth.cookies import ACCESS_COOKIE_NAME
    from sidecar_db import get_role, get_user_by_oidc_sub, init_db

    settings = replace(
        load_auth_settings(),
        bootstrap_admin_email="admin@example.com",
    )
    monkeypatch.setattr("routes.auth.load_auth_settings", lambda: settings)

    async def seed():
        await init_db()
        await _await_oidc_roles()

    asyncio.run(seed())
    _patch_complete_login(
        monkeypatch,
        {"sub": "sub-admin-1", "email": "admin@example.com"},
    )

    response = oidc_client.get(
        "/api/auth/oidc/callback?code=x&state=s",
        follow_redirects=False,
    )
    assert response.status_code == 302
    assert response.headers["location"] == "/"
    assert ACCESS_COOKIE_NAME in response.cookies

    async def assert_admin():
        user = await get_user_by_oidc_sub("sub-admin-1")
        assert user is not None
        role = await get_role(int(user["role_id"]))
        assert role is not None
        assert role["slug"] == "admin"
        assert role["is_system"] == 1

    asyncio.run(assert_admin())
