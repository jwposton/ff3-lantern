"""Bill Share API — parties, category rules, pins, report, and issued PDFs."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

import bill_share
import bill_share_store
import sidecar_db
from app_clock import now_utc
from auth.dependencies import require_permission
from bill_share_pdf import render_statement_pdf
from bill_share_store import BillShareError
from firefly_client import FireflyClient
from transaction_normalization import normalize_transactions

router = APIRouter()


def get_firefly_client() -> FireflyClient:
    return FireflyClient()


def _parse_range(start: str, end: str) -> tuple[str, str]:
    try:
        start_dt = datetime.strptime(start, "%Y-%m-%d").date()
        end_dt = datetime.strptime(end, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(
            status_code=422, detail="Dates must be in YYYY-MM-DD format."
        ) from None
    if start_dt > end_dt:
        raise HTTPException(status_code=422, detail="start must be on or before end.")
    if (end_dt - start_dt).days > 1095:
        raise HTTPException(status_code=422, detail="Date range cannot exceed 3 years.")
    return start, end


async def _load_journals(
    client: FireflyClient, start: str, end: str
) -> list[dict[str, Any]]:
    try:
        flat = await client.fetch_splits(start, end)
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to fetch Firefly III transactions: {exc}",
        ) from exc
    return normalize_transactions(flat)


async def _categories_payload(client: FireflyClient, start: str, end: str) -> dict[str, Any]:
    parties = await bill_share_store.list_parties()
    self_id = await bill_share_store.get_self_party_id()
    journals = await _load_journals(client, start, end)
    rules = await bill_share_store.rules_by_category()
    pins = await bill_share_store.pins_by_journal()
    view = bill_share.assemble_categories_view(
        journals=journals,
        parties=parties,
        rules=rules,
        pins=pins,
        self_id=self_id,
        start=start,
        end=end,
    )
    await bill_share_store.ensure_category_order(
        [row["category"] for row in view["categories"]]
    )
    rules = await bill_share_store.rules_by_category()
    return bill_share.assemble_categories_view(
        journals=journals,
        parties=parties,
        rules=rules,
        pins=pins,
        self_id=self_id,
        start=start,
        end=end,
    )


def _http_error(exc: BillShareError, *, missing: bool = False) -> HTTPException:
    message = str(exc)
    if missing or message.endswith("not found"):
        return HTTPException(status_code=404, detail=message)
    return HTTPException(status_code=422, detail=message)


class PartyNameBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("name is required")
        return cleaned


class PartyOrderBody(BaseModel):
    party_ids: list[str]


class CategoryFractionBody(BaseModel):
    category: str = Field(..., min_length=1)
    fractions: dict[str, str] = Field(default_factory=dict)


class CategoryHiddenBody(BaseModel):
    category: str = Field(..., min_length=1)
    hidden: bool


class CategoryOrderBody(BaseModel):
    categories: list[str]


class PinBody(BaseModel):
    shares: dict[str, str]
    bill_amount: str
    category: str | None = None
    description: str | None = None
    date: str | None = None


class ReportPrefsBody(BaseModel):
    included_party_ids: list[str]


class IssueBody(BaseModel):
    start: str
    end: str
    anchor_party_id: str
    included_party_ids: list[str] | None = None
    show_transactions: bool = False


@router.get("/bill-share/parties")
async def list_parties(_: int = Depends(require_permission("bill_share", "read"))):
    return {"data": await bill_share_store.list_parties()}


@router.post("/bill-share/parties")
async def create_party(
    body: PartyNameBody,
    _: int = Depends(require_permission("bill_share", "write")),
):
    try:
        return await bill_share_store.create_party(body.name)
    except BillShareError as exc:
        raise _http_error(exc) from exc


@router.put("/bill-share/parties/order")
async def reorder_parties(
    body: PartyOrderBody,
    _: int = Depends(require_permission("bill_share", "write")),
):
    try:
        return {"data": await bill_share_store.reorder_parties(body.party_ids)}
    except BillShareError as exc:
        raise _http_error(exc) from exc


@router.put("/bill-share/parties/{party_id}")
async def rename_party(
    party_id: str,
    body: PartyNameBody,
    _: int = Depends(require_permission("bill_share", "write")),
):
    try:
        return await bill_share_store.rename_party(party_id, body.name)
    except BillShareError as exc:
        raise _http_error(exc, missing="not found" in str(exc)) from exc


@router.delete("/bill-share/parties/{party_id}")
async def delete_party(
    party_id: str,
    _: int = Depends(require_permission("bill_share", "write")),
):
    try:
        await bill_share_store.delete_party(party_id)
    except BillShareError as exc:
        raise _http_error(exc, missing="not found" in str(exc)) from exc
    return {"ok": True}


@router.get("/bill-share/categories")
async def get_categories(
    start: str = Query(...),
    end: str = Query(...),
    _: int = Depends(require_permission("bill_share", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    start, end = _parse_range(start, end)
    return await _categories_payload(client, start, end)


@router.put("/bill-share/categories/order")
async def reorder_categories(
    body: CategoryOrderBody,
    _: int = Depends(require_permission("bill_share", "write")),
):
    await bill_share_store.reorder_categories(body.categories)
    return {"ok": True}


@router.put("/bill-share/category-fractions")
async def set_fractions(
    body: CategoryFractionBody,
    _: int = Depends(require_permission("bill_share", "write")),
):
    try:
        return await bill_share_store.set_category_fractions(
            body.category, body.fractions
        )
    except (BillShareError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.put("/bill-share/category-hidden")
async def set_hidden(
    body: CategoryHiddenBody,
    _: int = Depends(require_permission("bill_share", "write")),
):
    return await bill_share_store.set_category_hidden(body.category, body.hidden)


@router.put("/bill-share/pins/{transaction_journal_id}")
async def save_pin(
    transaction_journal_id: str,
    body: PinBody,
    _: int = Depends(require_permission("bill_share", "write")),
):
    parties = await bill_share_store.list_parties()
    try:
        shares = bill_share.normalize_pin_shares(
            body.shares,
            [party["id"] for party in parties],
            bill_share.money(body.bill_amount),
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return await bill_share_store.save_pin(
        transaction_journal_id=transaction_journal_id,
        bill_amount=bill_share.money_str(body.bill_amount),
        shares=shares,
        category=body.category,
        description=body.description,
        date=body.date,
    )


@router.delete("/bill-share/pins/{transaction_journal_id}")
async def delete_pin(
    transaction_journal_id: str,
    _: int = Depends(require_permission("bill_share", "write")),
):
    deleted = await bill_share_store.delete_pin(transaction_journal_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Pin not found.")
    return {"ok": True}


async def _resolved_included_ids(
    anchor_party_id: str,
    requested: list[str] | None,
) -> list[str]:
    parties = await bill_share_store.list_parties()
    self_id = await bill_share_store.get_self_party_id()
    if requested is not None:
        included = list(requested)
    else:
        stored = await bill_share_store.get_report_prefs(anchor_party_id)
        included = stored or bill_share.default_included_party_ids(
            parties, anchor_party_id, self_id
        )
    if anchor_party_id not in included:
        included.append(anchor_party_id)
    return included


@router.get("/bill-share/report")
async def get_report(
    start: str = Query(...),
    end: str = Query(...),
    anchor_party_id: str = Query(...),
    show_transactions: bool = Query(False),
    included_party_ids: str | None = Query(None),
    _: int = Depends(require_permission("bill_share", "read")),
    client: FireflyClient = Depends(get_firefly_client),
):
    start, end = _parse_range(start, end)
    requested = None
    if included_party_ids:
        requested = [item for item in included_party_ids.split(",") if item]
    included = await _resolved_included_ids(anchor_party_id, requested)
    view = await _categories_payload(client, start, end)
    parties = await bill_share_store.list_parties()
    try:
        report = bill_share.assemble_report(
            categories_view=view,
            parties=parties,
            anchor_id=anchor_party_id,
            included_party_ids=included,
            show_transactions=show_transactions,
            start=start,
            end=end,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    report["orphan_pins"] = view["orphan_pins"]
    return report


@router.put("/bill-share/report/prefs/{anchor_party_id}")
async def save_report_prefs(
    anchor_party_id: str,
    body: ReportPrefsBody,
    _: int = Depends(require_permission("bill_share", "read")),
):
    included = list(body.included_party_ids)
    if anchor_party_id not in included:
        included.append(anchor_party_id)
    return {
        "included_party_ids": await bill_share_store.set_report_prefs(
            anchor_party_id, included
        )
    }


async def _issuer_name(user_id: int) -> str:
    if user_id <= 0:
        return "Lantern"
    user = await sidecar_db.get_user(user_id)
    if not user:
        return "Lantern"
    return (user.get("display_name") or user.get("username") or "Lantern").strip()


@router.post("/bill-share/statements")
async def issue_statement(
    body: IssueBody,
    user_id: int = Depends(require_permission("bill_share", "write")),
    client: FireflyClient = Depends(get_firefly_client),
):
    start, end = _parse_range(body.start, body.end)
    included = await _resolved_included_ids(body.anchor_party_id, body.included_party_ids)
    view = await _categories_payload(client, start, end)
    parties = await bill_share_store.list_parties()
    try:
        report = bill_share.assemble_report(
            categories_view=view,
            parties=parties,
            anchor_id=body.anchor_party_id,
            included_party_ids=included,
            show_transactions=body.show_transactions,
            start=start,
            end=end,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    issued_at = now_utc().isoformat()
    issuer = await _issuer_name(user_id)
    pdf_bytes = render_statement_pdf(report, issued_at=issued_at, issuer=issuer)
    slug = bill_share.slugify_party_name(report["anchor"]["name"])
    base = f"bill-share-{slug}-{report['period_label']}.pdf"
    filename = await bill_share_store.next_statement_filename(base)
    record = {
        "id": str(uuid.uuid4()),
        "period_start": start,
        "period_end": end,
        "period_label": report["period_label"],
        "anchor_party_id": report["anchor"]["id"],
        "anchor_name": report["anchor"]["name"],
        "included_party_ids": report["included_party_ids"],
        "included_party_names": report["named_parties"],
        "show_transactions": body.show_transactions,
        "totals": {
            "bill_total": report["bill_total"],
            "parties": report["totals"],
        },
        "issued_at": issued_at,
        "issued_by": issuer,
        "filename": filename,
    }
    return await bill_share_store.insert_statement(record, pdf_bytes)


@router.get("/bill-share/statements")
async def list_statements(_: int = Depends(require_permission("bill_share", "read"))):
    return {"data": await bill_share_store.list_statements()}


@router.get("/bill-share/statements/{statement_id}/pdf")
async def download_statement(
    statement_id: str,
    _: int = Depends(require_permission("bill_share", "read")),
):
    statement = await bill_share_store.get_statement(statement_id)
    if statement is None:
        raise HTTPException(status_code=404, detail="Statement not found.")
    path = bill_share_store.statement_pdf_path(statement["filename"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Statement file not found.")
    return FileResponse(
        path,
        media_type="application/pdf",
        filename=statement["filename"],
    )
