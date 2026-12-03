"""Access log append helpers for auth events (D-15)."""

from __future__ import annotations

import json

from fastapi import Request

from sidecar_db import insert_access_log

ACCESS_LOG_EVENTS = frozenset(
    {
        "login_success",
        "login_failed",
        "logout",
        "refresh_success",
        "refresh_reuse",
        "oidc_jit_provision",
        "permission_denied",
        "user_admin_action",
    }
)


def _client_ip(request: Request) -> str | None:
    if request.client is not None:
        return request.client.host
    return None


def _user_agent(request: Request) -> str | None:
    return request.headers.get("user-agent")


async def append_login_success(request: Request, user_id: int) -> None:
    await insert_access_log(
        "login_success",
        user_id=user_id,
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
    )


async def append_login_failed(
    request: Request,
    username: str,
    *,
    email: str | None = None,
    oidc_sub: str | None = None,
) -> None:
    detail: dict[str, str] = {"username": username}
    if email is not None:
        detail["email"] = email
    if oidc_sub is not None:
        detail["oidc_sub"] = oidc_sub
    await insert_access_log(
        "login_failed",
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
        detail_json=json.dumps(detail),
    )


async def append_oidc_jit_provision(
    request: Request,
    user_id: int,
    *,
    email: str | None = None,
    oidc_sub: str | None = None,
) -> None:
    detail: dict[str, str] = {}
    if email is not None:
        detail["email"] = email
    if oidc_sub is not None:
        detail["oidc_sub"] = oidc_sub
    await insert_access_log(
        "oidc_jit_provision",
        user_id=user_id,
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
        detail_json=json.dumps(detail) if detail else None,
    )


async def append_logout(request: Request, user_id: int) -> None:
    await insert_access_log(
        "logout",
        user_id=user_id,
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
    )


async def append_refresh_success(
    request: Request,
    user_id: int,
    *,
    session_id: int | None = None,
) -> None:
    detail: dict[str, int] = {}
    if session_id is not None:
        detail["session_id"] = session_id
    await insert_access_log(
        "refresh_success",
        user_id=user_id,
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
        detail_json=json.dumps(detail) if detail else None,
    )


async def append_refresh_reuse(
    request: Request,
    user_id: int | None,
    *,
    session_id: int | None = None,
) -> None:
    detail: dict[str, int | str] = {"reason": "reuse"}
    if session_id is not None:
        detail["session_id"] = session_id
    await insert_access_log(
        "refresh_reuse",
        user_id=user_id,
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
        detail_json=json.dumps(detail),
    )


async def append_user_admin_action(
    request: Request,
    *,
    actor_user_id: int,
    target_user_id: int,
    action: str,
    role_id: int | None = None,
    enabled: bool | None = None,
) -> None:
    detail: dict[str, int | str | bool] = {
        "action": action,
        "target_user_id": target_user_id,
    }
    if role_id is not None:
        detail["role_id"] = role_id
    if enabled is not None:
        detail["enabled"] = enabled
    await insert_access_log(
        "user_admin_action",
        user_id=target_user_id,
        actor_user_id=actor_user_id,
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
        detail_json=json.dumps(detail),
    )


async def append_permission_denied(
    request: Request,
    user_id: int,
    *,
    resource: str,
    action: str,
    required_level: str,
) -> None:
    await insert_access_log(
        "permission_denied",
        user_id=user_id,
        ip_address=_client_ip(request),
        user_agent=_user_agent(request),
        detail_json=json.dumps(
            {
                "resource": resource,
                "action": action,
                "required_level": required_level,
                "path": request.url.path,
            }
        ),
    )
