"""Deterministic default categorization cascade (ADR-0060).

Every bank movement without a manual or rule decision receives a default from
the first local source that yields an unambiguous decision:

0. own-account transfer pair (``transfer_pair``, via ``penge.household.transfers``),
1. EUR PKV/Beihilfe medical reimbursement keywords,
2. bank transaction code (ISO 20022 sub-family tokens),
3. merchant category code (ISO 18245, debits only),
4. exact public merchant reference match via a reviewed NSI path mapping
   (debits only),
5. sign-checked German/Danish keywords.

Ambiguous sources are skipped. Merchant signals never classify credits and are
ignored for processor-only labels. All tables below are versioned by
``MAPPING_VERSION``; changing any mapping requires bumping it so defaults are
recomputed and the change is visible in the audit trail.
"""

from __future__ import annotations

import re
import unicodedata
import uuid
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from penge.api.merchant_reference.store_models import (
    MerchantReference,
    MerchantReferenceAlias,
    MerchantReferenceRefreshState,
)
from penge.household.schemas import CategoryKind, DefaultSource

MAPPING_VERSION = 4
REFERENCE_SOURCE_ID = "name-suggestion-index"
PKV_PARENT_CATEGORY = "Health"
PKV_SUBCATEGORY = "Private medical (PKV & Beihilfe)"
_CARD_PAYMENT_PREFIX = re.compile(
    r"""
    ^\s*
    (?:
        kartenzahlung(?:\s+(?:mit\s+)?(?:(?:debit|giro|ec)[-\s]?)?karte)?
        |(?:debit|ec)[-\s]?kartenzahlung
        |kortbetaling
        |debit\s+card\s+purchase
        |card\s+payment
        |pos(?:[-\s]+zahlung)?
    )
    \b[\s:;,#-]*
    """,
    re.IGNORECASE | re.VERBOSE,
)
_LEGAL_ENTITY_SUFFIX = re.compile(
    r"(?:^|[\s,])(?:gmbh(?:\s*&\s*co\.?\s*kg)?|ohg|ag|se|kgaa|ug|kg|gbr|e\.?\s*k\.?|aps|a/s)"
    r"\s*[.,]*$",
    re.IGNORECASE,
)
_MAX_OPERATOR_NAME_TOKENS = 3


def is_card_payment_description(description: str | None) -> bool:
    """Return whether a remittance description begins with a card-payment prefix."""
    return bool(description and _CARD_PAYMENT_PREFIX.match(description) is not None)


def processor_only_label(label: str) -> bool:
    """A payment processor's generic banking label is not a merchant identity."""
    normalized = " ".join(label.casefold().split())
    words = set(re.findall(r"[a-z]+", normalized))
    return "paypal" in words and words <= {
        "paypal",
        "europe",
        "s",
        "a",
        "r",
        "l",
        "sarl",
        "et",
        "cie",
        "sca",
        "c",
        "payment",
        "payments",
    }


def root_category_id(kind: CategoryKind, name: str) -> uuid.UUID:
    """Stable identifier of a seeded root category (see the household migration)."""
    return uuid.uuid5(uuid.NAMESPACE_URL, f"penge:household:{kind}:{name}")


def subcategory_id(kind: CategoryKind, parent: str, name: str) -> uuid.UUID:
    """Stable identifier of a seeded subcategory (see the subcategory seed migrations)."""
    return uuid.uuid5(uuid.NAMESPACE_URL, f"penge:household:{kind}:{parent}/{name}")


PKV_SUBCATEGORY_ID = subcategory_id("expense", PKV_PARENT_CATEGORY, PKV_SUBCATEGORY)


@dataclass(frozen=True, slots=True)
class Signals:
    """Source facts the cascade may read; never amounts beyond their sign."""

    amount: Decimal
    counterparty: str | None = None
    description: str | None = None
    merchant_category_code: str | None = None
    bank_transaction_code: str | None = None
    bank_transaction_sub_code: str | None = None
    processor_only: bool = False
    currency: str | None = None


@dataclass(frozen=True, slots=True)
class DefaultDecision:
    """One explainable default targeting a seeded category or own-account transfer."""

    kind: CategoryKind | None
    category: str | None
    source: DefaultSource
    evidence: str
    parent_category: str | None = None
    treatment: Literal["expense", "income", "refund", "transfer"] | None = None
    related_transaction_id: uuid.UUID | None = None

    @property
    def effective_treatment(self) -> Literal["expense", "income", "refund", "transfer"]:
        if self.treatment is not None:
            return self.treatment
        if self.kind is None:
            raise ValueError("DefaultDecision requires either treatment or kind")
        return self.kind

    @property
    def category_id(self) -> uuid.UUID | None:
        if self.kind is None or self.category is None:
            return None
        if self.parent_category is not None:
            return subcategory_id(self.kind, self.parent_category, self.category)
        return root_category_id(self.kind, self.category)

    @property
    def explanation(self) -> str:
        if self.effective_treatment == "transfer":
            return (
                f"default {self.source} (mapping v{MAPPING_VERSION}): {self.evidence} -> transfer"
            )[:1000]
        if self.category is None:
            raise ValueError("Non-transfer DefaultDecision requires a category")
        target = (
            f"{self.parent_category}/{self.category}"
            if self.parent_category is not None
            else self.category
        )
        prefix = "refund -> " if self.effective_treatment == "refund" else "-> "
        return (
            f"default {self.source} (mapping v{MAPPING_VERSION}): {self.evidence} {prefix}{target}"
        )[:1000]


# --------------------------------------------------------------------------- #
# Bank transaction codes
# --------------------------------------------------------------------------- #

_BANK_CODES: dict[tuple[CategoryKind, str], str] = {
    ("income", "SALA"): "Salary",
    ("income", "INTR"): "Interest/Dividends",
    ("income", "DIVD"): "Interest/Dividends",
    ("expense", "CHRG"): "Taxes/Fees",
    ("expense", "FEES"): "Taxes/Fees",
    ("expense", "COMM"): "Taxes/Fees",
    ("expense", "TAXE"): "Taxes/Fees",
}


def _bank_code_candidates(signals: Signals, kind: CategoryKind) -> dict[str, str]:
    tokens: set[str] = set()
    for value in (signals.bank_transaction_code, signals.bank_transaction_sub_code):
        tokens.update(token for token in re.split(r"[-_/\s]+", (value or "").upper()) if token)
    return {
        _BANK_CODES[(kind, token)]: f"bank code {token}"
        for token in sorted(tokens)
        if (kind, token) in _BANK_CODES
    }


# --------------------------------------------------------------------------- #
# Merchant category codes (ISO 18245). First matching row wins.
# --------------------------------------------------------------------------- #

type _CodeSet = tuple[tuple[int, int], ...]


def _codes(*items: int | tuple[int, int]) -> _CodeSet:
    return tuple(item if isinstance(item, tuple) else (item, item) for item in items)


_MCC: tuple[tuple[_CodeSet, str], ...] = (
    # Cash, quasi-cash, money transfer, securities and gambling stay unmapped.
    (_codes(4829, 6010, 6011, 6012, 6051, 6211, 6540, 7995), ""),
    (_codes((5400, 5499)), "Groceries"),
    (_codes((5811, 5814)), "Dining"),
    (_codes(5912, 5975, 5976, (8011, 8099)), "Health"),
    (_codes(5960, 6300), "Insurance"),
    (_codes(4900, 6513), "Housing"),
    (_codes(4814, 4816, 4899, (5815, 5818), 5968), "Subscriptions"),
    (
        _codes(4111, 4112, 4121, 4131, 4784, 4789, 5532, 5533, 5541, 5542, 7523, 7531, 7538),
        "Transport",
    ),
    (_codes((3000, 3999), 4411, 4511, 4582, 4722, 7011, 7012, 7512), "Travel"),
    (_codes(7832, 7911, 7922, 7932, 7933, 7941, 7991, 7996, 7997, 7999), "Leisure"),
    (_codes(8211, 8351), "Children"),
    (_codes(9211, 9222, 9311, 9399), "Taxes/Fees"),
    (_codes((5200, 5399), (5600, 5799), (5900, 5999)), "Shopping"),
)


def _mcc_candidates(signals: Signals) -> dict[str, str]:
    code = signals.merchant_category_code or ""
    if not re.fullmatch(r"\d{4}", code):
        return {}
    value = int(code)
    for codes, category in _MCC:
        if any(low <= value <= high for low, high in codes):
            return {category: f"MCC {code}"} if category else {}
    return {}


# --------------------------------------------------------------------------- #
# Public merchant reference (NSI) category paths
# --------------------------------------------------------------------------- #


def _nsi(category: str, prefix: str, *names: str) -> dict[str, str]:
    return {f"brands/{prefix}/{name}": category for name in names}


NSI_PATHS: Mapping[str, str] = {
    **_nsi(
        "Groceries",
        "shop",
        "supermarket",
        "convenience",
        "bakery",
        "butcher",
        "greengrocer",
        "deli",
        "beverages",
        "alcohol",
        "frozen_food",
        "pastry",
        "confectionery",
        "seafood",
        "cheese",
        "wholesale",
    ),
    **_nsi("Dining", "amenity", "fast_food", "restaurant", "cafe", "ice_cream", "bar", "pub"),
    **_nsi("Transport", "amenity", "fuel", "charging_station", "car_wash", "parking"),
    **_nsi("Transport", "shop", "car_parts", "car_repair", "tyres"),
    **_nsi("Health", "amenity", "pharmacy", "dentist", "doctors", "clinic"),
    **_nsi("Health", "shop", "optician", "hearing_aids", "medical_supply"),
    **_nsi(
        "Shopping",
        "shop",
        "clothes",
        "shoes",
        "electronics",
        "department_store",
        "furniture",
        "doityourself",
        "hardware",
        "sports",
        "toys",
        "books",
        "variety_store",
        "computer",
        "jewelry",
        "gift",
        "garden_centre",
        "houseware",
        "chemist",
        "cosmetics",
        "bag",
        "outdoor",
        "baby_goods",
        "pet",
        "stationery",
        "bed",
        "interior_decoration",
        "kitchen",
        "appliance",
        "perfumery",
        "craft",
        "fabric",
        "hifi",
        "video_games",
    ),
    **_nsi("Leisure", "leisure", "fitness_centre", "sports_centre"),
    **_nsi("Leisure", "amenity", "cinema"),
    **_nsi("Travel", "tourism", "hotel", "motel", "hostel"),
    **_nsi("Travel", "shop", "travel_agency"),
    **_nsi("Insurance", "office", "insurance"),
    **_nsi("Subscriptions", "shop", "mobile_phone"),
    **_nsi("Subscriptions", "office", "telecommunication"),
    **_nsi("Housing", "office", "energy_supplier"),
}

_LEGAL_FORMS = frozenset(
    {
        "gmbh",
        "mbh",
        "ag",
        "se",
        "kg",
        "kgaa",
        "ohg",
        "ug",
        "co",
        "as",
        "aps",
        "ivs",
        "ek",
        "ev",
        "ltd",
        "inc",
        "bv",
        "nv",
        "sa",
        "sarl",
        "srl",
        "spa",
        "plc",
        "llc",
    }
)
_NOISE = frozenset({"sagt", "danke", "dankt", "filiale", "fil", "markt"})
_MIN_ALIAS_LENGTH = 2


def clean_label(value: str) -> str:
    """Comparable merchant label: no legal forms, store numbers or thank-you noise."""
    text = unicodedata.normalize("NFKC", value).casefold()
    text = re.sub(r"\b(?:\w\.){2,}", lambda match: match.group().replace(".", ""), text)
    text = re.sub(r"(?<!\w)[aikp]/s(?!\w)", " ", text)
    text = text.replace("'", "").replace("\u2019", "")
    tokens = [
        token
        for token in re.split(r"[\W_]+", text)
        if token
        and not any(char.isdigit() for char in token)
        and token not in _LEGAL_FORMS
        and token not in _NOISE
    ]
    return " ".join(tokens)


@dataclass(frozen=True, slots=True)
class ReferenceIndex:
    """Cleaned public alias -> NSI category paths of one active generation."""

    generation_id: uuid.UUID | None = None
    paths: Mapping[str, frozenset[str]] = field(default_factory=dict)

    @classmethod
    def build(
        cls, generation_id: uuid.UUID | None, rows: Iterable[tuple[str, str]]
    ) -> ReferenceIndex:
        collected: dict[str, set[str]] = {}
        for alias, path in rows:
            cleaned = clean_label(alias)
            if len(cleaned) >= _MIN_ALIAS_LENGTH:
                collected.setdefault(cleaned, set()).add(path)
        return cls(generation_id, {key: frozenset(value) for key, value in collected.items()})

    def _match_label(self, label: str) -> str | None:
        cleaned = clean_label(label)
        if cleaned in self.paths:
            return cleaned
        suffix = _LEGAL_ENTITY_SUFFIX.search(label)
        if suffix:
            words = clean_label(label[: suffix.start()]).split()
            for _ in range(_MAX_OPERATOR_NAME_TOKENS + 1):
                if not words:
                    break
                alias = " ".join(words)
                if alias in self.paths:
                    return alias
                words.pop()
        return None

    def _card_payment_alias(self, description: str) -> str | None:
        marker = _CARD_PAYMENT_PREFIX.match(description)
        if marker is None:
            return None
        merchant = description[marker.end() :].strip(" \t:;,#-")
        alias = self._match_label(merchant)
        if alias is None:
            location = re.search(r"\b(?:filiale|fil|store|branch)\b", merchant, re.IGNORECASE)
            if location:
                alias = self._match_label(merchant[: location.start()])
        return alias

    def candidates(self, label: str | None, description: str | None = None) -> dict[str, str]:
        """Combine both reference matches without dropping a conflicting category."""
        candidates: dict[str, str] = {}
        for alias, context in (
            (self._match_label(label or ""), ""),
            (self._card_payment_alias(description or ""), " from card-payment description"),
        ):
            if alias is None:
                continue
            paths = self.paths[alias]
            mapped = {NSI_PATHS.get(path) for path in paths}
            if len(mapped) != 1:
                return {}
            category = mapped.pop()
            if category is not None:
                candidates[category] = f"public reference '{alias}' ({min(paths)}){context}"
        return candidates


_reference_cache: ReferenceIndex | None = None


def load_reference_index(session: Session) -> ReferenceIndex:
    """Active NSI generation as an in-memory index, cached per generation."""
    global _reference_cache  # noqa: PLW0603 - immutable per-generation process cache
    generation_id = session.scalar(
        select(MerchantReferenceRefreshState.active_generation_id).where(
            MerchantReferenceRefreshState.source_id == REFERENCE_SOURCE_ID
        )
    )
    if generation_id is None:
        return ReferenceIndex()
    cached = _reference_cache
    if cached is not None and cached.generation_id == generation_id:
        return cached
    rows = session.execute(
        select(MerchantReferenceAlias.normalized_alias, MerchantReference.category_path)
        .join(MerchantReference, MerchantReference.id == MerchantReferenceAlias.reference_id)
        .where(MerchantReferenceAlias.generation_id == generation_id)
        .execution_options(yield_per=5000)
    )
    index = ReferenceIndex.build(generation_id, ((alias, path) for alias, path in rows))
    _reference_cache = index
    return index


# --------------------------------------------------------------------------- #
# German / Danish keywords on counterparty and remittance text
# --------------------------------------------------------------------------- #

type _Mode = Literal["exact", "prefix", "contains"]

_KEYWORDS: tuple[tuple[CategoryKind, str, _Mode, str], ...] = (
    ("expense", "miete", "contains", "Housing"),
    ("expense", "hausgeld", "contains", "Housing"),
    ("expense", "nebenkosten", "contains", "Housing"),
    ("expense", "husleje", "contains", "Housing"),
    ("expense", "kita", "exact", "Children"),
    ("expense", "kindergarten", "contains", "Children"),
    ("expense", "tagesmutter", "contains", "Children"),
    ("expense", "vuggestue", "contains", "Children"),
    ("expense", "børnehave", "contains", "Children"),
    ("expense", "daginstitution", "contains", "Children"),
    ("expense", "versicherung", "contains", "Insurance"),
    ("expense", "forsikring", "contains", "Insurance"),
    ("expense", "apotheke", "contains", "Health"),
    ("expense", "apotek", "contains", "Health"),
    ("expense", "zahnarzt", "contains", "Health"),
    ("expense", "arztpraxis", "contains", "Health"),
    ("expense", "gemeinschaftspraxis", "contains", "Health"),
    ("expense", "facharzt", "contains", "Health"),
    ("expense", "hausarzt", "contains", "Health"),
    ("expense", "kinderarzt", "contains", "Health"),
    ("expense", "augenarzt", "contains", "Health"),
    ("expense", "hautarzt", "contains", "Health"),
    ("expense", "frauenarzt", "contains", "Health"),
    ("expense", "klinik", "contains", "Health"),
    ("expense", "krankenhaus", "contains", "Health"),
    ("expense", "physiotherapie", "contains", "Health"),
    ("expense", "ergotherapie", "contains", "Health"),
    ("expense", "logopaedie", "contains", "Health"),
    ("expense", "logopädie", "contains", "Health"),
    ("expense", "heilpraktiker", "contains", "Health"),
    ("expense", "labor", "prefix", "Health"),
    ("expense", "mvz", "exact", "Health"),
    ("expense", "pvs", "exact", "Health"),
    ("expense", "mediserv", "contains", "Health"),
    ("expense", "abrechnungsstelle", "contains", "Health"),
    ("expense", "radiologie", "contains", "Health"),
    ("expense", "orthopaedie", "contains", "Health"),
    ("expense", "orthopädie", "contains", "Health"),
    ("expense", "finanzamt", "contains", "Taxes/Fees"),
    ("expense", "skattestyrelsen", "contains", "Taxes/Fees"),
    ("expense", "rundfunk", "contains", "Taxes/Fees"),
    ("expense", "beitragsservice", "contains", "Taxes/Fees"),
    ("income", "gehalt", "contains", "Salary"),
    ("income", "lohn", "exact", "Salary"),
    ("income", "løn", "prefix", "Salary"),
    ("income", "kindergeld", "contains", "Benefits"),
    ("income", "familienkasse", "contains", "Benefits"),
    ("income", "elterngeld", "contains", "Benefits"),
    ("income", "børneydelse", "contains", "Benefits"),
    ("income", "ungeydelse", "contains", "Benefits"),
    ("income", "zinsen", "contains", "Interest/Dividends"),
    ("income", "zinsgutschrift", "contains", "Interest/Dividends"),
    ("income", "renter", "exact", "Interest/Dividends"),
    ("income", "dividende", "contains", "Interest/Dividends"),
    ("income", "udbytte", "contains", "Interest/Dividends"),
)


_DE_REIMBURSEMENT_CONTEXT_KEYWORDS: tuple[tuple[str, _Mode], ...] = (
    ("kranken", "contains"),
    ("erstatt", "contains"),
    ("leistung", "contains"),
    ("pkv", "exact"),
)


def _match_token(token: str, keyword: str, mode: _Mode) -> bool:
    return (
        token == keyword
        or (mode == "prefix" and token.startswith(keyword))
        or (mode == "contains" and keyword in token)
    )


def _keyword_candidates(signals: Signals, kind: CategoryKind) -> dict[str, str]:
    tokens = clean_label(f"{signals.counterparty or ''} {signals.description or ''}").split()
    found: dict[str, str] = {}
    for keyword_kind, keyword, mode, category in _KEYWORDS:
        if keyword_kind != kind:
            continue
        if any(_match_token(token, keyword, mode) for token in tokens):
            found.setdefault(category, f"keyword '{keyword}'")
    return found


def _de_medical_reimbursement_evidence(signals: Signals) -> str | None:
    """Detect EUR PKV/Beihilfe credit payouts independently of target availability.

    German public-sector payroll agencies often tag Beihilfe payouts with ISO
    bank code ``SALA``, so explicit ``beihilfe`` tokens override bank codes.
    ``debeka`` credits require medical-reimbursement context and must not carry
    an income bank code (``SALA``/``INTR``/``DIVD``) so non-medical salary or
    Bausparkasse interest payouts stay income.
    """
    if signals.amount <= 0 or signals.currency != "EUR" or signals.processor_only:
        return None
    tokens = clean_label(f"{signals.counterparty or ''} {signals.description or ''}").split()
    if any(_match_token(token, "beihilfe", "contains") for token in tokens):
        return "keyword 'beihilfe' (reimbursement)"
    if (
        not _bank_code_candidates(signals, "income")
        and any(_match_token(token, "debeka", "contains") for token in tokens)
        and any(
            _match_token(token, ctx, mode)
            for ctx, mode in _DE_REIMBURSEMENT_CONTEXT_KEYWORDS
            for token in tokens
        )
    ):
        return "keyword 'debeka' (medical reimbursement)"
    return None


def _resolve_de_medical_reimbursement(
    evidence: str, usable: Callable[[uuid.UUID], bool]
) -> DefaultDecision | None:
    """Resolve a recognized DE medical refund to PKV, Health root, or unclassified."""
    if usable(PKV_SUBCATEGORY_ID):
        return DefaultDecision(
            kind="expense",
            category=PKV_SUBCATEGORY,
            source="keyword",
            evidence=evidence,
            parent_category=PKV_PARENT_CATEGORY,
            treatment="refund",
        )
    if usable(root_category_id("expense", PKV_PARENT_CATEGORY)):
        return DefaultDecision(
            kind="expense",
            category=PKV_PARENT_CATEGORY,
            source="keyword",
            evidence=evidence,
            treatment="refund",
        )
    return None


# --------------------------------------------------------------------------- #
# Cascade
# --------------------------------------------------------------------------- #


def decide(
    signals: Signals,
    reference: ReferenceIndex,
    usable: Callable[[uuid.UUID], bool] = lambda _: True,
) -> DefaultDecision | None:
    """Return the first unambiguous usable default, or ``None`` (unclassified)."""
    if signals.amount == 0:
        return None
    reimbursement_evidence = _de_medical_reimbursement_evidence(signals)
    if reimbursement_evidence is not None:
        return _resolve_de_medical_reimbursement(reimbursement_evidence, usable)
    kind: CategoryKind = "expense" if signals.amount < 0 else "income"
    debit = kind == "expense"
    merchant = debit and not signals.processor_only
    sources: list[tuple[DefaultSource, Callable[[], dict[str, str]]]] = [
        ("bank_code", lambda: _bank_code_candidates(signals, kind)),
    ]
    if merchant:
        sources += [
            ("mcc", lambda: _mcc_candidates(signals)),
            ("reference", lambda: reference.candidates(signals.counterparty, signals.description)),
        ]
    if not signals.processor_only:
        sources.append(("keyword", lambda: _keyword_candidates(signals, kind)))
    for source, evaluate in sources:
        candidates = evaluate()
        if len(candidates) != 1:
            continue
        category, evidence = next(iter(candidates.items()))
        if not category:
            continue
        if (
            kind == "expense"
            and category == PKV_PARENT_CATEGORY
            and signals.currency == "EUR"
            and usable(PKV_SUBCATEGORY_ID)
        ):
            return DefaultDecision(
                kind="expense",
                category=PKV_SUBCATEGORY,
                source=source,
                evidence=evidence,
                parent_category=PKV_PARENT_CATEGORY,
                treatment="expense",
            )
        if usable(root_category_id(kind, category)):
            return DefaultDecision(kind, category, source, evidence)
    return None
