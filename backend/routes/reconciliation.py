"""Reconciliation checks API (#159, #170)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

import sidecar_db
from auth.dependencies import require_permission

router = APIRouter()


class ReconciliationCheckBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    out_budgets: list[str] = Field(default_factory=list)
    out_categories: list[str] = Field(default_factory=list)
    in_categories: list[str] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def name_stripped(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("name is required")
        return stripped

    @field_validator("out_budgets", "out_categories", "in_categories")
    @classmethod
    def names_are_strings(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        seen: set[str] = set()
        for item in value:
            name = str(item).strip()
            if not name:
                continue
            key = name.casefold()
            if key in seen:
                continue
            seen.add(key)
            cleaned.append(name)
        return cleaned


@router.get("/reconciliation/checks")
async def list_checks(
    _: int = Depends(require_permission("categorize", "read")),
):
    return {"data": await sidecar_db.list_reconciliation_checks()}


@router.post("/reconciliation/checks")
async def create_check(
    body: ReconciliationCheckBody,
    _: int = Depends(require_permission("categorize", "write")),
):
    return await sidecar_db.insert_reconciliation_check(
        check_id=str(uuid.uuid4()),
        name=body.name,
        out_budgets=body.out_budgets,
        out_categories=body.out_categories,
        in_categories=body.in_categories,
    )


@router.put("/reconciliation/checks/{check_id}")
async def update_check(
    check_id: str,
    body: ReconciliationCheckBody,
    _: int = Depends(require_permission("categorize", "write")),
):
    updated = await sidecar_db.update_reconciliation_check(
        check_id,
        name=body.name,
        out_budgets=body.out_budgets,
        out_categories=body.out_categories,
        in_categories=body.in_categories,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Check not found.")
    return updated


@router.delete("/reconciliation/checks/{check_id}")
async def delete_check(
    check_id: str,
    _: int = Depends(require_permission("categorize", "write")),
):
    deleted = await sidecar_db.delete_reconciliation_check(check_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Check not found.")
    return {"ok": True}
