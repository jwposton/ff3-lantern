"""Public auth configuration endpoints (AUTH-01, D-01, D-03, AUTH-10, AUTH-12)."""

from __future__ import annotations

from typing import Any, Literal
from urllib.parse import urlparse

from auth.access_log import (
    append_login_failed,
    append_login_success,
    append_logout,
    append_oidc_jit_provision,
    append_refresh_reuse,
    append_refresh_success,
)
from auth.config import load_auth_settings
from auth.cookies import (
    ACCESS_COOKIE_NAME,
    REFRESH_COOKIE_NAME,
    attach_session_cookies,
    clear_session_cookies,
)
from auth.oidc import (
    OIDC_TX_COOKIE_NAME,
    OidcError,
    OidcTxError,
    clear_oidc_tx_cookie,
    complete_login,
    start_login,
)
from auth.passwords import hash_password, validate_password_length, verify_password
from auth.rate_limit import LOGIN_RATE_LIMITER
from auth.resources import RESOURCES
from auth.sessions import (
    InvalidRefreshToken,
    ReuseDetected,
    create_session_pair,
    revoke_refresh,
    rotate_refresh,
    validate_access_token,
)
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel
from sidecar_db import (
    ConflictError,
    bind_oidc_sub,
    clear_must_change_password,
    count_enabled_system_admins,
    get_role,
    get_role_by_slug,
    get_user,
    get_user_by_email,
    get_user_by_oidc_sub,
    get_user_by_username,
    get_user_flags,
    insert_user,
    list_role_permissions,
    update_user,
    update_user_last_login,
    update_user_password,
)

router = APIRouter()


class AuthConfigResponse(BaseModel):
    auth_mode: Literal["none", "local", "oidc"]
    secured: bool


class OkResponse(BaseModel):
    ok: bool = True


class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


class AuthMeUser(BaseModel):
    id: int
    username: str
    display_name: str | None
    role_id: int


class AuthMeResponse(BaseModel):
    user: AuthMeUser
    must_change_password: bool
    permissions: dict[str, str]
    is_system_admin: bool


@router.get("/auth/config", response_model=AuthConfigResponse)
async def get_auth_config() -> AuthConfigResponse:
    settings = load_auth_settings()
    return AuthConfigResponse(
        auth_mode=settings.auth_mode,  # type: ignore[arg-type]
        secured=settings.secured,
    )


@router.get("/auth/me", response_model=AuthMeResponse)
async def get_auth_me(request: Request) -> AuthMeResponse:
    settings = load_auth_settings()
    if settings.auth_mode == "none":
        raise HTTPException(status_code=404, detail="Not found")

    user_id = getattr(request.state, "auth_user_id", None)
    if user_id is None:
        raise HTTPException(status_code=401, detail="Not authenticated")

    user = await get_user(int(user_id))
    if user is None or not user["enabled"]:
        raise HTTPException(status_code=401, detail="Not authenticated")

    flags = await get_user_flags(int(user_id))
    must_change = bool(flags and flags["must_change_password"] == 1)

    role = await get_role(user["role_id"])
    if role is None:
        raise HTTPException(status_code=401, detail="Not authenticated")

    if role["is_system"]:
        permissions = {resource: "write" for resource in RESOURCES}
    else:
        rows = await list_role_permissions(role["id"])
        matrix = {row["resource"]: row["level"] for row in rows}
        permissions = {
            resource: matrix.get(resource, "none") for resource in RESOURCES
        }

    return AuthMeResponse(
        user=AuthMeUser(
            id=int(user["id"]),
            username=user["username"],
            display_name=user.get("display_name"),
            role_id=int(user["role_id"]),
        ),
        must_change_password=must_change,
        permissions=permissions,
        is_system_admin=bool(role["is_system"]),
    )


@router.post("/auth/login", response_model=OkResponse)
async def login_local(request: Request, body: LoginRequest) -> JSONResponse:
    settings = load_auth_settings()
    if settings.auth_mode != "local":
        raise HTTPException(status_code=404, detail="Local login not available")

    username = body.username.strip()
    if LOGIN_RATE_LIMITER.is_locked(username):
        raise HTTPException(status_code=429, detail="Too many login attempts")

    user = await get_user_by_username(username)
    password_hash = user.get("password_hash") if user else None
    if (
        user is None
        or not user["enabled"]
        or not password_hash
        or not verify_password(body.password, password_hash)
    ):
        await append_login_failed(request, username)
        LOGIN_RATE_LIMITER.record_failure(username)
        raise HTTPException(status_code=401, detail="Invalid credentials")

    user_id = int(user["id"])
    LOGIN_RATE_LIMITER.clear(username)
    await update_user_last_login(user_id)
    await append_login_success(request, user_id)
    pair = await create_session_pair(user_id)
    response = JSONResponse({"ok": True})
    attach_session_cookies(
        response,
        pair.access,
        pair.refresh,
        secure=settings.cookie_secure,
    )
    return response


@router.post("/auth/change-password", response_model=OkResponse)
async def change_password(request: Request, body: ChangePasswordRequest) -> JSONResponse:
    user_id = getattr(request.state, "auth_user_id", None)
    if user_id is None:
        raise HTTPException(status_code=401, detail="Not authenticated")

    user = await get_user(int(user_id))
    stored_hash = user.get("password_hash") if user else None
    if user is None or not stored_hash:
        raise HTTPException(status_code=401, detail="Not authenticated")

    if not verify_password(body.current_password, stored_hash):
        raise HTTPException(status_code=401, detail="Invalid credentials")

    try:
        validate_password_length(body.new_password)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    await update_user_password(
        int(user_id),
        hash_password(body.new_password),
        must_change_password=0,
    )
    await clear_must_change_password(int(user_id))
    return JSONResponse({"ok": True})


@router.post("/auth/refresh", response_model=OkResponse)
async def refresh_session(request: Request) -> JSONResponse:
    refresh_token = request.cookies.get(REFRESH_COOKIE_NAME)
    if not refresh_token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        pair = await rotate_refresh(refresh_token)
    except ReuseDetected as exc:
        await append_refresh_reuse(request, getattr(exc, "user_id", None))
        raise HTTPException(status_code=401, detail="Not authenticated") from None
    except InvalidRefreshToken:
        raise HTTPException(status_code=401, detail="Not authenticated") from None
    await append_refresh_success(
        request, pair.user_id, session_id=pair.session_id
    )
    settings = load_auth_settings()
    response = JSONResponse({"ok": True})
    attach_session_cookies(
        response,
        pair.access,
        pair.refresh,
        secure=settings.cookie_secure,
    )
    return response


@router.post("/auth/logout", response_model=OkResponse)
async def logout_session(request: Request) -> JSONResponse:
    access_token = request.cookies.get(ACCESS_COOKIE_NAME)
    if access_token:
        user_id = await validate_access_token(access_token)
        if user_id is not None:
            await append_logout(request, user_id)
    refresh_token = request.cookies.get(REFRESH_COOKIE_NAME)
    if refresh_token:
        await revoke_refresh(refresh_token)
    settings = load_auth_settings()
    response = JSONResponse({"ok": True})
    clear_session_cookies(response, secure=settings.cookie_secure)
    return response


def _normalize_email(email: str | None) -> str | None:
    if email is None:
        return None
    normalized = email.strip().lower()
    return normalized or None


def _emails_equal(left: str | None, right: str | None) -> bool:
    a = _normalize_email(left)
    b = _normalize_email(right)
    return a is not None and a == b


async def _oidc_deny(
    request: Request,
    *,
    secure: bool,
    username: str = "",
    email: str | None = None,
    oidc_sub: str | None = None,
) -> RedirectResponse:
    await append_login_failed(
        request,
        username,
        email=email,
        oidc_sub=oidc_sub,
    )
    response = RedirectResponse(url="/login?error=oidc", status_code=302)
    clear_oidc_tx_cookie(response, secure=secure)
    return response


async def _resolve_oidc_user(
    request: Request,
    *,
    sub: str,
    email: str | None,
    auto_provision: bool,
    default_role_slug: str,
    secure: bool,
) -> tuple[dict[str, Any] | None, RedirectResponse | None]:
    """Resolve/bind/JIT OIDC identity. Returns (user, deny_response)."""
    user = await get_user_by_oidc_sub(sub)
    if user is not None:
        return user, None

    normalized_email = _normalize_email(email)
    if normalized_email:
        user = await get_user_by_email(normalized_email)
        if user is not None:
            existing_sub = user.get("oidc_sub")
            if not existing_sub:
                try:
                    await bind_oidc_sub(int(user["id"]), sub)
                except ConflictError:
                    return None, await _oidc_deny(
                        request,
                        secure=secure,
                        username=user.get("username") or normalized_email,
                        email=normalized_email,
                        oidc_sub=sub,
                    )
                refreshed = await get_user(int(user["id"]))
                return refreshed or user, None
            if existing_sub != sub:
                return None, await _oidc_deny(
                    request,
                    secure=secure,
                    username=user.get("username") or normalized_email,
                    email=normalized_email,
                    oidc_sub=sub,
                )
            return user, None

    if not auto_provision:
        return None, await _oidc_deny(
            request,
            secure=secure,
            username=normalized_email or "",
            email=normalized_email,
            oidc_sub=sub,
        )

    # JIT requires email (fail closed when missing).
    if not normalized_email:
        return None, await _oidc_deny(
            request,
            secure=secure,
            username="",
            email=None,
            oidc_sub=sub,
        )

    role = await get_role_by_slug(default_role_slug)
    if role is None:
        return None, await _oidc_deny(
            request,
            secure=secure,
            username=normalized_email,
            email=normalized_email,
            oidc_sub=sub,
        )

    username = normalized_email
    user_data = {
        "username": username,
        "email": normalized_email,
        "oidc_sub": sub,
        "role_id": int(role["id"]),
        "enabled": 1,
        "must_change_password": 0,
        "password_hash": None,
    }
    try:
        user_id = await insert_user(user_data)
    except ConflictError:
        fragment = sub[-8:] if len(sub) >= 8 else sub
        username = f"{normalized_email}.{fragment}"
        user_data["username"] = username
        try:
            user_id = await insert_user(user_data)
        except ConflictError:
            return None, await _oidc_deny(
                request,
                secure=secure,
                username=username,
                email=normalized_email,
                oidc_sub=sub,
            )

    await append_oidc_jit_provision(
        request,
        user_id,
        email=normalized_email,
        oidc_sub=sub,
    )
    created = await get_user(user_id)
    return created, None


@router.get("/auth/oidc/login")
async def oidc_login() -> RedirectResponse:
    settings = load_auth_settings()
    if settings.auth_mode != "oidc":
        raise HTTPException(status_code=404, detail="Not found")

    response = RedirectResponse(url="/", status_code=302)
    try:
        authorize_url = await start_login(settings, response)
    except OidcError as exc:
        raise HTTPException(status_code=502, detail="OIDC login unavailable") from exc

    parsed = urlparse(authorize_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(status_code=502, detail="OIDC login unavailable")
    response.headers["location"] = authorize_url
    return response


@router.get("/auth/oidc/callback")
async def oidc_callback(request: Request) -> RedirectResponse:
    settings = load_auth_settings()
    if settings.auth_mode != "oidc":
        raise HTTPException(status_code=404, detail="Not found")

    secure = settings.cookie_secure
    error = request.query_params.get("error")
    if error:
        return await _oidc_deny(request, secure=secure, username="")

    state = request.query_params.get("state")
    if not state:
        return await _oidc_deny(request, secure=secure, username="")

    tx_cookie = request.cookies.get(OIDC_TX_COOKIE_NAME)
    response = RedirectResponse(url="/", status_code=302)
    try:
        claims = await complete_login(
            settings,
            str(request.url),
            state,
            tx_cookie,
            response=response,
        )
    except (OidcError, OidcTxError):
        return await _oidc_deny(request, secure=secure, username="")

    sub = claims.get("sub")
    if not sub or not isinstance(sub, str):
        return await _oidc_deny(request, secure=secure, username="")

    email_raw = claims.get("email")
    email = email_raw if isinstance(email_raw, str) else None

    user, deny = await _resolve_oidc_user(
        request,
        sub=sub,
        email=email,
        auto_provision=settings.oidc_auto_provision,
        default_role_slug=settings.oidc_default_role_slug,
        secure=secure,
    )
    if deny is not None:
        return deny
    if user is None:
        return await _oidc_deny(
            request,
            secure=secure,
            username=_normalize_email(email) or "",
            email=_normalize_email(email),
            oidc_sub=sub,
        )

    if not user.get("enabled"):
        return await _oidc_deny(
            request,
            secure=secure,
            username=user.get("username") or "",
            email=_normalize_email(user.get("email") or email),
            oidc_sub=sub,
        )

    user_id = int(user["id"])
    normalized_email = _normalize_email(email) or _normalize_email(user.get("email"))

    # Bootstrap admin email (D-05): promote when no system admins exist.
    if (
        settings.bootstrap_admin_email
        and _emails_equal(normalized_email, settings.bootstrap_admin_email)
        and await count_enabled_system_admins() == 0
    ):
        admin_role = await get_role_by_slug("admin")
        if admin_role is not None:
            await update_user(user_id, {"role_id": int(admin_role["id"])})
            refreshed = await get_user(user_id)
            if refreshed is not None:
                user = refreshed

    await update_user_last_login(user_id)
    await append_login_success(request, user_id)
    pair = await create_session_pair(user_id)
    attach_session_cookies(
        response,
        pair.access,
        pair.refresh,
        secure=secure,
    )
    clear_oidc_tx_cookie(response, secure=secure)
    response.headers["location"] = "/"
    return response
