"""Payment worksheet REST API (PAY-02, PAY-03)."""

from __future__ import annotations

import json
import os
import re
import uuid
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

import app_clock
import firefly_reference_cache
import profile_store
from firefly_client import firefly_public_base_url
import sidecar_db
from auth.dependencies import require_bill_register_permission, require_permission
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, field_validator

from firefly_client import FireflyClient
from payment_worksheet_promo import validate_promo_bundle
from payment_worksheet_profiles import (
    current_month_key,
    is_credit_card_asset,
    is_funding_bucket_eligible_summary,
    patch_worksheet_refresh_liability_profile,
    patch_worksheet_refresh_profile,
)
from payment_worksheet_bill_suggestions import (
    LOOKBACK_CHOICES,
    _lookback_period_start,
    fetch_bill_suggestion_transactions,
    fetch_bill_suggestions,
    resolve_suggestion_destination_name,
)
from payment_worksheet_bills import (
    BILL_GROUP_SECTIONS,
    BillRegistrationError,
    RegisterBillBody,
    bill_registration_http_detail,
    build_dependents_payload,
    detect_rule_link_sync,
    discover_link_rule_id,
    register_bill,
    repair_link_rule_for_bill,
    serialize_bill_registry_for_edit,
    sync_registry_row_label_if_drifted,
    update_registered_bill_firefly,
    validate_portal_url,
    validate_registry_bill_group_update,
    validate_registry_external_link_update,
    normalize_external_link_id,
    _validate_external_link_exists,
)
from loan_journal_splits import count_liability_anchor_journals
from loan_split_infer import infer_loan_profile, merge_inferred_profile
from payment_worksheet_bill_forecast import compute_intermittent_bill_forecast
from payment_worksheet_bill_history import (
    bill_history_date_window,
    compute_bill_history_stats,
    parse_history_query_date_range,
)
from payment_worksheet_cc_history import (
    cc_history_date_window,
    compute_cc_history_stats,
    splits_to_cc_history_transactions,
)
from payment_worksheet_compute import _row_type_from_key, _resolve_external_link, bill_row_key, build_worksheet_envelope
from payment_worksheet_history import enrich_past_month_envelope
from payment_worksheet_liabilities import (
    compute_liability_display_fields,
    draft_planned_amount,
    is_liability_account,
    is_liability_summary,
)
from payment_worksheet_liability_history import (
    build_liability_history_transactions,
    compute_liability_history_stats,
    liability_history_date_window,
)
from payment_worksheet_profiles import _due_day_from_monthly_payment_date
from payment_worksheet_refresh import fee_categories, interest_categories, run_refresh

router = APIRouter()


def payment_worksheet_enabled() -> bool:
    return (
        os.environ.get("FF3LANTERN_PAYMENT_WORKSHEET_ENABLED", "").strip().lower()
        in ("1", "true", "yes")
    )


def require_payment_worksheet() -> None:
    if not payment_worksheet_enabled():
        raise HTTPException(
            status_code=404, detail="Payment worksheet is not enabled."
        )


def _resolve_history_query_range(
    start: str | None,
    end: str | None,
    *,
    default_window,
    today: date,
) -> tuple[str, str, str | None, str | None]:
    """Return fetch window and optional custom stats range from query params."""
    if start is None and end is None:
        fetch_start, fetch_end = default_window(today)
        return fetch_start, fetch_end, None, None
    if start is None or end is None:
        raise HTTPException(
            status_code=422,
            detail="Both start and end are required when filtering by date.",
        )
    try:
        range_start, range_end = parse_history_query_date_range(start, end)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return range_start, range_end, range_start, range_end


def get_firefly_client() -> FireflyClient:
    return FireflyClient()


async def _validate_bucket_firefly_account_ids(
    client: FireflyClient, account_ids: list[str]
) -> None:
    if not account_ids:
        return
    accounts = await client.fetch_accounts()
    for account_id in account_ids:
        summary = accounts.get(account_id)
        if summary is None:
            raise HTTPException(
                status_code=422,
                detail=f"Unknown Firefly account id: {account_id}",
            )
        if not is_funding_bucket_eligible_summary(summary):
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Account {account_id} cannot fund a bucket; "
                    "use checking or savings asset accounts only."
                ),
            )


class FundingBucketBody(BaseModel):
    id: str | None = None
    label: str | None = None
    sort_order: int | None = None
    firefly_account_ids: list[str] | None = None
    external_link_id: str | None = None

    @field_validator("label")
    @classmethod
    def label_non_empty(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("label must be non-empty")
        return stripped

    @field_validator("firefly_account_ids")
    @classmethod
    def firefly_account_ids_non_empty_strings(
        cls, value: list[str] | None
    ) -> list[str] | None:
        if value is None:
            return None
        for account_id in value:
            if not isinstance(account_id, str) or not account_id.strip():
                raise ValueError("firefly_account_ids must be non-empty strings")
        return value


class FundingBucketRow(BaseModel):
    id: str
    label: str
    sort_order: int
    firefly_account_ids: list[str]
    external_link_id: str | None = None
    external_link: dict[str, str] | None = None


class BillGroupCreateBody(BaseModel):
    label: str
    sort_order: int = 0

    @field_validator("label")
    @classmethod
    def label_non_empty(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("label must be non-empty")
        return stripped


class BillGroupPatchBody(BaseModel):
    label: str | None = None
    sort_order: int | None = None
    member_ids: list[int] | None = None

    @field_validator("label")
    @classmethod
    def label_non_empty_when_set(cls, value: str | None) -> str | None:
        if value is None:
            return value
        stripped = value.strip()
        if not stripped:
            raise ValueError("label must be non-empty")
        return stripped


class BillGroupMemberRow(BaseModel):
    registry_id: int
    row_label: str | None
    show_in_group: bool


class BillGroupRow(BaseModel):
    id: str
    label: str
    sort_order: int
    member_count: int
    visible_count: int
    members: list[BillGroupMemberRow]


class ExternalLinkCreateBody(BaseModel):
    label: str
    url: str

    @field_validator("label")
    @classmethod
    def label_non_empty(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("label must be non-empty")
        return stripped

    @field_validator("url")
    @classmethod
    def url_https_only(cls, value: str) -> str:
        return validate_portal_url(value)


class ExternalLinkPatchBody(BaseModel):
    label: str | None = None
    url: str | None = None

    @field_validator("label")
    @classmethod
    def label_non_empty_when_set(cls, value: str | None) -> str | None:
        if value is None:
            return value
        stripped = value.strip()
        if not stripped:
            raise ValueError("label must be non-empty")
        return stripped

    @field_validator("url")
    @classmethod
    def url_https_only_when_set(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return validate_portal_url(value)


class ExternalLinkAssignmentsBody(BaseModel):
    bill_registry_ids: list[int] = []
    account_ids: list[str] = []

    @field_validator("account_ids")
    @classmethod
    def account_ids_non_empty(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for account_id in value:
            stripped = account_id.strip()
            if not stripped:
                raise ValueError("account_ids must be non-empty strings")
            cleaned.append(stripped)
        return cleaned


class ExternalLinkRow(BaseModel):
    id: str
    label: str
    url: str
    dependents: dict[str, int]


class PaymentWorksheetBody(BaseModel):
    included: bool | None = None
    worksheet_section: str | None = None
    funding_bucket_key: str | None = None
    credit_limit: str | None = None
    default_planned_payment: str | None = None
    apr_percent: str | None = None
    special_apr_percent: str | None = None
    special_apr_start: str | None = None
    special_apr_end: str | None = None
    payment_due_day: str | None = None
    sort_order: int | None = None
    external_link_id: str | None = None


_PROFILE_FIELD_KEYS = frozenset(
    {
        "included",
        "worksheet_section",
        "funding_bucket_key",
        "credit_limit",
        "default_planned_payment",
        "apr_percent",
        "special_apr_percent",
        "special_apr_start",
        "special_apr_end",
        "payment_due_day",
        "sort_order",
    }
)


def _validate_due_day(value: str) -> str:
    try:
        day = int(str(value).strip())
    except ValueError:
        raise HTTPException(status_code=422, detail="invalid payment_due_day") from None
    if day < 1 or day > 31:
        raise HTTPException(
            status_code=422, detail="payment_due_day must be between 1 and 31."
        )
    return str(day)


class BucketBalanceBody(BaseModel):
    user_balance: str
    reset_to_reported: bool = False


class RowStateBody(BaseModel):
    planned_amount: str | None = None
    amount_due: str | None = None
    paid_at: str | None = None
    clear_paid: bool = False
    clear_planned_override: bool = False
    clear_amount_due_override: bool = False


class UpdateBillRegistryBody(BaseModel):
    worksheet_section: str | None = None
    payment_rail: str | None = None
    funding_bucket_key: str | None = None
    credit_card_account_id: str | None = None
    row_label: str | None = None
    amount_mode: str | None = None
    name: str | None = None
    amount_min: str | None = None
    amount_max: str | None = None
    repeat_freq: str | None = None
    bill_group_id: str | None = None
    show_in_group: bool | None = None
    external_link_id: str | None = None


def _validate_month(month: str) -> str:
    if len(month) != 7 or month[4] != "-":
        raise HTTPException(status_code=422, detail="month must be YYYY-MM.")
    return month


def _require_current_month(month: str) -> None:
    if month != current_month_key():
        raise HTTPException(
            status_code=409,
            detail="Past months are read-only.",
        )


def _validate_amount(value: str, field_name: str) -> str:
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise HTTPException(status_code=422, detail=f"invalid {field_name}") from None
    return f"{amount.quantize(Decimal('0.01'))}"


def _row_from_db(
    row: dict,
    *,
    links_by_id: dict[str, dict[str, str]] | None = None,
) -> FundingBucketRow:
    link_id = row.get("external_link_id")
    external_link = None
    if link_id and links_by_id is not None:
        link_row = links_by_id.get(link_id)
        if link_row is not None:
            external_link = {
                "id": link_row["id"],
                "label": link_row["label"],
                "url": link_row["url"],
            }
    return FundingBucketRow(
        id=row["id"],
        label=row["label"],
        sort_order=row["sort_order"],
        firefly_account_ids=row["firefly_account_ids"],
        external_link_id=link_id,
        external_link=external_link,
    )


def _slugify_label(label: str) -> str:
    text = label.strip().lower()
    text = re.sub(r"[^a-z0-9]+", "-", text)
    return text.strip("-")[:64].strip("-")


async def _allocate_bill_group_id(label: str, sort_order: int) -> str:
    base = _slugify_label(label) or "group"
    for attempt in range(100):
        candidate = base if attempt == 0 else f"{base}-{attempt + 1}"
        try:
            await sidecar_db.insert_bill_group_if_absent(
                id=candidate,
                label=label,
                sort_order=sort_order,
            )
            return candidate
        except sidecar_db.ConflictError:
            continue
    raise HTTPException(status_code=500, detail="Failed to allocate group id.")


async def _enrich_bill_group(row: dict) -> BillGroupRow:
    members_raw = await sidecar_db.list_bill_group_members(row["id"])
    members = [BillGroupMemberRow(**member) for member in members_raw]
    return BillGroupRow(
        id=row["id"],
        label=row["label"],
        sort_order=row["sort_order"],
        member_count=len(members),
        visible_count=sum(1 for member in members if member.show_in_group),
        members=members,
    )


async def _allocate_external_link_id(label: str, url: str) -> str:
    base = _slugify_label(label) or "link"
    for attempt in range(100):
        candidate = base if attempt == 0 else f"{base}-{attempt + 1}"
        try:
            await sidecar_db.insert_external_link_if_absent(
                id=candidate,
                label=label,
                url=url,
            )
            return candidate
        except sidecar_db.ConflictError:
            continue
    raise HTTPException(status_code=500, detail="Failed to allocate external link id.")


async def _enrich_external_link(row: dict) -> ExternalLinkRow:
    deps = await sidecar_db.count_external_link_dependents(row["id"])
    return ExternalLinkRow(
        id=row["id"],
        label=row["label"],
        url=row["url"],
        dependents=build_dependents_payload(**deps),
    )


async def _validate_bill_group_member_ids(
    member_ids: list[int],
    group_id: str,
) -> None:
    if not member_ids:
        return

    sections: list[str] = []
    for registry_id in member_ids:
        row = await sidecar_db.get_worksheet_registry(registry_id)
        if row is None:
            raise HTTPException(
                status_code=422,
                detail=f"Unknown registry id: {registry_id}",
            )
        section = row.get("worksheet_section")
        if section not in BILL_GROUP_SECTIONS:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Registry row {registry_id} cannot join a bill group "
                    f"(worksheet_section must be bills or liabilities)."
                ),
            )
        sections.append(str(section))

    if len(set(sections)) > 1:
        raise HTTPException(
            status_code=422,
            detail=(
                "All bill group members must belong to the same worksheet section "
                "(Bills or Liabilities)."
            ),
        )

    required_section = sections[0]

    for registry_id in member_ids:
        row = await sidecar_db.get_worksheet_registry(registry_id)
        if row is None:
            continue
        if str(row.get("worksheet_section") or "") != required_section:
            raise HTTPException(
                status_code=422,
                detail=(
                    "All bill group members must belong to the same worksheet section "
                    "(Bills or Liabilities)."
                ),
            )


@router.get("/payment-run")
async def get_payment_worksheet(
    month: str | None = None,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_worksheet", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    target_month = _validate_month(month or current_month_key())
    envelope = await build_worksheet_envelope(target_month)
    if target_month != current_month_key():
        envelope = await enrich_past_month_envelope(client, envelope, target_month)
    base = firefly_public_base_url()
    if base:
        envelope["firefly_base_url"] = base
    return envelope


@router.put("/payment-run/buckets/{bucket_id}/balance")
async def update_bucket_balance(
    bucket_id: str,
    body: BucketBalanceBody,
    month: str | None = None,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_worksheet", "write")),
):
    target_month = _validate_month(month or current_month_key())
    _require_current_month(target_month)
    existing_bucket = await sidecar_db.get_funding_bucket(bucket_id)
    if existing_bucket is None:
        raise HTTPException(status_code=404, detail="Bucket not found.")

    if body.reset_to_reported:
        refresh_row = await sidecar_db.get_worksheet_refresh(target_month)
        if refresh_row is None:
            user_balance = "0.00"
        else:
            balances = json.loads(refresh_row["balances_json"])
            reported = (
                balances.get("buckets", {})
                .get(bucket_id, {})
                .get("reported_balance", "0.00")
            )
            user_balance = str(reported)
        user_balance_override = 0
    else:
        user_balance = _validate_amount(body.user_balance, "user_balance")
        user_balance_override = 1

    await sidecar_db.upsert_bucket_balance(
        bucket_key=bucket_id,
        month=target_month,
        user_balance=user_balance,
        user_balance_override=user_balance_override,
    )
    return {
        "bucket_key": bucket_id,
        "month": target_month,
        "user_balance": user_balance,
        "user_balance_override": bool(user_balance_override),
    }


@router.put("/payment-run/rows/{row_key}")
async def update_row_state(
    row_key: str,
    body: RowStateBody,
    month: str | None = None,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_worksheet", "write")),
):
    target_month = _validate_month(month or current_month_key())
    _require_current_month(target_month)
    existing_rows = await sidecar_db.get_worksheet_state_for_month(target_month)
    existing = next((row for row in existing_rows if row["row_key"] == row_key), None)

    planned_amount = existing["planned_amount"] if existing else "0.00"
    planned_override = (
        int(existing["planned_amount_override"]) if existing else 0
    )
    amount_due = existing["amount_due"] if existing else "0.00"
    amount_due_override = int(existing["amount_due_override"]) if existing else 0
    paid_at = existing["paid_at"] if existing else None

    updates = body.model_dump(exclude_unset=True)
    if "planned_amount" in updates and updates["planned_amount"] is not None:
        planned_amount = _validate_amount(updates["planned_amount"], "planned_amount")
    if body.clear_planned_override:
        planned_override = 0
    elif "planned_amount" in updates and updates["planned_amount"] is not None:
        planned_override = 1

    if body.clear_amount_due_override:
        amount_due_override = 0
    elif "amount_due" in updates and updates["amount_due"] is not None:
        amount_due = _validate_amount(updates["amount_due"], "amount_due")
        amount_due_override = 1

    if body.clear_paid:
        paid_at = None
    elif "paid_at" in updates:
        paid_at = updates["paid_at"]

    await sidecar_db.upsert_worksheet_state_row(
        row_key=row_key,
        row_type=_row_type_from_key(row_key),
        month=target_month,
        planned_amount=planned_amount,
        planned_amount_override=planned_override,
        amount_due=amount_due,
        amount_due_override=amount_due_override,
        paid_at=paid_at,
    )
    return {
        "row_key": row_key,
        "month": target_month,
        "planned_amount": planned_amount,
        "amount_due": amount_due,
        "amount_due_override": bool(amount_due_override),
        "paid_at": paid_at,
    }


@router.post("/payment-run/refresh")
async def refresh_payment_worksheet(
    month: str | None = None,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_worksheet", "refresh")),
    client: FireflyClient = Depends(get_firefly_client),
):
    target_month = month or current_month_key()
    _validate_month(target_month)
    _require_current_month(target_month)
    return await run_refresh(client, target_month)


@router.get("/payment-run/buckets")
async def list_buckets(
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "read")),
):
    rows = await sidecar_db.list_funding_buckets()
    link_ids = [
        row["external_link_id"]
        for row in rows
        if row.get("external_link_id")
    ]
    links_by_id = await sidecar_db.get_external_links_by_ids(link_ids)
    return {
        "data": [
            _row_from_db(row, links_by_id=links_by_id).model_dump() for row in rows
        ]
    }


@router.post("/payment-run/buckets")
async def create_bucket(
    body: FundingBucketBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    bucket_id = (body.id or "").strip() or uuid.uuid4().hex
    if not body.label:
        raise HTTPException(status_code=422, detail="label is required.")
    await _validate_bucket_firefly_account_ids(
        client, body.firefly_account_ids or []
    )
    external_link_id = normalize_external_link_id(body.external_link_id)
    if external_link_id:
        try:
            await _validate_external_link_exists(external_link_id)
        except BillRegistrationError as exc:
            raise HTTPException(
                status_code=exc.status_code, detail=exc.detail
            ) from exc
    await sidecar_db.upsert_funding_bucket(
        id=bucket_id,
        label=body.label,
        sort_order=body.sort_order if body.sort_order is not None else 0,
        firefly_account_ids=body.firefly_account_ids or [],
        external_link_id=external_link_id,
    )
    row = await sidecar_db.get_funding_bucket(bucket_id)
    if row is None:
        raise HTTPException(status_code=500, detail="Failed to create bucket.")
    return _row_from_db(row).model_dump()


@router.put("/payment-run/buckets/{bucket_id}")
async def update_bucket(
    bucket_id: str,
    body: FundingBucketBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    existing = await sidecar_db.get_funding_bucket(bucket_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Bucket not found.")
    updates = body.model_dump(exclude_unset=True)
    label = updates.get("label", existing["label"])
    sort_order = updates.get("sort_order", existing["sort_order"])
    firefly_account_ids = updates.get(
        "firefly_account_ids", existing["firefly_account_ids"]
    )
    external_link_id = existing.get("external_link_id")
    if "external_link_id" in updates:
        external_link_id = normalize_external_link_id(updates["external_link_id"])
        if external_link_id:
            try:
                await _validate_external_link_exists(external_link_id)
            except BillRegistrationError as exc:
                raise HTTPException(
                    status_code=exc.status_code, detail=exc.detail
                ) from exc
    await _validate_bucket_firefly_account_ids(client, firefly_account_ids)
    await sidecar_db.upsert_funding_bucket(
        id=bucket_id,
        label=label,
        sort_order=sort_order,
        firefly_account_ids=firefly_account_ids,
        external_link_id=external_link_id,
    )
    row = await sidecar_db.get_funding_bucket(bucket_id)
    if row is None:
        raise HTTPException(status_code=500, detail="Failed to update bucket.")
    return _row_from_db(row).model_dump()


@router.delete("/payment-run/buckets/{bucket_id}")
async def delete_bucket(
    bucket_id: str,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
):
    existing = await sidecar_db.get_funding_bucket(bucket_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Bucket not found.")
    await sidecar_db.delete_funding_bucket(bucket_id)
    return {"ok": True}


@router.get("/payment-run/bill-groups")
async def list_bill_groups_route(
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "read")),
):
    rows = await sidecar_db.list_bill_groups()
    enriched = [await _enrich_bill_group(row) for row in rows]
    return {"data": [row.model_dump() for row in enriched]}


@router.post("/payment-run/bill-groups")
async def create_bill_group(
    body: BillGroupCreateBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
):
    group_id = await _allocate_bill_group_id(body.label, body.sort_order)
    row = await sidecar_db.get_bill_group(group_id)
    if row is None:
        raise HTTPException(status_code=500, detail="Failed to create group.")
    return (await _enrich_bill_group(row)).model_dump()


@router.patch("/payment-run/bill-groups/{group_id}")
async def patch_bill_group(
    group_id: str,
    body: BillGroupPatchBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
):
    existing = await sidecar_db.get_bill_group(group_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    updates = body.model_dump(exclude_unset=True)
    member_ids_update: list[int] | None = None
    if "member_ids" in updates:
        member_ids = updates.pop("member_ids")
        if member_ids is None:
            raise HTTPException(
                status_code=422,
                detail="member_ids must be an array when provided.",
            )
        await _validate_bill_group_member_ids(member_ids, group_id)
        member_ids_update = member_ids
    if member_ids_update is not None or updates:
        await sidecar_db.patch_bill_group(
            group_id,
            label=updates.get("label", existing["label"]),
            sort_order=updates.get("sort_order", existing["sort_order"]),
            member_ids=member_ids_update,
        )
    row = await sidecar_db.get_bill_group(group_id)
    if row is None:
        raise HTTPException(status_code=500, detail="Failed to update group.")
    return (await _enrich_bill_group(row)).model_dump()


@router.delete("/payment-run/bill-groups/{group_id}")
async def delete_bill_group_route(
    group_id: str,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
):
    existing = await sidecar_db.get_bill_group(group_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    await sidecar_db.delete_bill_group(group_id)
    return {"ok": True}


def _is_credit_card_summary(summary: dict[str, Any]) -> bool:
    return (
        summary.get("type") == "Asset account"
        and summary.get("role") == "Credit card"
    )


def _external_link_target(
    *,
    entity_id: str,
    kind: str,
    label: str,
    external_link_id: str | None,
    labels_by_id: dict[str, str],
) -> dict[str, Any]:
    return {
        "id": entity_id,
        "kind": kind,
        "label": label,
        "external_link_id": external_link_id,
        "external_link_label": (
            labels_by_id.get(external_link_id) if external_link_id else None
        ),
    }


async def _load_external_link_accounts(
    client: FireflyClient,
) -> dict[str, dict[str, Any]]:
    try:
        return await client.fetch_accounts()
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def build_external_link_targets(
    client: FireflyClient,
) -> dict[str, list[dict[str, Any]]]:
    accounts = await _load_external_link_accounts(client)
    labels_by_id = {
        row["id"]: row["label"] for row in await sidecar_db.list_external_links()
    }
    account_links = {
        row["account_id"]: row["external_link_id"]
        for row in await sidecar_db.list_worksheet_account_links()
    }
    bills: list[dict[str, Any]] = []
    liabilities: list[dict[str, Any]] = []
    for row in await sidecar_db.list_worksheet_registry():
        if not row.get("firefly_bill_id"):
            continue
        section = row.get("worksheet_section")
        if section not in ("bills", "liabilities"):
            continue
        label = (row.get("row_label") or "").strip() or str(row["firefly_bill_id"])
        target = _external_link_target(
            entity_id=str(row["id"]),
            kind="bill",
            label=label,
            external_link_id=row.get("external_link_id"),
            labels_by_id=labels_by_id,
        )
        if section == "bills":
            bills.append(target)
        else:
            liabilities.append(target)
    credit_cards: list[dict[str, Any]] = []
    for account_id, summary in accounts.items():
        name = (summary.get("name") or "").strip() or str(account_id)
        target = _external_link_target(
            entity_id=str(account_id),
            kind="account",
            label=name,
            external_link_id=account_links.get(str(account_id)),
            labels_by_id=labels_by_id,
        )
        if _is_credit_card_summary(summary):
            credit_cards.append(target)
        elif is_liability_summary(summary):
            liabilities.append(target)
    for group in (bills, liabilities, credit_cards):
        group.sort(key=lambda item: item["label"].casefold())
    return {
        "bills": bills,
        "liabilities": liabilities,
        "credit_cards": credit_cards,
    }


async def replace_external_link_assignments(
    link_id: str,
    body: ExternalLinkAssignmentsBody,
    client: FireflyClient,
) -> None:
    accounts = await _load_external_link_accounts(client)
    registry = await sidecar_db.list_worksheet_registry()
    registry_by_id = {row["id"]: row for row in registry}
    for registry_id in set(body.bill_registry_ids):
        row = registry_by_id.get(registry_id)
        if (
            row is None
            or not row.get("firefly_bill_id")
            or row.get("worksheet_section") not in ("bills", "liabilities")
        ):
            raise HTTPException(
                status_code=422,
                detail=f"Bill {registry_id} cannot be assigned to an external link.",
            )
    eligible_accounts = {
        str(account_id)
        for account_id, summary in accounts.items()
        if _is_credit_card_summary(summary) or is_liability_summary(summary)
    }
    desired_accounts = set(body.account_ids)
    unknown = sorted(desired_accounts - eligible_accounts)
    if unknown:
        raise HTTPException(
            status_code=422,
            detail=f"Account {unknown[0]} is not a credit card or liability.",
        )
    desired_bills = set(body.bill_registry_ids)
    for row in registry:
        if row.get("worksheet_section") not in ("bills", "liabilities"):
            continue
        if not row.get("firefly_bill_id"):
            continue
        current = row.get("external_link_id")
        should = row["id"] in desired_bills
        if should and current != link_id:
            await sidecar_db.update_worksheet_registry(
                row["id"], {"external_link_id": link_id}
            )
        elif not should and current == link_id:
            await sidecar_db.update_worksheet_registry(
                row["id"], {"external_link_id": None}
            )
    account_links = {
        row["account_id"]: row["external_link_id"]
        for row in await sidecar_db.list_worksheet_account_links()
    }
    for account_id in eligible_accounts:
        current = account_links.get(account_id)
        should = account_id in desired_accounts
        if should and current != link_id:
            await sidecar_db.upsert_worksheet_account_link(account_id, link_id)
        elif not should and current == link_id:
            await sidecar_db.upsert_worksheet_account_link(account_id, None)


@router.get("/payment-run/external-links/targets")
async def list_external_link_targets(
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    return await build_external_link_targets(client)


@router.get("/payment-run/external-links")
async def list_external_links_route(
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "read")),
):
    rows = await sidecar_db.list_external_links()
    enriched = [await _enrich_external_link(row) for row in rows]
    return {"data": [row.model_dump() for row in enriched]}


@router.get("/payment-run/external-links/{link_id}")
async def get_external_link_route(
    link_id: str,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "read")),
):
    row = await sidecar_db.get_external_link(link_id)
    if row is None:
        raise HTTPException(status_code=404, detail="External link not found.")
    return (await _enrich_external_link(row)).model_dump()


@router.post("/payment-run/external-links")
async def create_external_link(
    body: ExternalLinkCreateBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
):
    link_id = await _allocate_external_link_id(body.label, body.url)
    row = await sidecar_db.get_external_link(link_id)
    if row is None:
        raise HTTPException(status_code=500, detail="Failed to create external link.")
    return (await _enrich_external_link(row)).model_dump()


@router.patch("/payment-run/external-links/{link_id}")
async def patch_external_link_route(
    link_id: str,
    body: ExternalLinkPatchBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
):
    existing = await sidecar_db.get_external_link(link_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="External link not found.")
    updates = body.model_dump(exclude_unset=True)
    if updates:
        await sidecar_db.patch_external_link(
            link_id,
            label=updates.get("label", existing["label"]),
            url=updates.get("url", existing["url"]),
        )
    row = await sidecar_db.get_external_link(link_id)
    if row is None:
        raise HTTPException(status_code=500, detail="Failed to update external link.")
    return (await _enrich_external_link(row)).model_dump()


@router.delete("/payment-run/external-links/{link_id}")
async def delete_external_link_route(
    link_id: str,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
):
    existing = await sidecar_db.get_external_link(link_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="External link not found.")
    deps = await sidecar_db.count_external_link_dependents(link_id)
    dependents = build_dependents_payload(**deps)
    if dependents:
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Cannot delete external link while entities still reference it.",
                "id": existing["id"],
                "label": existing["label"],
                "dependents": dependents,
            },
        )
    await sidecar_db.delete_external_link(link_id)
    return {"ok": True}


@router.put("/payment-run/external-links/{link_id}/assignments")
async def replace_external_link_assignments_route(
    link_id: str,
    body: ExternalLinkAssignmentsBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    existing = await sidecar_db.get_external_link(link_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="External link not found.")
    await replace_external_link_assignments(link_id, body, client)
    return {"ok": True}


@router.put("/payment-run/accounts/{account_id}/worksheet")
async def update_account_worksheet(
    account_id: str,
    body: PaymentWorksheetBody,
    month: str | None = None,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_setup", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    target_month = _validate_month(month or current_month_key())
    account = await client.fetch_account(account_id)
    attrs = account.get("attributes", {})
    if not is_credit_card_asset(attrs) and not is_liability_account(attrs):
        raise HTTPException(
            status_code=422,
            detail="Account must be an asset credit card or liability account.",
        )
    updates = body.model_dump(exclude_unset=True)
    profile_updates = {
        key: value for key, value in updates.items() if key in _PROFILE_FIELD_KEYS
    }
    if (
        profile_updates.get("payment_due_day") is not None
        and str(profile_updates["payment_due_day"]).strip() != ""
    ):
        profile_updates["payment_due_day"] = _validate_due_day(
            str(profile_updates["payment_due_day"])
        )
    if (
        profile_updates.get("apr_percent") is not None
        and str(profile_updates["apr_percent"]).strip() != ""
    ):
        profile_updates["apr_percent"] = _validate_amount(
            str(profile_updates["apr_percent"]), "apr_percent"
        )
    try:
        validate_promo_bundle(profile_updates)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if (
        profile_updates.get("special_apr_percent") is not None
        and str(profile_updates["special_apr_percent"]).strip() != ""
    ):
        profile_updates["special_apr_percent"] = _validate_amount(
            str(profile_updates["special_apr_percent"]), "special_apr_percent"
        )
        start_raw = str(profile_updates.get("special_apr_start", "")).strip()
        end_raw = str(profile_updates.get("special_apr_end", "")).strip()
        try:
            start_date = date.fromisoformat(start_raw)
            end_date = date.fromisoformat(end_raw)
        except ValueError as exc:
            raise HTTPException(
                status_code=422,
                detail="Dates must be in YYYY-MM-DD format.",
            ) from exc
        if start_date > end_date:
            raise HTTPException(
                status_code=422,
                detail="special_apr_start must be on or before special_apr_end.",
            )
        profile_updates["special_apr_start"] = start_raw
        profile_updates["special_apr_end"] = end_raw
    try:
        merged = await profile_store.save_cc_worksheet_profile(
            client,
            account_id,
            attrs,
            profile_updates,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if is_credit_card_asset(attrs):
        await patch_worksheet_refresh_profile(
            target_month, account_id, merged, profile_updates
        )
    else:
        await patch_worksheet_refresh_liability_profile(
            target_month, account_id, merged, profile_updates
        )
    firefly_reference_cache.clear()
    response: dict[str, Any] = {"account_id": account_id, "profile": merged}
    if "external_link_id" in updates:
        link_id = normalize_external_link_id(updates["external_link_id"])
        if link_id:
            try:
                await _validate_external_link_exists(link_id)
            except BillRegistrationError as exc:
                raise HTTPException(
                    status_code=exc.status_code, detail=exc.detail
                ) from exc
            await sidecar_db.upsert_worksheet_account_link(account_id, link_id)
        else:
            await sidecar_db.delete_worksheet_account_link(account_id)
        response["external_link_id"] = link_id
    else:
        link_row = await sidecar_db.get_worksheet_account_link(account_id)
        response["external_link_id"] = (
            link_row["external_link_id"] if link_row else None
        )
    return response


def _planned_sync_for_amount_mode(amount_mode: str) -> str:
    return "fixed" if amount_mode == "recurring" else "manual"


async def _validate_credit_card_account(
    client: FireflyClient, account_id: str
) -> None:
    try:
        account = await client.fetch_account(account_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if not is_credit_card_asset(account.get("attributes", {})):
        raise HTTPException(
            status_code=422,
            detail="credit_card_account_id must be a credit card asset account.",
        )


@router.get("/payment-run/bills/{bill_id}/link-rules")
async def bill_link_rules(
    bill_id: str,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bills", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    from payment_worksheet_bills import BillRegistrationError, list_link_rules_for_bill

    try:
        data = await list_link_rules_for_bill(client, bill_id)
    except BillRegistrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"data": data}


@router.post("/payment-run/bills/register")
async def register_bill_route(
    body: RegisterBillBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_bill_register_permission),
    client: FireflyClient = Depends(get_firefly_client),
):
    if body.payment_rail == "credit_card" and body.credit_card_account_id:
        await _validate_credit_card_account(client, body.credit_card_account_id)
    try:
        return await register_bill(client, body)
    except BillRegistrationError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=bill_registration_http_detail(exc),
        ) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/payment-run/bills/{registry_id}")
async def get_bill_registry(
    registry_id: int,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bills", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    existing = await sidecar_db.get_worksheet_registry(registry_id)
    if existing is None or not existing.get("firefly_bill_id"):
        raise HTTPException(status_code=404, detail="Registered bill not found.")
    try:
        firefly_bill = await client.fetch_bill(str(existing["firefly_bill_id"]))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    bill_name = str(firefly_bill.get("name") or "")
    rule_id = existing.get("rule_id")
    if not rule_id or not str(rule_id).strip():
        rule_id = await discover_link_rule_id(
            client,
            firefly_bill_id=str(existing["firefly_bill_id"]),
            bill_name=bill_name,
        )
    try:
        rule_sync_status = await detect_rule_link_sync(
            client,
            rule_id=rule_id,
            bill_name=bill_name,
        )
    except BillRegistrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    link_id = existing.get("external_link_id")
    external_link = None
    if link_id:
        links_by_id = await sidecar_db.get_external_links_by_ids([link_id])
        external_link = _resolve_external_link(link_id, links_by_id)
    return serialize_bill_registry_for_edit(
        existing,
        firefly_bill,
        rule_sync_status=rule_sync_status,
        external_link=external_link,
    )


@router.put("/payment-run/bills/{registry_id}")
async def update_bill_registry(
    registry_id: int,
    body: UpdateBillRegistryBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bills", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    existing = await sidecar_db.get_worksheet_registry(registry_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Registry row not found.")
    updates = body.model_dump(exclude_unset=True)
    if not updates:
        return existing

    firefly_name = updates.pop("name", None)
    firefly_amount_min = updates.pop("amount_min", None)
    firefly_amount_max = updates.pop("amount_max", None)
    firefly_repeat_freq = updates.pop("repeat_freq", None)
    if firefly_name is not None and "row_label" not in updates:
        updates["row_label"] = firefly_name.strip() or None

    merged = {**existing, **updates, "id": registry_id}
    payment_rail = merged.get("payment_rail") or "bank"
    if payment_rail == "credit_card":
        card_id = (merged.get("credit_card_account_id") or "").strip()
        if not card_id:
            raise HTTPException(
                status_code=422,
                detail="credit_card_account_id is required for credit_card payment rail.",
            )
        await _validate_credit_card_account(client, card_id)
        merged["funding_bucket_key"] = None
    elif payment_rail == "bank":
        bucket_key = (merged.get("funding_bucket_key") or "").strip()
        if not bucket_key:
            raise HTTPException(
                status_code=422,
                detail="funding_bucket_key is required for bank payment rail.",
            )
        bucket = await sidecar_db.get_funding_bucket(bucket_key)
        if bucket is None:
            raise HTTPException(
                status_code=422,
                detail=f"Unknown funding bucket: {bucket_key}",
            )
        merged["credit_card_account_id"] = None
    amount_mode = merged.get("amount_mode") or existing.get("amount_mode")
    if amount_mode:
        merged["planned_sync"] = _planned_sync_for_amount_mode(str(amount_mode))

    try:
        await validate_registry_bill_group_update(updates, merged)
    except BillRegistrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    try:
        await validate_registry_external_link_update(updates, merged)
    except BillRegistrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    firefly_bill_id = existing.get("firefly_bill_id")
    if firefly_bill_id and any(
        value is not None
        for value in (
            firefly_name,
            firefly_amount_min,
            firefly_amount_max,
            firefly_repeat_freq,
        )
    ):
        try:
            resolved_rule_id = await update_registered_bill_firefly(
                client,
                firefly_bill_id=str(firefly_bill_id),
                rule_id=existing.get("rule_id"),
                name=firefly_name,
                amount_min=firefly_amount_min,
                amount_max=firefly_amount_max,
                repeat_freq=firefly_repeat_freq,
                amount_mode=str(amount_mode or "recurring"),
            )
        except BillRegistrationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
        if resolved_rule_id and not existing.get("rule_id"):
            merged["rule_id"] = resolved_rule_id

    await sidecar_db.update_worksheet_registry(registry_id, merged)
    updated = await sidecar_db.get_worksheet_registry(registry_id)
    if updated is None:
        raise HTTPException(status_code=500, detail="Failed to update registry row.")
    return updated


@router.post("/payment-run/bills/{registry_id}/repair-rule")
async def repair_bill_link_rule(
    registry_id: int,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bills", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    existing = await sidecar_db.get_worksheet_registry(registry_id)
    if existing is None or not existing.get("firefly_bill_id"):
        raise HTTPException(status_code=404, detail="Registered bill not found.")
    rule_id = existing.get("rule_id")
    try:
        firefly_bill = await client.fetch_bill(str(existing["firefly_bill_id"]))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    bill_name = str(firefly_bill.get("name") or "")
    if not rule_id or not str(rule_id).strip():
        rule_id = await discover_link_rule_id(
            client,
            firefly_bill_id=str(existing["firefly_bill_id"]),
            bill_name=bill_name,
        )
    if not rule_id or not str(rule_id).strip():
        raise HTTPException(
            status_code=422,
            detail="Registry row has no linked import rule.",
        )
    try:
        rule_sync_status = await repair_link_rule_for_bill(
            client,
            rule_id=str(rule_id).strip(),
            bill_name=bill_name,
        )
    except BillRegistrationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    merged = {**existing, "id": registry_id}
    rule_id_added = not existing.get("rule_id")
    if rule_id_added:
        merged["rule_id"] = str(rule_id).strip()
    merged, row_label_synced = await sync_registry_row_label_if_drifted(
        registry_id,
        merged,
        bill_name,
    )
    if rule_id_added and not row_label_synced:
        await sidecar_db.update_worksheet_registry(registry_id, merged)
    response: dict[str, Any] = {"ok": True, "rule_sync_status": rule_sync_status}
    if row_label_synced:
        response["row_label_synced"] = True
        response["row_label"] = merged.get("row_label")
    return response


@router.delete("/payment-run/bills/{registry_id}")
async def delete_bill_registry(
    registry_id: int,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bills", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    existing = await sidecar_db.get_worksheet_registry(registry_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Registry row not found.")
    rule_id = str(existing.get("rule_id") or "").strip()
    if rule_id:
        try:
            await client.delete_rule(rule_id)
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
    firefly_bill_id = str(existing.get("firefly_bill_id") or "").strip()
    if firefly_bill_id:
        try:
            await client.delete_bill(firefly_bill_id)
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
    await sidecar_db.delete_worksheet_registry(registry_id)
    await sidecar_db.delete_worksheet_state_for_row_key(bill_row_key(registry_id))
    return {"ok": True}


@router.get("/payment-run/bills")
async def list_registered_bills(
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bills", "read")),
):
    rows = await sidecar_db.list_worksheet_registry()
    bills = [
        {
            "registry_id": row["id"],
            "row_label": row.get("row_label"),
            "firefly_bill_id": row.get("firefly_bill_id"),
            "worksheet_section": row.get("worksheet_section"),
            "payment_rail": row.get("payment_rail"),
            "amount_mode": row.get("amount_mode"),
        }
        for row in rows
        if row.get("firefly_bill_id")
    ]
    bills.sort(key=lambda bill: (bill.get("row_label") or "").casefold())
    return {"data": bills}


@router.get("/payment-run/bills/{registry_id}/history")
async def bill_history(
    registry_id: int,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bills", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    existing = await sidecar_db.get_worksheet_registry(registry_id)
    if existing is None or not existing.get("firefly_bill_id"):
        raise HTTPException(status_code=404, detail="Registered bill not found.")
    today = app_clock.today()
    is_intermittent = existing.get("amount_mode") == "intermittent"
    display_start, display_end = bill_history_date_window(today, months=12)
    fetch_start, fetch_end = (
        bill_history_date_window(today, months=24)
        if is_intermittent
        else (display_start, display_end)
    )
    try:
        rows = await client.fetch_bill_transactions(
            str(existing["firefly_bill_id"]), fetch_start, fetch_end
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if is_intermittent:
        display_rows = [
            row
            for row in rows
            if display_start <= str(row.get("date") or "")[:10] <= display_end
        ]
    else:
        display_rows = rows
    stats = compute_bill_history_stats(display_rows, today=today)
    transactions = sorted(
        display_rows, key=lambda row: row.get("date") or "", reverse=True
    )
    try:
        firefly_bill = await client.fetch_bill(str(existing["firefly_bill_id"]))
        bill_name = str(firefly_bill.get("name") or "")
        rule_id = existing.get("rule_id")
        if not rule_id or not str(rule_id).strip():
            rule_id = await discover_link_rule_id(
                client,
                firefly_bill_id=str(existing["firefly_bill_id"]),
                bill_name=bill_name,
            )
        rule_sync_status = await detect_rule_link_sync(
            client,
            rule_id=rule_id,
            bill_name=bill_name,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    existing, row_label_synced = await sync_registry_row_label_if_drifted(
        registry_id,
        existing,
        bill_name,
    )
    payload: dict[str, Any] = {
        "registry_id": registry_id,
        "row_label": existing.get("row_label"),
        "name": bill_name or None,
        "firefly_bill_id": existing["firefly_bill_id"],
        "window": {"start": display_start, "end": display_end},
        **stats,
        "transactions": transactions,
    }
    if is_intermittent and rows:
        payload["forecast"] = compute_intermittent_bill_forecast(
            rows,
            month=current_month_key(),
            repeat_freq=firefly_bill.get("repeat_freq"),
            today=today,
        )
    if rule_sync_status is not None:
        payload["rule_sync_status"] = rule_sync_status
    if row_label_synced:
        payload["row_label_synced"] = True
    base = firefly_public_base_url()
    if base:
        payload["firefly_base_url"] = base
    return payload


async def _require_worksheet_credit_card(
    client: FireflyClient, account_id: str
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    try:
        account = await client.fetch_account(account_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=404, detail="Credit card not found.") from exc
    attrs = account.get("attributes", {})
    if not is_credit_card_asset(attrs):
        raise HTTPException(status_code=404, detail="Credit card not found.")
    profile = await profile_store.get_cc_worksheet_profile(
        account_id, attrs.get("notes") or ""
    )
    if profile.get("included") is False:
        raise HTTPException(
            status_code=404,
            detail="Credit card is excluded from the payment worksheet.",
        )
    return account, profile, attrs


async def _require_worksheet_liability(
    client: FireflyClient, account_id: str
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any] | None, dict[str, Any]]:
    try:
        account = await client.fetch_account(account_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=404, detail="Liability account not found.") from exc
    attrs = account.get("attributes", {})
    if not is_liability_account(attrs):
        raise HTTPException(status_code=404, detail="Liability account not found.")
    notes = attrs.get("notes") or ""
    worksheet_profile = await profile_store.get_liability_worksheet_profile(
        account_id, notes
    )
    if worksheet_profile.get("included") is False:
        raise HTTPException(
            status_code=404,
            detail="Liability account is excluded from the payment worksheet.",
        )
    loan_profile = await profile_store.get_loan_profile(account_id, notes)
    return account, worksheet_profile, loan_profile, attrs


@router.get("/payment-run/credit-cards/{account_id}/history")
async def credit_card_history(
    account_id: str,
    start: str | None = Query(None, description="Start date YYYY-MM-DD"),
    end: str | None = Query(None, description="End date YYYY-MM-DD"),
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_worksheet", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    _, profile, attrs = await _require_worksheet_credit_card(client, account_id)
    today = app_clock.today()
    fetch_start, fetch_end, range_start, range_end = _resolve_history_query_range(
        start,
        end,
        default_window=cc_history_date_window,
        today=today,
    )
    try:
        splits = await client.fetch_splits(fetch_start, fetch_end)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = splits_to_cc_history_transactions(
        splits,
        account_id,
        interest_cats=interest_categories(),
        fee_cats=fee_categories(),
    )
    stats = compute_cc_history_stats(
        rows,
        today=today,
        range_start=range_start,
        range_end=range_end,
    )
    transactions = sorted(rows, key=lambda row: row.get("date") or "", reverse=True)
    if range_start and range_end:
        transactions = [
            row
            for row in transactions
            if range_start <= str(row.get("date") or "") <= range_end
        ]
    owed = abs(Decimal(str(attrs.get("current_balance") or "0")))
    payload: dict[str, Any] = {
        "account": {
            "account_id": account_id,
            "name": attrs.get("name"),
            "owed": f"{owed.quantize(Decimal('0.01'))}",
            "apr_percent": profile.get("apr_percent"),
            "credit_limit": profile.get("credit_limit"),
            "payment_due_day": profile.get("payment_due_day")
            or _due_day_from_monthly_payment_date(attrs.get("monthly_payment_date")),
            "funding_bucket_key": profile.get("funding_bucket_key"),
        },
        "window": {"start": fetch_start, "end": fetch_end},
        **stats,
        "transactions": transactions,
    }
    base = firefly_public_base_url()
    if base:
        payload["firefly_base_url"] = base
    return payload


@router.get("/payment-run/liabilities/{account_id}/history")
async def liability_history(
    account_id: str,
    start: str | None = Query(None, description="Start date YYYY-MM-DD"),
    end: str | None = Query(None, description="End date YYYY-MM-DD"),
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("liabilities", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    _, worksheet_profile, loan_profile, attrs = await _require_worksheet_liability(
        client, account_id
    )
    today = app_clock.today()
    fetch_start, fetch_end, range_start, range_end = _resolve_history_query_range(
        start,
        end,
        default_window=liability_history_date_window,
        today=today,
    )
    loan_configured = bool(loan_profile and loan_profile.get("enabled"))
    try:
        splits = await client.fetch_splits(fetch_start, fetch_end)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    try:
        accounts = await client.fetch_accounts()
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = build_liability_history_transactions(
        splits,
        account_id=account_id,
        loan_profile=loan_profile or {},
        liability_attrs=attrs,
        accounts=accounts,
    )
    inferred = infer_loan_profile(
        splits,
        account_id=account_id,
        liability_name=str(attrs.get("name") or account_id),
        accounts=accounts,
    )
    suggested_profile = (
        merge_inferred_profile(loan_profile, inferred) if inferred else loan_profile
    )
    anchor_journal_count = count_liability_anchor_journals(splits, account_id)
    stats = compute_liability_history_stats(
        rows,
        today=today,
        range_start=range_start,
        range_end=range_end,
    )
    transactions = sorted(rows, key=lambda row: row.get("date") or "", reverse=True)
    if range_start and range_end:
        transactions = [
            row
            for row in transactions
            if range_start <= str(row.get("date") or "") <= range_end
        ]
    owed = abs(Decimal(str(attrs.get("current_balance") or "0")))
    payment_amount = Decimal(draft_planned_amount(loan_profile, worksheet_profile))
    display = compute_liability_display_fields(
        owed,
        loan_profile,
        attrs,
        payment_amount,
    )
    payload: dict[str, Any] = {
        "account": {
            "account_id": account_id,
            "name": attrs.get("name"),
            "owed": f"{owed.quantize(Decimal('0.01'))}",
            "est_interest": display.get("est_interest"),
            "funding_bucket_key": worksheet_profile.get("funding_bucket_key"),
            "loan_configured": loan_configured,
        },
        "window": {"start": fetch_start, "end": fetch_end},
        **stats,
        "transactions": transactions,
        "suggested_profile": suggested_profile,
        "history_meta": {
            "anchor_journal_count": anchor_journal_count,
            "requires_liability_split": True,
        },
    }
    base = firefly_public_base_url()
    if base:
        payload["firefly_base_url"] = base
    return payload


@router.get("/payment-run/available")
async def available_bills(
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("payment_worksheet", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    try:
        bills = await client.fetch_bills()
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    registered = {
        str(row["firefly_bill_id"])
        for row in await sidecar_db.list_worksheet_registry()
        if row.get("firefly_bill_id")
    }
    available = [bill for bill in bills if str(bill.get("id")) not in registered]
    available.sort(key=lambda bill: (bill.get("name") or "").casefold())
    return {"data": available}


class DiscoverSettingsBody(BaseModel):
    ignored_categories: list[str] | None = None
    ignored_payees: list[str] | None = None


class DiscoverIgnorePayeeBody(BaseModel):
    suggestion_id: str
    lookback_months: int = 12


class DiscoverIgnoreCategoryBody(BaseModel):
    category: str


@router.get("/payment-run/discover-settings")
async def get_discover_settings_route(
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bill_discover", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    try:
        categories = await client.fetch_categories()
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    settings = await sidecar_db.get_discover_settings()
    available = sorted(
        [{"id": str(cat["id"]), "name": cat["name"]} for cat in categories],
        key=lambda row: row["name"].casefold(),
    )
    return {
        "ignored_categories": settings["ignored_categories"],
        "ignored_payees": settings["ignored_payees"],
        "available_categories": available,
        "suggested_ignored_categories": sidecar_db.DEFAULT_DISCOVER_IGNORED_CATEGORIES,
    }


@router.put("/payment-run/discover-settings")
async def put_discover_settings_route(
    body: DiscoverSettingsBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bill_discover", "write")),
):
    updated = await sidecar_db.update_discover_settings(
        ignored_categories=body.ignored_categories,
        ignored_payees=body.ignored_payees,
    )
    return updated


@router.post("/payment-run/discover-settings/ignore-payee")
async def discover_ignore_payee_route(
    body: DiscoverIgnorePayeeBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bill_discover", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    if body.lookback_months not in LOOKBACK_CHOICES:
        raise HTTPException(
            status_code=422,
            detail="lookback_months must be 6, 12, or 24.",
        )
    period_end = app_clock.today()
    period_start = _lookback_period_start(period_end, body.lookback_months)
    try:
        splits = await client.fetch_splits(period_start.isoformat(), period_end.isoformat())
        accounts = await client.fetch_accounts()
        bills = await client.fetch_bills()
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    registry_rows = await sidecar_db.list_worksheet_registry()
    settings = await sidecar_db.get_discover_settings()
    destination = resolve_suggestion_destination_name(
        splits,
        accounts=accounts,
        firefly_bills=bills,
        registry_rows=registry_rows,
        ignored_categories=settings["ignored_categories"],
        ignored_payees=settings["ignored_payees"],
        suggestion_id=body.suggestion_id,
    )
    if not destination:
        raise HTTPException(status_code=404, detail="Suggestion not found.")
    result = await sidecar_db.add_discover_ignored_payee(destination)
    return result


@router.post("/payment-run/discover-settings/ignore-category")
async def discover_ignore_category_route(
    body: DiscoverIgnoreCategoryBody,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bill_discover", "write")),
):
    result = await sidecar_db.add_discover_ignored_category(body.category)
    return result


@router.get("/payment-run/bill-suggestions")
async def bill_suggestions(
    lookback_months: int = 12,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bill_discover", "refresh")),
    client: FireflyClient = Depends(get_firefly_client),
):
    if lookback_months not in LOOKBACK_CHOICES:
        raise HTTPException(
            status_code=422,
            detail="lookback_months must be 6, 12, or 24.",
        )
    try:
        return await fetch_bill_suggestions(client, lookback_months=lookback_months)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/payment-run/bill-suggestions/{suggestion_id}/transactions")
async def bill_suggestion_transactions(
    suggestion_id: str,
    lookback_months: int = 12,
    _: None = Depends(require_payment_worksheet),
    __: int = Depends(require_permission("bill_discover", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    if lookback_months not in LOOKBACK_CHOICES:
        raise HTTPException(
            status_code=422,
            detail="lookback_months must be 6, 12, or 24.",
        )
    try:
        result = await fetch_bill_suggestion_transactions(
            client,
            suggestion_id=suggestion_id,
            lookback_months=lookback_months,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="Suggestion not found.")
    return result
