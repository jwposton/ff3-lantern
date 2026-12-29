"""Reimbursement report settings API (#148)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel

import sidecar_db
from auth.dependencies import require_permission

router = APIRouter()


class ReimbursementSettingsBody(BaseModel):
    expense_budget: str | None = None
    reimbursement_category: str | None = None


@router.get("/reports/reimbursement-settings")
async def get_reimbursement_settings(
    _: int = Depends(require_permission("reports", "read")),
):
    return await sidecar_db.get_reimbursement_report_settings()


@router.put("/reports/reimbursement-settings")
async def put_reimbursement_settings(
    body: ReimbursementSettingsBody,
    _: int = Depends(require_permission("reports", "read")),
):
    return await sidecar_db.update_reimbursement_report_settings(
        expense_budget=body.expense_budget,
        reimbursement_category=body.reimbursement_category,
    )
