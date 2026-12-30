"""Minimal PDF writer for frozen Bill Share statements (#165)."""

from __future__ import annotations

from typing import Any

from bill_share import share_percent as _percent


def _escape(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace("(", "\\(")
        .replace(")", "\\)")
        .replace("\r", " ")
        .replace("\n", " ")
    )


def _money(value: Any) -> str:
    try:
        return f"{float(value):,.2f}"
    except (TypeError, ValueError):
        return str(value)


_MONTH_NAMES = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)


def _month_label(month_key: str) -> str:
    try:
        year, month = str(month_key).split("-", 1)
        return f"{_MONTH_NAMES[int(month) - 1]} {year}"
    except (TypeError, ValueError, IndexError):
        return str(month_key)


def render_statement_pdf(statement: dict[str, Any], *, issued_at: str, issuer: str) -> bytes:
    lines = _statement_lines(statement, issued_at=issued_at, issuer=issuer)
    pages = _paginate(lines, lines_per_page=48)
    return _build_pdf(pages)


def _statement_lines(
    statement: dict[str, Any],
    *,
    issued_at: str,
    issuer: str,
) -> list[str]:
    included = statement.get("included_parties") or []
    headers = ["Category", "Bill total"] + [party["name"] for party in included]
    lines = [
        "Bill Share",
        f"Period: {statement.get('start')} to {statement.get('end')}",
        f"Anchor: {(statement.get('anchor') or {}).get('name', '')}",
        "Parties: " + ", ".join(statement.get("named_parties") or []),
        f"Transactions: {'shown' if statement.get('show_transactions') else 'hidden'}",
        f"Issued: {issued_at} by {issuer}",
        "",
    ]
    months = statement.get("months") or []
    if months:
        lines.append("Month subtotals")
        lines.append(
            _row(
                ["Month", "Bill total"] + [party["name"] for party in included],
                widths=_widths(len(included)),
            )
        )
        for month in months:
            lines.extend(
                _share_rows(
                    _month_label(month["month"]),
                    month["bill_total"],
                    month.get("totals") or {},
                    included,
                )
            )
        lines.append("-" * 92)
        lines.append("Categories")
    lines.append(_row(headers, widths=_widths(len(included))))
    lines.append("-" * 92)
    for category in statement.get("categories") or []:
        lines.extend(
            _share_rows(
                category["category"],
                category["bill_total"],
                category.get("totals") or {},
                included,
            )
        )
        if statement.get("show_transactions"):
            for journal in category.get("journals") or []:
                mark = "pin " if journal.get("pinned") else "    "
                label = (
                    f"  {mark}{journal.get('date', '')} "
                    f"{journal.get('description', '')}"
                )
                lines.extend(
                    _share_rows(
                        label,
                        journal.get("amount"),
                        journal.get("shares") or {},
                        included,
                    )
                )
    lines.append("-" * 92)
    lines.extend(
        _share_rows(
            "Total",
            statement.get("bill_total"),
            statement.get("totals") or {},
            included,
        )
    )
    lines.append("")
    lines.append(
        "Percents are each party's dollars divided by that row's bill total, after pins."
    )
    omitted = statement.get("omitted_party_ids") or []
    if omitted:
        lines.append(
            "Party columns can add up to less than Bill total when a party is omitted."
        )
    return lines


def _share_rows(
    label: str,
    bill_total: Any,
    amounts: dict[str, Any],
    included: list[dict[str, Any]],
) -> list[str]:
    widths = _widths(len(included))
    dollars = [label, _money(bill_total)] + [
        _money(amounts.get(party["id"], "0")) for party in included
    ]
    percents = ["", ""] + [
        _percent(amounts.get(party["id"], "0"), bill_total) for party in included
    ]
    return [_row(dollars, widths=widths), _row(percents, widths=widths)]


def _widths(party_count: int) -> list[int]:
    remaining = 92 - 28 - 12
    party_width = max(10, remaining // max(party_count, 1))
    return [28, 12] + [party_width] * party_count


def _row(values: list[str], widths: list[int]) -> str:
    cells: list[str] = []
    for value, width in zip(values, widths, strict=False):
        text = str(value)
        if len(text) > width:
            text = text[: max(width - 1, 1)] + "..."
        if width == widths[0]:
            cells.append(text.ljust(width))
        else:
            cells.append(text.rjust(width))
    return " ".join(cells)


def _paginate(lines: list[str], *, lines_per_page: int) -> list[list[str]]:
    if not lines:
        return [[]]
    pages: list[list[str]] = []
    for index in range(0, len(lines), lines_per_page):
        pages.append(lines[index : index + lines_per_page])
    return pages


def _build_pdf(pages: list[list[str]]) -> bytes:
    objects: list[bytes] = []

    def add(payload: bytes) -> int:
        objects.append(payload)
        return len(objects)

    font_id = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>")
    page_ids: list[int] = []
    content_ids: list[int] = []
    for page_lines in pages:
        stream = _page_stream(page_lines)
        content_ids.append(
            add(
                f"<< /Length {len(stream)} >>\nstream\n".encode("latin-1")
                + stream
                + b"\nendstream"
            )
        )
        page_ids.append(0)  # placeholder, filled after pages object id is known

    pages_id = add(b"<< /Type /Pages /Kids [] /Count 0 >>")
    for index, content_id in enumerate(content_ids):
        page_ids[index] = add(
            (
                f"<< /Type /Page /Parent {pages_id} 0 R "
                f"/MediaBox [0 0 612 792] /Contents {content_id} 0 R "
                f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>"
            ).encode("latin-1")
        )
    kids = " ".join(f"{page_id} 0 R" for page_id in page_ids)
    objects[pages_id - 1] = (
        f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode("latin-1")
    )
    catalog_id = add(f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode("latin-1"))

    chunks = [b"%PDF-1.4\n"]
    offsets = [0]
    position = len(chunks[0])
    for index, payload in enumerate(objects, start=1):
        offsets.append(position)
        obj = f"{index} 0 obj\n".encode("latin-1") + payload + b"\nendobj\n"
        chunks.append(obj)
        position += len(obj)
    xref_pos = position
    xref = [f"xref\n0 {len(objects) + 1}\n".encode("latin-1"), b"0000000000 65535 f \n"]
    for offset in offsets[1:]:
        xref.append(f"{offset:010d} 00000 n \n".encode("latin-1"))
    trailer = (
        f"trailer\n<< /Size {len(objects) + 1} /Root {catalog_id} 0 R >>\n"
        f"startxref\n{xref_pos}\n%%EOF\n"
    ).encode("latin-1")
    return b"".join(chunks + xref + [trailer])


def _page_stream(lines: list[str]) -> bytes:
    commands = ["BT", "/F1 9 Tf", "40 760 Td", "12 TL"]
    first = True
    for line in lines:
        text = _escape(line)
        if first:
            commands.append(f"({text}) Tj")
            first = False
        else:
            commands.append("T*")
            commands.append(f"({text}) Tj")
    commands.append("ET")
    return "\n".join(commands).encode("latin-1", errors="replace")
