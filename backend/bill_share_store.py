"""Sidecar persistence for Bill Share parties, rules, pins, and statements."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiosqlite

import sidecar_db
from bill_share import SELF_PARTY_ID, fractions_as_display, normalize_fractions, parse_fraction

SEED_PARTIES: tuple[tuple[str, str, int, int], ...] = (
    ("self", "Self", 0, 1),
    ("spouse", "Spouse", 1, 0),
    ("kids", "Kids", 2, 0),
)

BILL_SHARE_TABLES: tuple[str, ...] = (
    "bill_share_parties",
    "bill_share_category_rules",
    "bill_share_pins",
    "bill_share_report_prefs",
    "bill_share_statements",
)


class BillShareError(ValueError):
    """User-facing Bill Share validation error."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def statements_dir() -> Path:
    path = sidecar_db.get_data_dir() / "bill-share"
    path.mkdir(parents=True, exist_ok=True)
    return path


async def ensure_defaults() -> None:
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        cursor = await db.execute("SELECT COUNT(*) FROM bill_share_parties")
        row = await cursor.fetchone()
        count = int(row[0]) if row else 0
        if count == 0:
            await db.executemany(
                """
                INSERT INTO bill_share_parties (id, name, sort_order, is_self)
                VALUES (?, ?, ?, ?)
                """,
                SEED_PARTIES,
            )
            await db.commit()
        await _backfill_role_permissions(db)
        await db.commit()


async def _backfill_role_permissions(db: aiosqlite.Connection) -> None:
    cursor = await db.execute("SELECT id, is_system FROM lantern_roles")
    roles = await cursor.fetchall()
    for role_id, is_system in roles:
        if is_system:
            continue
        existing = await db.execute(
            """
            SELECT 1 FROM lantern_role_permissions
            WHERE role_id = ? AND resource = 'bill_share'
            """,
            (role_id,),
        )
        if await existing.fetchone():
            continue
        reports = await db.execute(
            """
            SELECT level FROM lantern_role_permissions
            WHERE role_id = ? AND resource = 'reports'
            """,
            (role_id,),
        )
        reports_row = await reports.fetchone()
        reports_level = reports_row[0] if reports_row else "none"
        level = "read" if reports_level in ("read", "limited", "write") else "none"
        await db.execute(
            """
            INSERT INTO lantern_role_permissions (role_id, resource, level)
            VALUES (?, 'bill_share', ?)
            """,
            (role_id, level),
        )


def _party_row(row: aiosqlite.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "sort_order": int(row["sort_order"]),
        "is_self": bool(row["is_self"]),
    }


async def list_parties() -> list[dict[str, Any]]:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT id, name, sort_order, is_self
            FROM bill_share_parties
            ORDER BY sort_order, name
            """
        )
        return [_party_row(row) for row in await cursor.fetchall()]


async def get_self_party_id() -> str:
    parties = await list_parties()
    for party in parties:
        if party["is_self"]:
            return party["id"]
    return SELF_PARTY_ID


async def _name_taken(db: aiosqlite.Connection, name: str, exclude_id: str | None) -> bool:
    cursor = await db.execute(
        "SELECT id, name FROM bill_share_parties"
    )
    needle = name.casefold()
    for party_id, existing in await cursor.fetchall():
        if exclude_id and party_id == exclude_id:
            continue
        if str(existing).casefold() == needle:
            return True
    return False


async def create_party(name: str) -> dict[str, Any]:
    cleaned = name.strip()
    if not cleaned:
        raise BillShareError("Party name is required")
    await sidecar_db.init_db()
    party_id = str(uuid.uuid4())
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        if await _name_taken(db, cleaned, None):
            raise BillShareError("Party name must be unique")
        cursor = await db.execute(
            "SELECT COALESCE(MAX(sort_order), -1) FROM bill_share_parties"
        )
        row = await cursor.fetchone()
        sort_order = int(row[0]) + 1 if row else 0
        await db.execute(
            """
            INSERT INTO bill_share_parties (id, name, sort_order, is_self)
            VALUES (?, ?, ?, 0)
            """,
            (party_id, cleaned, sort_order),
        )
        await db.commit()
    parties = await list_parties()
    return next(party for party in parties if party["id"] == party_id)


async def rename_party(party_id: str, name: str) -> dict[str, Any]:
    cleaned = name.strip()
    if not cleaned:
        raise BillShareError("Party name is required")
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        cursor = await db.execute(
            "SELECT id FROM bill_share_parties WHERE id = ?",
            (party_id,),
        )
        if await cursor.fetchone() is None:
            raise BillShareError("Party not found")
        if await _name_taken(db, cleaned, party_id):
            raise BillShareError("Party name must be unique")
        await db.execute(
            "UPDATE bill_share_parties SET name = ? WHERE id = ?",
            (cleaned, party_id),
        )
        await db.commit()
    parties = await list_parties()
    return next(party for party in parties if party["id"] == party_id)


async def reorder_parties(party_ids: list[str]) -> list[dict[str, Any]]:
    parties = await list_parties()
    existing = {party["id"] for party in parties}
    if set(party_ids) != existing or len(party_ids) != len(existing):
        raise BillShareError("Reorder must include every party exactly once")
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        for index, party_id in enumerate(party_ids):
            await db.execute(
                "UPDATE bill_share_parties SET sort_order = ? WHERE id = ?",
                (index, party_id),
            )
        await db.commit()
    return await list_parties()


def _party_referenced(party_id: str, rules: list[dict[str, Any]], pins: list[dict[str, Any]]) -> bool:
    for rule in rules:
        fractions = rule.get("fractions") or {}
        if party_id in fractions and parse_fraction(fractions[party_id]):
            return True
    for pin in pins:
        shares = pin.get("shares") or {}
        if party_id in shares and str(shares[party_id]) not in ("", "0", "0.00"):
            return True
    return False


async def delete_party(party_id: str) -> None:
    parties = await list_parties()
    party = next((item for item in parties if item["id"] == party_id), None)
    if party is None:
        raise BillShareError("Party not found")
    if party["is_self"]:
        raise BillShareError("Self cannot be deleted")
    rules = await list_category_rules()
    pins = await list_pins()
    if _party_referenced(party_id, rules, pins):
        raise BillShareError("Party is still used by a fraction or pin")
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        await db.execute("DELETE FROM bill_share_parties WHERE id = ?", (party_id,))
        await db.execute(
            "DELETE FROM bill_share_report_prefs WHERE anchor_party_id = ?",
            (party_id,),
        )
        await db.commit()


def _rule_row(row: aiosqlite.Row) -> dict[str, Any]:
    fractions = json.loads(row["fractions_json"] or "{}")
    return {
        "category": row["category"],
        "fractions": fractions,
        "sort_order": row["sort_order"],
        "hidden": bool(row["hidden"]),
    }


async def list_category_rules() -> list[dict[str, Any]]:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT category, fractions_json, sort_order, hidden
            FROM bill_share_category_rules
            """
        )
        return [_rule_row(row) for row in await cursor.fetchall()]


async def rules_by_category() -> dict[str, dict[str, Any]]:
    return {rule["category"]: rule for rule in await list_category_rules()}


async def _upsert_rule(
    category: str,
    *,
    fractions: dict[str, str] | None = None,
    sort_order: int | None = None,
    hidden: bool | None = None,
) -> dict[str, Any]:
    await sidecar_db.init_db()
    existing = (await rules_by_category()).get(category) or {
        "category": category,
        "fractions": {},
        "sort_order": None,
        "hidden": False,
    }
    next_fractions = existing["fractions"] if fractions is None else fractions
    next_order = existing["sort_order"] if sort_order is None else sort_order
    next_hidden = existing["hidden"] if hidden is None else hidden
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        await db.execute(
            """
            INSERT INTO bill_share_category_rules (
              category, fractions_json, sort_order, hidden
            )
            VALUES (?, ?, ?, ?)
            ON CONFLICT(category) DO UPDATE SET
              fractions_json = excluded.fractions_json,
              sort_order = excluded.sort_order,
              hidden = excluded.hidden
            """,
            (
                category,
                json.dumps(next_fractions),
                next_order,
                1 if next_hidden else 0,
            ),
        )
        await db.commit()
    return (await rules_by_category())[category]


async def set_category_fractions(category: str, raw_fractions: dict[str, Any]) -> dict[str, Any]:
    parties = await list_parties()
    party_ids = {party["id"] for party in parties}
    unknown = [party_id for party_id in raw_fractions if party_id not in party_ids]
    if unknown:
        raise BillShareError("fraction references an unknown party")
    parsed = normalize_fractions(raw_fractions)
    display = fractions_as_display(parsed)
    return await _upsert_rule(category, fractions=display)


async def clear_category_fractions(category: str) -> dict[str, Any]:
    return await _upsert_rule(category, fractions={})


async def set_category_hidden(category: str, hidden: bool) -> dict[str, Any]:
    return await _upsert_rule(category, hidden=hidden)


async def reorder_categories(categories: list[str]) -> list[dict[str, Any]]:
    await sidecar_db.init_db()
    for index, category in enumerate(categories):
        await _upsert_rule(category, sort_order=index)
    return await list_category_rules()


async def ensure_category_order(categories: list[str]) -> None:
    rules = await rules_by_category()
    next_order = 0
    if rules:
        orders = [
            int(rule["sort_order"])
            for rule in rules.values()
            if rule.get("sort_order") is not None
        ]
        next_order = (max(orders) + 1) if orders else 0
    for category in categories:
        rule = rules.get(category)
        if rule is None or rule.get("sort_order") is None:
            await _upsert_rule(category, sort_order=next_order)
            next_order += 1


def _pin_row(row: aiosqlite.Row) -> dict[str, Any]:
    return {
        "transaction_journal_id": row["transaction_journal_id"],
        "bill_amount": row["bill_amount"],
        "shares": json.loads(row["shares_json"] or "{}"),
        "category": row["category"],
        "description": row["description"],
        "date": row["date"],
        "created_at": row["created_at"],
    }


async def list_pins() -> list[dict[str, Any]]:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT transaction_journal_id, bill_amount, shares_json,
                   category, description, date, created_at
            FROM bill_share_pins
            """
        )
        return [_pin_row(row) for row in await cursor.fetchall()]


async def pins_by_journal() -> dict[str, dict[str, Any]]:
    return {pin["transaction_journal_id"]: pin for pin in await list_pins()}


async def save_pin(
    *,
    transaction_journal_id: str,
    bill_amount: str,
    shares: dict[str, str],
    category: str | None,
    description: str | None,
    date: str | None,
) -> dict[str, Any]:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        await db.execute(
            """
            INSERT INTO bill_share_pins (
              transaction_journal_id, bill_amount, shares_json,
              category, description, date, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(transaction_journal_id) DO UPDATE SET
              bill_amount = excluded.bill_amount,
              shares_json = excluded.shares_json,
              category = excluded.category,
              description = excluded.description,
              date = excluded.date
            """,
            (
                transaction_journal_id,
                bill_amount,
                json.dumps(shares),
                category,
                description,
                date,
                _utc_now(),
            ),
        )
        await db.commit()
    pins = await pins_by_journal()
    return pins[transaction_journal_id]


async def delete_pin(transaction_journal_id: str) -> bool:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        cursor = await db.execute(
            "DELETE FROM bill_share_pins WHERE transaction_journal_id = ?",
            (transaction_journal_id,),
        )
        await db.commit()
        return cursor.rowcount > 0


async def get_report_prefs(anchor_party_id: str) -> list[str] | None:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        cursor = await db.execute(
            """
            SELECT included_party_ids_json
            FROM bill_share_report_prefs
            WHERE anchor_party_id = ?
            """,
            (anchor_party_id,),
        )
        row = await cursor.fetchone()
        if row is None:
            return None
        payload = json.loads(row[0] or "[]")
        return [str(item) for item in payload]


async def set_report_prefs(anchor_party_id: str, included_party_ids: list[str]) -> list[str]:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        await db.execute(
            """
            INSERT INTO bill_share_report_prefs (
              anchor_party_id, included_party_ids_json
            )
            VALUES (?, ?)
            ON CONFLICT(anchor_party_id) DO UPDATE SET
              included_party_ids_json = excluded.included_party_ids_json
            """,
            (anchor_party_id, json.dumps(included_party_ids)),
        )
        await db.commit()
    return included_party_ids


def _statement_row(row: aiosqlite.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "period_start": row["period_start"],
        "period_end": row["period_end"],
        "period_label": row["period_label"],
        "anchor_party_id": row["anchor_party_id"],
        "anchor_name": row["anchor_name"],
        "included_party_ids": json.loads(row["included_party_ids_json"] or "[]"),
        "included_party_names": json.loads(row["included_party_names_json"] or "[]"),
        "show_transactions": bool(row["show_transactions"]),
        "totals": json.loads(row["totals_json"] or "{}"),
        "issued_at": row["issued_at"],
        "issued_by": row["issued_by"],
        "filename": row["filename"],
    }


async def list_statements() -> list[dict[str, Any]]:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT id, period_start, period_end, period_label, anchor_party_id,
                   anchor_name, included_party_ids_json, included_party_names_json,
                   show_transactions, totals_json, issued_at, issued_by, filename
            FROM bill_share_statements
            ORDER BY issued_at DESC
            """
        )
        return [_statement_row(row) for row in await cursor.fetchall()]


async def get_statement(statement_id: str) -> dict[str, Any] | None:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT id, period_start, period_end, period_label, anchor_party_id,
                   anchor_name, included_party_ids_json, included_party_names_json,
                   show_transactions, totals_json, issued_at, issued_by, filename
            FROM bill_share_statements
            WHERE id = ?
            """,
            (statement_id,),
        )
        row = await cursor.fetchone()
        return _statement_row(row) if row else None


async def next_statement_filename(base_name: str) -> str:
    existing = {item["filename"] for item in await list_statements()}
    if base_name not in existing and not (statements_dir() / base_name).exists():
        return base_name
    stem = base_name[:-4] if base_name.endswith(".pdf") else base_name
    index = 2
    while True:
        candidate = f"{stem}-{index}.pdf"
        if candidate not in existing and not (statements_dir() / candidate).exists():
            return candidate
        index += 1


async def insert_statement(record: dict[str, Any], pdf_bytes: bytes) -> dict[str, Any]:
    await sidecar_db.init_db()
    path = statements_dir() / record["filename"]
    path.write_bytes(pdf_bytes)
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        await db.execute(
            """
            INSERT INTO bill_share_statements (
              id, period_start, period_end, period_label, anchor_party_id,
              anchor_name, included_party_ids_json, included_party_names_json,
              show_transactions, totals_json, issued_at, issued_by, filename
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record["id"],
                record["period_start"],
                record["period_end"],
                record["period_label"],
                record["anchor_party_id"],
                record["anchor_name"],
                json.dumps(record["included_party_ids"]),
                json.dumps(record["included_party_names"]),
                1 if record["show_transactions"] else 0,
                json.dumps(record["totals"]),
                record["issued_at"],
                record["issued_by"],
                record["filename"],
            ),
        )
        await db.commit()
    stored = await get_statement(record["id"])
    assert stored is not None
    return stored


def statement_pdf_path(filename: str) -> Path:
    return statements_dir() / filename


async def export_config() -> dict[str, Any]:
    return {
        "bill_share_parties": await list_parties(),
        "bill_share_category_rules": await list_category_rules(),
        "bill_share_pins": await list_pins(),
        "bill_share_report_prefs": await list_report_prefs(),
    }


async def list_report_prefs() -> list[dict[str, Any]]:
    await sidecar_db.init_db()
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT anchor_party_id, included_party_ids_json
            FROM bill_share_report_prefs
            """
        )
        rows = []
        for row in await cursor.fetchall():
            rows.append(
                {
                    "anchor_party_id": row["anchor_party_id"],
                    "included_party_ids": json.loads(
                        row["included_party_ids_json"] or "[]"
                    ),
                }
            )
        return rows


async def is_factory_seed() -> bool:
    parties = await list_parties()
    rules = await list_category_rules()
    pins = await list_pins()
    prefs = await list_report_prefs()
    statements = await list_statements()
    if rules or pins or prefs or statements:
        return False
    expected = [
        {"id": party_id, "name": name, "sort_order": order, "is_self": bool(is_self)}
        for party_id, name, order, is_self in SEED_PARTIES
    ]
    return parties == expected


async def replace_config_conn(
    db: aiosqlite.Connection,
    *,
    parties: list[dict[str, Any]],
    category_rules: list[dict[str, Any]],
    pins: list[dict[str, Any]],
    report_prefs: list[dict[str, Any]],
) -> None:
    await db.execute("DELETE FROM bill_share_report_prefs")
    await db.execute("DELETE FROM bill_share_pins")
    await db.execute("DELETE FROM bill_share_category_rules")
    await db.execute("DELETE FROM bill_share_parties")
    seed = parties or [
        {"id": party_id, "name": name, "sort_order": order, "is_self": bool(is_self)}
        for party_id, name, order, is_self in SEED_PARTIES
    ]
    for party in seed:
        await db.execute(
            """
            INSERT INTO bill_share_parties (id, name, sort_order, is_self)
            VALUES (?, ?, ?, ?)
            """,
            (
                party["id"],
                party["name"],
                int(party.get("sort_order") or 0),
                1 if party.get("is_self") else 0,
            ),
        )
    for rule in category_rules:
        await db.execute(
            """
            INSERT INTO bill_share_category_rules (
              category, fractions_json, sort_order, hidden
            )
            VALUES (?, ?, ?, ?)
            """,
            (
                rule["category"],
                json.dumps(rule.get("fractions") or {}),
                rule.get("sort_order"),
                1 if rule.get("hidden") else 0,
            ),
        )
    for pin in pins:
        await db.execute(
            """
            INSERT INTO bill_share_pins (
              transaction_journal_id, bill_amount, shares_json,
              category, description, date, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pin["transaction_journal_id"],
                pin["bill_amount"],
                json.dumps(pin.get("shares") or {}),
                pin.get("category"),
                pin.get("description"),
                pin.get("date"),
                pin.get("created_at") or _utc_now(),
            ),
        )
    for pref in report_prefs:
        await db.execute(
            """
            INSERT INTO bill_share_report_prefs (
              anchor_party_id, included_party_ids_json
            )
            VALUES (?, ?)
            """,
            (
                pref["anchor_party_id"],
                json.dumps(pref.get("included_party_ids") or []),
            ),
        )


async def durable_counts() -> dict[str, int]:
    await sidecar_db.init_db()
    counts: dict[str, int] = {}
    async with aiosqlite.connect(sidecar_db.get_db_path()) as db:
        for table in BILL_SHARE_TABLES:
            if table == "bill_share_statements":
                continue
            cursor = await db.execute(f"SELECT COUNT(*) FROM {table}")
            row = await cursor.fetchone()
            counts[table] = int(row[0]) if row else 0
    if await is_factory_seed():
        counts["bill_share_parties"] = 0
    return counts
