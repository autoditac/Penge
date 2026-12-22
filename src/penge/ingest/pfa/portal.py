"""Parse Mit PFA's printable product and policy views from embedded text."""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal

from pydantic import ValidationError

from penge.ingest.pfa.constants import SCHEME_HEADER_MAP
from penge.ingest.pfa.models import ParsedPensionsoversigt, ParsedPolicySummary, ParsedProduct

_TITLE = re.compile(r"^(Opsparingsoversigt|Opsparingsregnskab)\s*$", re.IGNORECASE | re.MULTILINE)
_POLICY = re.compile(
    r"^Pensionsordning\s+([0-9]{5,64})(?: - Markedsrente)?\s*$", re.IGNORECASE | re.MULTILINE
)
_BALANCE_COUNT = 2
_DATE = r"\d{2}\.\d{2}\.\d{4}"
_AMOUNT = r"-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}"
_POSTINGS = {
    "indbetaling": "contributions_dkk",
    "arbejdsmarkedsbidrag": "labour_market_contribution_dkk",
    "betaling for forsikringer": "insurance_dkk",
    "betaling for administration og service mv.": "administration_dkk",
    "øvrige poster": "other_dkk",
    "afkast inkl. tilskrevet kundekapital forrentning": "return_dkk",
}
_PENDING = {
    "ikke afregnet pensionsafkastskat": "unsettled_pal_skat_dkk",
    "endnu ikke tilskrevet rabat på investeringsomkostninger": "pending_rebate_dkk",
}


def is_portal_statement(text: str) -> bool:
    """Require the portal title, policy header and a PFA-specific marker."""
    return bool(
        _TITLE.search(text)
        and _POLICY.search(text)
        and re.search(r"\b(?:PFA|KundeKapital)\b", text, re.IGNORECASE)
    )


def _amount(cell: str, *, allow_overlap: bool = False) -> Decimal:
    match = re.fullmatch(rf"beløb\s*({_AMOUNT}) kr\.", cell)
    if match:
        number = match[1]
    elif allow_overlap and cell.endswith(" kr."):
        # At a page break the PAL amount can overlap "Beløb". Both sequences must be intact.
        body = cell.removesuffix(" kr.")
        number = re.sub("[belø]", "", body)
        if re.sub(r"[\d.,-]", "", body) != "beløb" or not re.fullmatch(_AMOUNT, number):
            raise ValueError("Invalid overlapping Mit PFA amount")
    else:
        raise ValueError("Missing or invalid Mit PFA amount")
    return Decimal(number.replace(".", "").replace(",", "."))


def _products(text: str) -> tuple[ParsedProduct, ...]:
    section = text.partition("opsparing per produkt")[2].partition("opsparing per koncept")[0]
    rows = section.split("posteringer ")[1:]
    if not rows[:-1] or not rows[-1].startswith("i alt "):
        raise ValueError("Missing Mit PFA product breakdown or total")
    total = _amount(rows[-1].removeprefix("i alt ").strip())
    products: list[ParsedProduct] = []
    for row in rows[:-1]:
        match = re.fullmatch(
            r"opsparing til (.+?)(?: tidligste pensionsalder \d+ år)? (beløb .+)", row.strip()
        )
        if not match or match[1] not in SCHEME_HEADER_MAP:
            raise ValueError("Unsupported Mit PFA product row")
        products.append(
            ParsedProduct.model_validate(
                {"scheme_kind": SCHEME_HEADER_MAP[match[1]], "balance_dkk": _amount(match[2])}
            )
        )
    if abs(sum(p.balance_dkk for p in products) - total) > Decimal("0.01"):
        raise ValueError("Mit PFA product balances do not reconcile to I alt")
    return tuple(products)


def _summary(text: str, as_of: date) -> tuple[date, ParsedPolicySummary]:
    section = re.split(r"andel af opsparing i pfa kundekapital|overførsler|forbehold", text)[0]
    balances: list[tuple[date, Decimal]] = []
    amounts: dict[str, Decimal] = {}
    for row in section.split("posteringer ")[1:]:
        balance = re.fullmatch(rf"samlet værdi af opsparing pr\. ({_DATE}) (.+)", row.strip())
        if balance:
            balances.append((datetime.strptime(balance[1], "%d.%m.%Y").date(), _amount(balance[2])))
            continue
        labels = _PENDING if len(balances) == _BALANCE_COUNT else _POSTINGS
        label = next((key for key in labels if row.startswith(key + " ")), None)
        if not balances or label is None or labels[label] in amounts:
            raise ValueError("Unexpected or duplicate Mit PFA posting")
        amounts[labels[label]] = _amount(
            row[len(label) :].strip(), allow_overlap=label == "ikke afregnet pensionsafkastskat"
        )
    if len(balances) != _BALANCE_COUNT or balances[0][0] > as_of or balances[1][0] != as_of:
        raise ValueError("Missing or inconsistent Mit PFA opening and closing dates")
    return balances[0][0], ParsedPolicySummary.model_validate(
        {"opening_balance_dkk": balances[0][1], "closing_balance_dkk": balances[1][1], **amounts}
    )


def parse_portal(text: str, extracted_via: str) -> ParsedPensionsoversigt:
    """Parse one export, ignoring the rounded cover figure and alternative breakdowns."""
    titles = _TITLE.findall(text)
    policies = _POLICY.findall(text)
    dates = re.findall(rf"^Opsparing pr\.\s*({_DATE})\s*$", text, re.IGNORECASE | re.MULTILINE)
    if len(titles) != 1 or len(policies) != 1 or len(dates) != 1:
        raise ValueError("Expected exactly one Mit PFA statement, policy and snapshot date")
    as_of = datetime.strptime(dates[0], "%d.%m.%Y").date()
    normalized = " ".join(text.casefold().replace("\u2212", "-").split())
    try:
        if titles[0].casefold() == "opsparingsoversigt":
            return ParsedPensionsoversigt(
                policy_number=policies[0],
                as_of=as_of,
                period_from=None,
                period_to=None,
                products=_products(normalized),
                extracted_via=extracted_via,
            )
        start, summary = _summary(normalized, as_of)
        return ParsedPensionsoversigt(
            policy_number=policies[0],
            as_of=as_of,
            period_from=start,
            period_to=as_of,
            policy_summary=summary,
            extracted_via=extracted_via,
        )
    except ValidationError as exc:
        raise ValueError("Incomplete or inconsistent Mit PFA balances or postings") from exc
