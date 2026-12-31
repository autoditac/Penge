"""Growney read-only browser export snippet and raw portal payload sanitizer.

Growney's customer portal (``https://mein.growney.de``) exposes structured
read-only JSON endpoints (``GET /user/get-portfolios-data`` and
``GET /performance/render``) plus a single-page SSR transaction list
(``GET /user/transaction``) authenticated via same-origin session cookies
(ADR-0079). This module provides:

1. ``render_browser_export_snippet()`` — a self-contained read-only JavaScript
   snippet for the browser DevTools console on ``mein.growney.de``. It fetches
   goals, ETF holdings (with ISINs, units, NAVs, and ``depotid``), daily
   historical valuations, and transactions using the active session, strips
   all PII/credentials in-browser, and downloads a ``penge.growney-bundle.v1``
   JSON file.
2. ``build_bundle_from_growney_portal_responses(...)`` — a pure Python
   sanitizer that transforms raw portal payloads + parsed transaction rows into
   a validated :class:`~penge.ingest.growney.bundle.GrowneyBundle`.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation

from penge.ingest.growney.bundle import (
    GROWNEY_BUNDLE_SCHEMA,
    BundleHistoricalValuation,
    BundleHolding,
    BundleTransaction,
    GrowneyBundle,
    GrowneyGoalBundle,
)
from penge.ingest.growney.constants import (
    BOOKING_EXTERNAL_ID_PREFIX,
    GROWNEY_WEB_TXN_TYPE_MAP,
    TXN_KIND_BUY,
    TXN_KIND_DEPOSIT,
    TXN_KIND_DIVIDEND,
    TXN_KIND_FEE,
    TXN_KIND_SELL,
    TXN_KIND_TAX,
    TXN_KIND_WITHDRAWAL,
)
from penge.ingest.growney.models import (
    ParsedHistoricalValuation,
    ParsedHolding,
    ParsedTransaction,
)

_DE_DATE_RE = re.compile(r"^(\d{1,2})\.(\d{1,2})\.(\d{4})$")
_ISO_DATE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})")
_OUTFLOW_KINDS = frozenset({TXN_KIND_BUY, TXN_KIND_WITHDRAWAL, TXN_KIND_FEE, TXN_KIND_TAX})
_INFLOW_KINDS = frozenset({TXN_KIND_DEPOSIT, TXN_KIND_DIVIDEND, TXN_KIND_SELL})
_KEYWORD_KIND_RULES: tuple[tuple[tuple[str, ...], str], ...] = (
    (("gebühr",), TXN_KIND_FEE),
    (("steuer", "vorabpauschale"), TXN_KIND_TAX),
    (("ausschütt", "dividende"), TXN_KIND_DIVIDEND),
    (("rücklastschrift", "auszahl"), TXN_KIND_WITHDRAWAL),
    (("lastschrift", "einzahl", "gutschrift"), TXN_KIND_DEPOSIT),
    (("verkauf",), TXN_KIND_SELL),
    (("kauf",), TXN_KIND_BUY),
)


def _parse_decimal(value: object, *, field: str) -> Decimal:
    if isinstance(value, Decimal):
        return value
    if isinstance(value, int | float) and not isinstance(value, bool):
        return Decimal(str(value))
    if isinstance(value, str):
        cleaned = (
            value.replace("\xa0", "")
            .replace("€", "")
            .replace("EUR", "")
            .replace("USD", "")
            .replace("$", "")
            .replace("%", "")
            .strip()
        )
        if not cleaned:
            raise ValueError(f"Empty decimal for {field}")
        if "," in cleaned:
            cleaned = cleaned.replace(".", "").replace(",", ".")
        try:
            return Decimal(cleaned)
        except InvalidOperation as exc:
            raise ValueError(f"Invalid decimal for {field}: {value!r}") from exc
    raise ValueError(f"Unsupported decimal type for {field}: {type(value).__name__}")


def _parse_optional_decimal(value: object, *, field: str) -> Decimal | None:
    if value is None or value == "":
        return None
    return _parse_decimal(value, field=field)


def _parse_date(value: object, *, field: str) -> date:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, str):
        cleaned = value.strip()
        m_iso = _ISO_DATE_RE.match(cleaned)
        if m_iso is not None:
            return date.fromisoformat(m_iso.group(1))
        m_de = _DE_DATE_RE.match(cleaned)
        if m_de is not None:
            return date(int(m_de.group(3)), int(m_de.group(2)), int(m_de.group(1)))
    raise ValueError(f"Unrecognised Growney date for {field}: {value!r}")


def _resolve_web_txn_kind(raw_type: str) -> str:
    cleaned = raw_type.strip()
    mapped = GROWNEY_WEB_TXN_TYPE_MAP.get(cleaned)
    if mapped is not None:
        return mapped
    lowered = cleaned.casefold()
    for label, kind in GROWNEY_WEB_TXN_TYPE_MAP.items():
        if label.casefold() == lowered:
            return kind
    for tokens, kind in _KEYWORD_KIND_RULES:
        if any(tok in lowered for tok in tokens):
            return kind
    raise ValueError(f"Unknown Growney transaction type: {raw_type!r}")


def _normalize_signed_amount(kind: str, amount: Decimal) -> Decimal:
    magnitude = abs(amount)
    if kind in _OUTFLOW_KINDS:
        return -magnitude
    if kind in _INFLOW_KINDS:
        return magnitude
    return amount


def _parse_graphs_depots(graphs: Mapping[str, object]) -> dict[str, list[object]]:
    raw_depots = graphs.get("depots")
    if raw_depots is None or raw_depots == "":
        return {}
    if isinstance(raw_depots, str):
        decoded = json.loads(raw_depots)
        if not isinstance(decoded, dict):
            raise ValueError("Growney graphs.depots JSON string did not decode to an object")
        return {str(k): v for k, v in decoded.items() if isinstance(v, list)}
    if isinstance(raw_depots, Mapping):
        return {str(k): v for k, v in raw_depots.items() if isinstance(v, list)}
    raise ValueError(f"Unsupported graphs.depots type: {type(raw_depots).__name__}")


def _parse_historical_series(
    depot_series: Sequence[object],
) -> tuple[ParsedHistoricalValuation, ...]:
    if not depot_series:
        return ()
    mv_series, *rest = depot_series
    inv_series: object = rest[0] if rest else []
    invested_by_date: dict[date, Decimal] = {}
    if isinstance(inv_series, Sequence) and not isinstance(inv_series, str | bytes):
        for pt in inv_series:
            if not isinstance(pt, Mapping) or pt.get("date") is None or pt.get("value") is None:
                continue
            dt = _parse_date(pt["date"], field="invested.date")
            invested_by_date[dt] = _parse_decimal(pt["value"], field="invested.value")

    by_date: dict[date, ParsedHistoricalValuation] = {}
    if isinstance(mv_series, Sequence) and not isinstance(mv_series, str | bytes):
        for pt in mv_series:
            if not isinstance(pt, Mapping) or pt.get("date") is None or pt.get("value") is None:
                continue
            dt = _parse_date(pt["date"], field="depotwert.date")
            mv = _parse_decimal(pt["value"], field="depotwert.value")
            if mv < 0:
                continue
            by_date[dt] = ParsedHistoricalValuation(
                as_of=dt,
                market_value_eur=mv,
                invested_eur=invested_by_date.get(dt),
            )
    return tuple(by_date[dt] for dt in sorted(by_date))


def _extract_goal_metadata(
    portfolios_data: Mapping[str, object],
) -> tuple[dict[str, Mapping[str, object]], dict[str, str], Decimal]:
    raw_targets = portfolios_data.get("savings_target")
    targets: list[Mapping[str, object]] = (
        [t for t in raw_targets if isinstance(t, Mapping)]
        if isinstance(raw_targets, Sequence) and not isinstance(raw_targets, str | bytes)
        else []
    )
    meta_by_goal: dict[str, Mapping[str, object]] = {}
    goal_id_by_title: dict[str, str] = {}
    for target in targets:
        st_id = target.get("st_id")
        if st_id is None:
            continue
        gid = str(st_id).strip()
        meta_by_goal[gid] = target
        for title_key in ("category-title", "product_title"):
            title_val = target.get(title_key)
            if isinstance(title_val, str) and title_val.strip():
                goal_id_by_title.setdefault(title_val.strip().casefold(), gid)

    combined_totals = portfolios_data.get("combined_totals")
    combined_cash = Decimal("0")
    if isinstance(combined_totals, Mapping):
        parsed_cash = _parse_optional_decimal(
            combined_totals.get("transactionAccountBalance"),
            field="combined_totals.transactionAccountBalance",
        )
        if parsed_cash is not None:
            combined_cash = parsed_cash
    return meta_by_goal, goal_id_by_title, combined_cash


def _extract_transactions_by_goal(
    transaction_rows: Sequence[Mapping[str, object]],
    *,
    meta_by_goal: Mapping[str, Mapping[str, object]],
    goal_id_by_title: Mapping[str, str],
) -> dict[str, list[ParsedTransaction]]:
    txns_by_goal: dict[str, list[ParsedTransaction]] = {}
    single_goal_id = next(iter(meta_by_goal)) if len(meta_by_goal) == 1 else None
    for row in transaction_rows:
        gid_raw = row.get("goal_id")
        row_gid: str | None = str(gid_raw).strip() if gid_raw not in (None, "") else None
        if row_gid is None:
            goal_title = row.get("goal_title")
            if isinstance(goal_title, str) and goal_title.strip():
                row_gid = goal_id_by_title.get(goal_title.strip().casefold())
        row_gid = row_gid or single_goal_id
        if row_gid is None:
            continue

        raw_type = str(row.get("type") or "").strip()
        if not raw_type:
            continue
        kind = _resolve_web_txn_kind(raw_type)
        raw_amount = _parse_decimal(row.get("amount_eur"), field="transaction.amount_eur")
        signed_amount = _normalize_signed_amount(kind, raw_amount)
        tx_date = _parse_date(row.get("date"), field="transaction.date")
        booking_id_raw = row.get("booking_id")
        external_id = (
            f"{BOOKING_EXTERNAL_ID_PREFIX}{str(booking_id_raw).strip()}"
            if booking_id_raw not in (None, "")
            else None
        )
        description = str(row.get("description") or raw_type).strip() or raw_type
        txns_by_goal.setdefault(row_gid, []).append(
            ParsedTransaction(
                bookkeeping_date=tx_date,
                value_date=tx_date,
                kind=kind,
                sutor_type=raw_type,
                venue=None,
                description=description,
                isin=None,
                quantity=None,
                unit_price=None,
                unit_price_currency=None,
                fx_rate=None,
                gross_amount_eur=signed_amount,
                net_amount_eur=signed_amount,
                fees_eur=-signed_amount if kind == TXN_KIND_FEE else None,
                capital_tax_eur=-signed_amount if kind == TXN_KIND_TAX else None,
                church_tax_eur=None,
                external_id=external_id,
            )
        )
    return txns_by_goal


def _extract_holdings_for_goal(
    raw_holdings_map: Mapping[str, object],
) -> tuple[str | None, list[ParsedHolding], list[date]]:
    depot_number: str | None = None
    holdings: list[ParsedHolding] = []
    nav_dates: list[date] = []
    for asset in raw_holdings_map.values():
        if not isinstance(asset, Mapping):
            continue
        if depot_number is None and asset.get("depotid") not in (None, ""):
            depot_number = str(asset["depotid"]).strip()
        isin = str(asset.get("isin") or "").strip().upper()
        if not isin:
            continue
        qty = _parse_decimal(asset.get("denomination"), field="asset.denomination")
        mv_eur = _parse_decimal(asset.get("value"), field="asset.value")
        nav = _parse_optional_decimal(asset.get("nav"), field="asset.nav")
        share = _parse_optional_decimal(asset.get("share"), field="asset.share")
        alloc_pct = (
            (share * Decimal("100")).quantize(Decimal("0.01")) if share is not None else None
        )
        if asset.get("nav_date") not in (None, ""):
            nav_dates.append(_parse_date(asset["nav_date"], field="asset.nav_date"))
        holdings.append(
            ParsedHolding(
                name=str(asset.get("etf_title") or isin).strip(),
                isin=isin,
                lagerstelle=None,
                verwahrart=None,
                allocation_pct=alloc_pct,
                quantity=qty,
                unit="Anteile",
                price=nav,
                price_currency="EUR",
                market_value_eur=mv_eur,
            )
        )
    return depot_number, holdings, nav_dates


def build_bundle_from_growney_portal_responses(
    *,
    portfolios_data: Mapping[str, object],
    performance_data: Mapping[str, object],
    transaction_rows: Sequence[Mapping[str, object]] = (),
    depot_numbers_by_goal: Mapping[str, str] | None = None,
    exported_at: datetime | None = None,
) -> GrowneyBundle:
    """Transform raw ``mein.growney.de`` responses into a sanitized :class:`GrowneyBundle`.

    Explicitly drops ``user``, ``taxes``, IBANs, BICs, TINs, and any other PII
    present in the raw portal payloads.
    """
    meta_by_goal, goal_id_by_title, combined_cash = _extract_goal_metadata(portfolios_data)

    assets_obj = performance_data.get("assets")
    assets_depots_raw = assets_obj.get("depots") if isinstance(assets_obj, Mapping) else {}
    assets_by_goal: dict[str, Mapping[str, object]] = (
        {str(k).strip(): v for k, v in assets_depots_raw.items() if isinstance(v, Mapping)}
        if isinstance(assets_depots_raw, Mapping)
        else {}
    )

    graphs_obj = performance_data.get("graphs")
    graphs_by_goal = _parse_graphs_depots(graphs_obj) if isinstance(graphs_obj, Mapping) else {}
    txns_by_goal = _extract_transactions_by_goal(
        transaction_rows, meta_by_goal=meta_by_goal, goal_id_by_title=goal_id_by_title
    )

    all_goal_ids = sorted(
        set(meta_by_goal) | set(assets_by_goal) | set(graphs_by_goal) | set(txns_by_goal)
    )
    if not all_goal_ids:
        raise ValueError("No Growney goals found in portal responses")

    if len(all_goal_ids) > 1 and combined_cash != 0:
        raise ValueError(
            "Nonzero combined transactionAccountBalance cannot be unambiguously attributed "
            "across multiple Growney goals"
        )

    explicit_depots = depot_numbers_by_goal or {}
    fallback_date = exported_at.date() if exported_at is not None else datetime.now(UTC).date()
    goals: list[GrowneyGoalBundle] = []
    for gid in all_goal_ids:
        meta = meta_by_goal.get(gid, {})
        asset_depot_number, holdings, nav_dates = _extract_holdings_for_goal(
            assets_by_goal.get(gid, {})
        )
        depot_number = asset_depot_number or explicit_depots.get(gid)
        historical = _parse_historical_series(graphs_by_goal.get(gid, ()))
        goal_txns = tuple(
            sorted(
                txns_by_goal.get(gid, ()),
                key=lambda t: (t.bookkeeping_date, t.external_id or ""),
            )
        )
        candidate_dates = [
            *nav_dates,
            *(hv.as_of for hv in historical[-1:]),
            *(t.bookkeeping_date for t in goal_txns[-1:]),
        ]
        goal_as_of = max(candidate_dates) if candidate_dates else fallback_date
        strategy_raw = meta.get("product_title") or meta.get("category-title")
        strategy = (
            str(strategy_raw).strip()
            if isinstance(strategy_raw, str) and strategy_raw.strip()
            else None
        )
        cash_for_goal = combined_cash if len(all_goal_ids) == 1 else Decimal("0")
        if not any((holdings, goal_txns, historical, cash_for_goal != 0)):
            continue
        if not depot_number:
            raise ValueError(
                f"Cannot determine stable depot_number for Growney goal {gid!r} without "
                "holdings depotid or an explicit depot_numbers_by_goal mapping"
            )
        goals.append(
            GrowneyGoalBundle(
                goal_id=gid,
                depot_number=depot_number,
                strategy=strategy,
                as_of=goal_as_of,
                cash_balance_eur=cash_for_goal,
                holdings=tuple(
                    BundleHolding.model_validate(h.model_dump())
                    for h in sorted(holdings, key=lambda h: h.isin)
                ),
                transactions=tuple(
                    BundleTransaction.model_validate(t.model_dump()) for t in goal_txns
                ),
                historical_valuations=tuple(
                    BundleHistoricalValuation.model_validate(hv.model_dump()) for hv in historical
                ),
            )
        )

    if not goals:
        raise ValueError("Growney portal responses yielded no importable goal data")

    return GrowneyBundle(
        schema=GROWNEY_BUNDLE_SCHEMA,
        exported_at=exported_at or datetime.now(UTC),
        as_of=max(g.as_of for g in goals),
        goals=tuple(goals),
    )


def render_browser_export_snippet() -> str:
    """Return a self-contained read-only DevTools snippet for ``https://mein.growney.de``."""
    return r"""/* Penge Growney Read-Only Exporter (penge.growney-bundle.v1, ADR-0079)
 * Usage:
 *   1. Log in to https://mein.growney.de in your browser.
 *   2. Open DevTools -> Console, paste this script, and press Enter.
 *   3. Upload the downloaded growney-bundle-YYYY-MM-DD.json in Penge Imports
 *      (or run `just ingest-growney --bundle --entity-name "Name" <file>`).
 *
 * Read-only GET requests only. Strips user profile, IBAN, BIC, TIN, tax IDs,
 * cookies, and session tokens in-browser before downloading.
 */
(async () => {
  if (location.hostname !== "mein.growney.de") {
    throw new Error("Run this exporter while logged in on https://mein.growney.de.");
  }

  const getJson = async (path) => {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    });
    if (!res.ok) throw new Error(`GET ${path} failed with HTTP ${res.status}`);
    return res.json();
  };

  const getHtml = async (path) => {
    const res = await fetch(path, { credentials: "same-origin" });
    if (!res.ok) throw new Error(`GET ${path} failed with HTTP ${res.status}`);
    return res.text();
  };

  const parseDeNumber = (raw) => {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === "number") return Number.isFinite(raw) ? String(raw) : null;
    const s = String(raw)
      .replace(/\u00a0/g, "")
      .replace(/[€$%]/g, "")
      .replace(/\b(?:EUR|USD)\b/gi, "")
      .trim();
    if (!s) return null;
    const norm = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s;
    const n = Number(norm);
    return Number.isFinite(n) ? norm : null;
  };

  const parseDate = (raw) => {
    if (!raw) return null;
    const s = String(raw).trim();
    const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (iso) return iso[1];
    const de = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (de) return `${de[3]}-${de[2].padStart(2, "0")}-${de[1].padStart(2, "0")}`;
    return null;
  };

  const mapKind = (rawType) => {
    const exact = {
      Einzahlung: "deposit",
      Lastschrift: "deposit",
      Gutschrift: "deposit",
      Auszahlung: "withdrawal",
      "Rücklastschrift": "withdrawal",
      Kauf: "buy",
      Verkauf: "sell",
      "Ausschüttung": "dividend",
      "Gebühr": "fee",
      "Vermögensverwaltungsgebühr": "fee",
      "Servicegebühren": "fee",
      "Rücklastschriftgebühr": "fee",
      Steuer: "tax",
      Steuern: "tax",
      Vorabpauschale: "tax",
    };
    const key = String(rawType || "").trim();
    if (exact[key]) return exact[key];
    const low = key.toLowerCase();
    if (low.includes("gebühr")) return "fee";
    if (low.includes("steuer") || low.includes("vorabpauschale")) return "tax";
    if (low.includes("ausschütt") || low.includes("dividende")) return "dividend";
    if (low.includes("rücklastschrift") || low.includes("auszahl")) return "withdrawal";
    if (low.includes("lastschrift") || low.includes("einzahl") || low.includes("gutschrift")) {
      return "deposit";
    }
    if (low.includes("verkauf")) return "sell";
    if (low.includes("kauf")) return "buy";
    return null;
  };

  const signedAmount = (kind, rawNum) => {
    const mag = Math.abs(Number(rawNum));
    if (!Number.isFinite(mag)) return null;
    const outflows = new Set(["buy", "withdrawal", "fee", "tax"]);
    const val = outflows.has(kind) ? -mag : mag;
    return val.toFixed(2);
  };

  const [portfolios, performance, txHtml] = await Promise.all([
    getJson("/user/get-portfolios-data"),
    getJson("/performance/render"),
    getHtml("/user/transaction"),
  ]);

  const targets = Array.isArray(portfolios?.savings_target) ? portfolios.savings_target : [];
  const metaByGoal = new Map();
  const goalIdByTitle = new Map();
  for (const t of targets) {
    if (t?.st_id === undefined || t?.st_id === null) continue;
    const gid = String(t.st_id).trim();
    metaByGoal.set(gid, t);
    for (const k of ["category-title", "product_title"]) {
      if (typeof t[k] === "string" && t[k].trim()) {
        goalIdByTitle.set(t[k].trim().toLowerCase(), gid);
      }
    }
  }

  const doc = new DOMParser().parseFromString(txHtml, "text/html");
  for (const opt of doc.querySelectorAll('select[name="UserTransactionsQuery[depotid]"] option')) {
    const val = (opt.getAttribute("value") || "").trim();
    const label = (opt.textContent || "").trim().toLowerCase();
    if (val && label) goalIdByTitle.set(label, val);
  }

  const dateSel = ".cell.large-2.medium-3.small-12.line-height-medium";
  const typeSel = ".cell.large-7.medium-6.small-12.line-height-medium";
  const txnsByGoal = new Map();
  for (const row of doc.querySelectorAll(".acc-table-item.transaction")) {
    const bookingClass = [...row.classList].find((c) => /^b_\d+$/.test(c));
    const bookingId = bookingClass ? bookingClass.slice(2) : null;
    const dateText = row.querySelector(dateSel)?.textContent?.trim() || "";
    const goalText = row.querySelector(".saving-target-title-cell")?.textContent?.trim() || "";
    const typeText = row.querySelector(typeSel)?.textContent?.trim() || "";
    const amountText =
      row.querySelector(".text-right.line-height-medium > span")?.textContent?.trim() || "";

    const isoDate = parseDate(dateText);
    const kind = mapKind(typeText);
    const numStr = parseDeNumber(amountText);
    if (!isoDate || !kind || numStr === null) continue;

    let gid = goalIdByTitle.get(goalText.toLowerCase()) || null;
    if (!gid && metaByGoal.size === 1) gid = [...metaByGoal.keys()][0];
    if (!gid) continue;

    const netAmt = signedAmount(kind, numStr);
    if (netAmt === null) continue;
    const posAmt = Math.abs(Number(netAmt)).toFixed(2);
    const list = txnsByGoal.get(gid) || [];
    list.push({
      bookkeeping_date: isoDate,
      value_date: isoDate,
      kind,
      sutor_type: typeText,
      venue: null,
      description: typeText,
      isin: null,
      quantity: null,
      unit_price: null,
      unit_price_currency: null,
      fx_rate: null,
      gross_amount_eur: netAmt,
      net_amount_eur: netAmt,
      fees_eur: kind === "fee" ? posAmt : null,
      capital_tax_eur: kind === "tax" ? posAmt : null,
      church_tax_eur: null,
      external_id: bookingId ? `growney:booking:${bookingId}` : null,
    });
    txnsByGoal.set(gid, list);
  }

  const assetsDepots = performance?.assets?.depots || {};
  let graphsDepots = {};
  if (typeof performance?.graphs?.depots === "string" && performance.graphs.depots.trim()) {
    graphsDepots = JSON.parse(performance.graphs.depots);
  } else if (performance?.graphs?.depots && typeof performance.graphs.depots === "object") {
    graphsDepots = performance.graphs.depots;
  }

  const allGoalIds = [
    ...new Set([
      ...metaByGoal.keys(),
      ...Object.keys(assetsDepots),
      ...Object.keys(graphsDepots),
      ...txnsByGoal.keys(),
    ]),
  ].sort();

  const combinedCashStr =
    parseDeNumber(portfolios?.combined_totals?.transactionAccountBalance) || "0";
  if (allGoalIds.length > 1 && Number(combinedCashStr) !== 0) {
    throw new Error(
      "Nonzero shared transactionAccountBalance cannot be attributed across multiple goals.",
    );
  }

  const goals = [];
  for (const gid of allGoalIds) {
    const meta = metaByGoal.get(gid) || {};
    const rawAssets = assetsDepots[gid] || {};
    let depotNumber = null;
    const holdings = [];
    const navDates = [];

    for (const asset of Object.values(rawAssets)) {
      if (!asset || typeof asset !== "object") continue;
      if (!depotNumber && asset.depotid) depotNumber = String(asset.depotid).trim();
      const isin = String(asset.isin || "").trim().toUpperCase();
      if (!isin) continue;
      const qty = parseDeNumber(asset.denomination);
      const mv = parseDeNumber(asset.value);
      if (qty === null || mv === null) {
        throw new Error(`Unparseable Growney ETF holding for goal ${gid}, ISIN ${isin}.`);
      }
      const nav = parseDeNumber(asset.nav);
      const share = parseDeNumber(asset.share);
      const navDate = parseDate(asset.nav_date);
      if (navDate) navDates.push(navDate);
      holdings.push({
        name: String(asset.etf_title || isin).trim(),
        isin,
        lagerstelle: null,
        verwahrart: null,
        allocation_pct: share !== null ? (Number(share) * 100).toFixed(2) : null,
        quantity: qty,
        unit: "Anteile",
        price: nav,
        price_currency: "EUR",
        market_value_eur: mv,
      });
    }

    const pair = Array.isArray(graphsDepots[gid]) ? graphsDepots[gid] : [];
    const mvPts = Array.isArray(pair[0]) ? pair[0] : [];
    const invPts = Array.isArray(pair[1]) ? pair[1] : [];
    const invByDate = new Map();
    for (const pt of invPts) {
      const d = parseDate(pt?.date);
      const v = parseDeNumber(pt?.value);
      if (d && v !== null) invByDate.set(d, v);
    }
    const histByDate = new Map();
    for (const pt of mvPts) {
      const d = parseDate(pt?.date);
      const v = parseDeNumber(pt?.value);
      if (d && v !== null && Number(v) >= 0) {
        histByDate.set(d, {
          as_of: d,
          market_value_eur: v,
          invested_eur: invByDate.has(d) ? invByDate.get(d) : null,
        });
      }
    }
    const historical_valuations = [...histByDate.keys()]
      .sort()
      .map((d) => histByDate.get(d));

    const transactions = (txnsByGoal.get(gid) || []).sort((a, b) =>
      `${a.bookkeeping_date}:${a.external_id || ""}`.localeCompare(
        `${b.bookkeeping_date}:${b.external_id || ""}`,
      ),
    );

    const candidateDates = [
      ...navDates,
      ...(historical_valuations.length
        ? [historical_valuations[historical_valuations.length - 1].as_of]
        : []),
      ...(transactions.length ? [transactions[transactions.length - 1].bookkeeping_date] : []),
    ].sort();
    const goalAsOf = candidateDates.length
      ? candidateDates[candidateDates.length - 1]
      : new Date().toISOString().slice(0, 10);

    const strategy =
      (typeof meta.product_title === "string" && meta.product_title.trim()) ||
      (typeof meta["category-title"] === "string" && meta["category-title"].trim()) ||
      null;
    const cash_balance_eur = allGoalIds.length === 1 ? combinedCashStr : "0";

    if (
      !holdings.length &&
      !transactions.length &&
      !historical_valuations.length &&
      Number(cash_balance_eur) === 0
    ) {
      continue;
    }

    if (!depotNumber) {
      throw new Error(
        `Cannot determine stable depot_number for Growney goal ${gid}; aborting to avoid ` +
          "creating a duplicate account without a custodian depot id.",
      );
    }

    goals.push({
      goal_id: gid,
      depot_number: depotNumber,
      strategy,
      as_of: goalAsOf,
      cash_balance_eur,
      holdings: holdings.sort((a, b) => a.isin.localeCompare(b.isin)),
      transactions,
      historical_valuations,
    });
  }

  if (!goals.length) {
    throw new Error("No importable Growney goals were found in the current session.");
  }

  const bundleAsOf = goals.map((g) => g.as_of).sort().slice(-1)[0];
  const bundle = {
    schema: "penge.growney-bundle.v1",
    exported_at: new Date().toISOString(),
    as_of: bundleAsOf,
    goals,
  };

  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `growney-bundle-${bundleAsOf}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  console.info(
    `[Penge] Exported growney-bundle-${bundleAsOf}.json: ` +
      `${goals.length} goal(s), ` +
      `${goals.reduce((n, g) => n + g.holdings.length, 0)} holdings, ` +
      `${goals.reduce((n, g) => n + g.transactions.length, 0)} transactions, ` +
      `${goals.reduce((n, g) => n + g.historical_valuations.length, 0)} historical valuation days.`,
  );
})();
"""


__all__ = [
    "build_bundle_from_growney_portal_responses",
    "render_browser_export_snippet",
]
