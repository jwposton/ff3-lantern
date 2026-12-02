"""Authlib PKCE OIDC client and signed transaction cookie (AUTH-12, D-02, D-08)."""

from __future__ import annotations

import time
from typing import Any

import httpx
from authlib.common.security import generate_token
from authlib.integrations.httpx_client import AsyncOAuth2Client
from authlib.jose import JsonWebKey, jwt
from authlib.oidc.core import CodeIDToken
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from starlette.responses import Response

from auth.config import AuthSettings

OIDC_TX_COOKIE_NAME = "ff3lantern_oidc"
OIDC_TX_MAX_AGE = 600
_OIDC_TX_SALT = "ff3lantern-oidc-tx"
# Mirror auth.cookies session cookie attrs (httponly, samesite=lax, path=/).
_COOKIE_ATTRS = {
    "httponly": True,
    "samesite": "lax",
    "path": "/",
}

# Process-lifetime OpenID discovery cache keyed by normalized issuer.
_metadata_cache: dict[str, dict[str, Any]] = {}


class OidcError(Exception):
    """Base error for OIDC client failures."""


class OidcTxError(OidcError):
    """Transaction cookie missing, expired, tampered, or state mismatch."""


def _normalize_issuer(issuer: str) -> str:
    return issuer.rstrip("/")


def _serializer(secret: str) -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(secret, salt=_OIDC_TX_SALT)


def attach_oidc_tx_cookie(
    response: Response,
    payload: dict[str, Any],
    *,
    secure: bool,
    secret: str,
) -> None:
    token = _serializer(secret).dumps(payload)
    response.set_cookie(
        OIDC_TX_COOKIE_NAME,
        token,
        max_age=OIDC_TX_MAX_AGE,
        secure=secure,
        **_COOKIE_ATTRS,
    )


def clear_oidc_tx_cookie(response: Response, *, secure: bool) -> None:
    response.delete_cookie(OIDC_TX_COOKIE_NAME, secure=secure, **_COOKIE_ATTRS)


def load_and_clear_oidc_tx_cookie(
    cookie_value: str | None,
    *,
    expected_state: str,
    secret: str,
    response: Response,
    secure: bool,
) -> dict[str, Any]:
    """Verify signed tx cookie, require state match, then clear cookie on response."""
    clear_oidc_tx_cookie(response, secure=secure)
    if not cookie_value:
        raise OidcTxError("missing oidc transaction cookie")
    try:
        payload = _serializer(secret).loads(cookie_value, max_age=OIDC_TX_MAX_AGE)
    except SignatureExpired as exc:
        raise OidcTxError("oidc transaction cookie expired") from exc
    except BadSignature as exc:
        raise OidcTxError("oidc transaction cookie invalid") from exc
    if not isinstance(payload, dict):
        raise OidcTxError("oidc transaction cookie payload invalid")
    if payload.get("state") != expected_state:
        raise OidcTxError("oidc state mismatch")
    for key in ("nonce", "code_verifier"):
        if not payload.get(key):
            raise OidcTxError(f"oidc transaction cookie missing {key}")
    return payload


def _make_http_client(
    *, transport: httpx.AsyncBaseTransport | None = None
) -> httpx.AsyncClient:
    kwargs: dict[str, Any] = {"timeout": 30.0}
    if transport is not None:
        kwargs["transport"] = transport
    return httpx.AsyncClient(**kwargs)


async def get_oidc_metadata(
    issuer: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Fetch and cache OpenID Provider metadata for issuer."""
    key = _normalize_issuer(issuer)
    cached = _metadata_cache.get(key)
    if cached is not None:
        return cached

    discovery_url = f"{key}/.well-known/openid-configuration"
    if client is not None:
        resp = await client.get(discovery_url)
        resp.raise_for_status()
        metadata = resp.json()
    else:
        async with _make_http_client(transport=transport) as http:
            resp = await http.get(discovery_url)
            resp.raise_for_status()
            metadata = resp.json()

    if not isinstance(metadata, dict):
        raise OidcError("openid configuration response invalid")
    _metadata_cache[key] = metadata
    return metadata


def clear_oidc_metadata_cache() -> None:
    """Test helper: drop process-lifetime discovery cache."""
    _metadata_cache.clear()


def _oauth_client(
    settings: AuthSettings,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncOAuth2Client:
    kwargs: dict[str, Any] = {
        "client_id": settings.oidc_client_id,
        "client_secret": settings.oidc_client_secret,
        "scope": settings.oidc_scopes,
        "redirect_uri": settings.oidc_redirect_uri,
        "code_challenge_method": "S256",
        "timeout": 30.0,
    }
    if transport is not None:
        kwargs["transport"] = transport
    return AsyncOAuth2Client(**kwargs)


async def start_login(
    settings: AuthSettings,
    response: Response,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Build Authorization Code + PKCE S256 URL and set signed tx cookie."""
    if not settings.oidc_issuer or not settings.oidc_client_secret:
        raise OidcError("oidc settings incomplete")

    metadata = await get_oidc_metadata(settings.oidc_issuer, transport=transport)
    authorization_endpoint = metadata.get("authorization_endpoint")
    if not authorization_endpoint:
        raise OidcError("authorization_endpoint missing from discovery")

    code_verifier = generate_token(48)
    nonce = generate_token()
    client = _oauth_client(settings, transport=transport)
    try:
        authorize_url, state = client.create_authorization_url(
            authorization_endpoint,
            code_verifier=code_verifier,
            nonce=nonce,
        )
    finally:
        await client.aclose()

    attach_oidc_tx_cookie(
        response,
        {
            "state": state,
            "nonce": nonce,
            "code_verifier": code_verifier,
            "created_at": int(time.time()),
        },
        secure=settings.cookie_secure,
        secret=settings.oidc_client_secret,
    )
    return authorize_url


async def _fetch_jwks(
    jwks_uri: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> Any:
    async with _make_http_client(transport=transport) as http:
        resp = await http.get(jwks_uri)
        resp.raise_for_status()
        return JsonWebKey.import_key_set(resp.json())


async def complete_login(
    settings: AuthSettings,
    request_url: str,
    state_from_query: str,
    tx_cookie_value: str | None,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    response: Response | None = None,
) -> dict[str, Any]:
    """Exchange authorization code, validate id_token, return claims (require sub)."""
    if (
        not settings.oidc_issuer
        or not settings.oidc_client_id
        or not settings.oidc_client_secret
    ):
        raise OidcError("oidc settings incomplete")

    clear_response = response if response is not None else Response()
    tx = load_and_clear_oidc_tx_cookie(
        tx_cookie_value,
        expected_state=state_from_query,
        secret=settings.oidc_client_secret,
        response=clear_response,
        secure=settings.cookie_secure,
    )

    metadata = await get_oidc_metadata(settings.oidc_issuer, transport=transport)
    token_endpoint = metadata.get("token_endpoint")
    jwks_uri = metadata.get("jwks_uri")
    if not token_endpoint or not jwks_uri:
        raise OidcError("token_endpoint or jwks_uri missing from discovery")

    client = _oauth_client(settings, transport=transport)
    try:
        token = await client.fetch_token(
            token_endpoint,
            authorization_response=request_url,
            code_verifier=tx["code_verifier"],
            state=tx["state"],
        )
    finally:
        await client.aclose()

    id_token = token.get("id_token") if isinstance(token, dict) else None
    if not id_token:
        raise OidcError("token response missing id_token")

    key_set = await _fetch_jwks(jwks_uri, transport=transport)
    claims = jwt.decode(
        id_token,
        key_set,
        claims_cls=CodeIDToken,
        claims_options={
            "iss": {"essential": True, "value": _normalize_issuer(settings.oidc_issuer)},
            "aud": {"essential": True, "value": settings.oidc_client_id},
        },
        claims_params={"nonce": tx["nonce"]},
    )
    claims.validate()

    if not claims.get("sub"):
        raise OidcError("id_token missing sub")

    result: dict[str, Any] = dict(claims)
    return result
