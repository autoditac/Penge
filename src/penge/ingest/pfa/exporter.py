"""Mit PFA read-only browser export snippet and raw API response sanitizer.

Mit PFA protects its SPA JSON endpoints under ``https://mit.pfa.dk/ds/api/...``
exclusively with MitID ``HttpOnly`` session cookies (ADR-0073). Rather than
automating MitID or storing credentials, this module provides:

1. ``render_browser_export_snippet(...)`` — a self-contained read-only JavaScript
   snippet to paste in the browser DevTools console after logging into Mit PFA.
   It fetches only allowlisted read-only endpoints using the active same-origin
   session, strips all PII/tokens (such as ``cprnr``, ``firmaNavn``, ``token``),
   and downloads a ``penge.mit-pfa-bundle.v1`` JSON file.
2. ``build_bundle_from_mit_pfa_responses(...)`` — a pure Python converter that
   transforms raw Mit PFA SPA JSON payloads into a validated, sanitized
   :class:`~penge.ingest.pfa.bundle.MitPfaBundle`.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from typing import Literal

from penge.ingest.pfa.bundle import MIT_PFA_BUNDLE_SCHEMA, MitPfaBundle
from penge.ingest.pfa.constants import SCHEME_HEADER_MAP
from penge.ingest.pfa.models import (
    ParsedPayoutProjection,
    ParsedPolicyBalanceObservation,
    ParsedPolicyContribution,
    ParsedPolicySummary,
    ParsedProduct,
)

_ISO_OR_DK_DATE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})|^(\d{2})\.(\d{2})\.(\d{4})$")
_SCHEME_LITERAL = Literal["aldersopsparing", "ratepension", "livrente"]


def _to_decimal(value: object, *, field: str) -> Decimal:
    """Convert JSON int/float/str numeric values to 2-decimal ``Decimal`` safely."""
    if isinstance(value, bool) or value is None:
        raise ValueError(f"Expected numeric value for {field}")
    if isinstance(value, Decimal):
        return value.quantize(Decimal("0.01"))
    if isinstance(value, int):
        return Decimal(value).quantize(Decimal("0.01"))
    if isinstance(value, float):
        return Decimal(str(value)).quantize(Decimal("0.01"))
    if isinstance(value, str):
        cleaned = value.strip().replace("kr.", "").replace("kr", "").replace("DKK", "").strip()
        if "," in cleaned and "." in cleaned:
            cleaned = cleaned.replace(".", "").replace(",", ".")
        elif "," in cleaned:
            cleaned = cleaned.replace(",", ".")
        try:
            return Decimal(cleaned).quantize(Decimal("0.01"))
        except InvalidOperation as exc:
            raise ValueError(f"Invalid decimal value for {field}: {value!r}") from exc
    raise ValueError(f"Unsupported numeric type for {field}: {type(value).__name__}")


def _to_optional_decimal(value: object, *, field: str) -> Decimal | None:
    if value is None or value == "":
        return None
    return _to_decimal(value, field=field)


def _to_date(value: object, *, field: str) -> date:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if not isinstance(value, str):
        raise ValueError(f"Expected date string for {field}")
    match = _ISO_OR_DK_DATE.match(value.strip())
    if not match:
        raise ValueError(f"Unrecognised date format for {field}: {value!r}")
    if match.group(1) is not None:
        return date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    return date(int(match.group(6)), int(match.group(5)), int(match.group(4)))


def _canonical_scheme_kind(label: str) -> _SCHEME_LITERAL:
    norm = " ".join(label.strip().lower().split())
    for header in sorted(SCHEME_HEADER_MAP, key=len, reverse=True):
        if header in norm:
            kind = SCHEME_HEADER_MAP[header]
            if kind in ("aldersopsparing", "ratepension", "livrente"):
                return kind  # type: ignore[return-value]  # narrowed by explicit membership check
    raise ValueError(f"Unsupported Mit PFA product label: {label!r}")


def _extract_products(
    raw_products: Sequence[Mapping[str, object]] | None,
) -> tuple[ParsedProduct, ...]:
    if not raw_products:
        return ()
    out: list[ParsedProduct] = []
    for item in raw_products:
        label = str(item.get("scheme_kind") or item.get("label") or item.get("name") or "")
        amount = item.get("balance_dkk")
        if amount is None:
            amount = item.get("beloeb", item.get("value"))
        out.append(
            ParsedProduct(
                scheme_kind=_canonical_scheme_kind(label),
                balance_dkk=_to_decimal(amount, field="product.balance_dkk"),
            )
        )
    return tuple(out)


def _extract_historical_balances(
    afkast_by_date: Mapping[str, Mapping[str, object]] | None,
) -> tuple[ParsedPolicyBalanceObservation, ...]:
    if not afkast_by_date:
        return ()
    observations: list[ParsedPolicyBalanceObservation] = []
    for raw_date, payload in sorted(afkast_by_date.items()):
        obs_date = _to_date(raw_date, field="afkast.as_of")
        lines = payload.get("afkastLinier")
        fleksibel: Decimal | None = None
        kundekapital: Decimal | None = None
        total = Decimal("0.00")
        return_ytd = Decimal("0.00")
        if isinstance(lines, list) and lines:
            for row in lines:
                if not isinstance(row, Mapping):
                    continue
                opsparing = _to_decimal(row.get("opsparing", 0), field="afkastLinier.opsparing")
                afkast = _to_decimal(row.get("afkastBeloeb", 0), field="afkastLinier.afkastBeloeb")
                total += opsparing
                return_ytd += afkast
                content_id = str(row.get("contentId") or "")
                if content_id == "DL.AF01.C141":
                    fleksibel = opsparing
                elif content_id == "DL.AF01.C146":
                    kundekapital = opsparing
        else:
            total = _to_decimal(payload.get("totalOpsparing"), field="afkast.totalOpsparing")
            ret = _to_optional_decimal(payload.get("afkast"), field="afkast.afkast")
            return_ytd = ret if ret is not None else Decimal("0.00")
        observations.append(
            ParsedPolicyBalanceObservation(
                as_of=obs_date,
                total_dkk=total,
                fleksibel_dkk=fleksibel,
                kundekapital_dkk=kundekapital,
                return_ytd_dkk=return_ytd,
            )
        )
    return tuple(observations)


def _extract_policy_summary(
    opsparing: Mapping[str, object] | None,
) -> tuple[date | None, ParsedPolicySummary | None]:
    if not opsparing:
        return None, None
    period_from = _to_date(
        opsparing.get("startDato") or opsparing.get("fraDato"),
        field="opsparing.startDato",
    )
    aaok: Decimal | None = None
    aaop: Decimal | None = None
    aaop_block = opsparing.get("aaopAaok")
    if isinstance(aaop_block, Mapping):
        aaok = _to_optional_decimal(
            aaop_block.get("aaokaaopEndeligSumKroner")
            or aaop_block.get("aaokaaopForeloebligSumKroner"),
            field="aaopAaok.sumKroner",
        )
        raw_pct = aaop_block.get("aaokaaopEndeligSumProcent") or aaop_block.get(
            "aaokaaopForeloebligSumProcent"
        )
        if raw_pct is not None and raw_pct != "":
            aaop = Decimal(str(raw_pct).replace(",", ".")).quantize(Decimal("0.0001"))

    summary = ParsedPolicySummary(
        opening_balance_dkk=_to_decimal(
            opsparing.get("primoOpsparing", opsparing.get("opening_balance_dkk")),
            field="opsparing.primoOpsparing",
        ),
        closing_balance_dkk=_to_decimal(
            opsparing.get("ultimoOpsparing", opsparing.get("closing_balance_dkk")),
            field="opsparing.ultimoOpsparing",
        ),
        contributions_dkk=_to_decimal(
            opsparing.get("indbetaling", opsparing.get("contributions_dkk", 0)),
            field="opsparing.indbetaling",
        ),
        labour_market_contribution_dkk=_to_decimal(
            opsparing.get(
                "arbejdsmarkedsbidrag",
                opsparing.get("labour_market_contribution_dkk", 0),
            ),
            field="opsparing.arbejdsmarkedsbidrag",
        ),
        insurance_dkk=_to_decimal(
            opsparing.get("betalingForsikringer", opsparing.get("insurance_dkk", 0)),
            field="opsparing.betalingForsikringer",
        ),
        administration_dkk=_to_decimal(
            opsparing.get(
                "betalingForAdministrationOgService",
                opsparing.get("administration_dkk", 0),
            ),
            field="opsparing.betalingForAdministrationOgService",
        ),
        other_dkk=_to_decimal(
            opsparing.get("oevrigePoster", opsparing.get("other_dkk", 0)),
            field="opsparing.oevrigePoster",
        ),
        return_dkk=_to_decimal(
            opsparing.get("afkast", opsparing.get("return_dkk", 0)),
            field="opsparing.afkast",
        ),
        unsettled_pal_skat_dkk=_to_optional_decimal(
            opsparing.get("ikkeAfregnetPensionsafkastskat"),
            field="opsparing.ikkeAfregnetPensionsafkastskat",
        ),
        pending_rebate_dkk=_to_optional_decimal(
            opsparing.get("endnuIkkeTilskrevetRabat"),
            field="opsparing.endnuIkkeTilskrevetRabat",
        ),
        settled_pal_skat_dkk=_to_optional_decimal(
            opsparing.get("afregnetPensionsafkastskat"),
            field="opsparing.afregnetPensionsafkastskat",
        ),
        aaok_dkk=aaok,
        aaop_pct=aaop,
    )
    return period_from, summary


def _extract_contributions(
    indbetaling: Mapping[str, object] | None,
) -> tuple[ParsedPolicyContribution, ...]:
    if not indbetaling:
        return ()
    months = indbetaling.get("indbetalingerPrMaaned")
    raw_items: list[Mapping[str, object]] = []
    if isinstance(months, list):
        for month in months:
            if not isinstance(month, Mapping):
                continue
            entries = month.get("indbetalinger")
            if isinstance(entries, list):
                raw_items.extend(entry for entry in entries if isinstance(entry, Mapping))
    else:
        direct = indbetaling.get("indbetalinger")
        if isinstance(direct, list):
            raw_items.extend(entry for entry in direct if isinstance(entry, Mapping))

    out: list[ParsedPolicyContribution] = []
    for entry in raw_items:
        payment_date = _to_date(
            entry.get("indbetalingsDato") or entry.get("indregnetDato"),
            field="indbetaling.indbetalingsDato",
        )
        period_from = (
            _to_date(entry["fraDato"], field="indbetaling.fraDato")
            if entry.get("fraDato")
            else None
        )
        period_to = (
            _to_date(entry["tilDato"], field="indbetaling.tilDato")
            if entry.get("tilDato")
            else None
        )
        # Never copy ``firmaNavn`` (employer PII) into the sanitized bundle.
        source: Literal["employer", "employee", "combined"] = (
            "employer" if entry.get("firmaNavn") else "combined"
        )
        out.append(
            ParsedPolicyContribution(
                payment_date=payment_date,
                period_from=period_from,
                period_to=period_to,
                amount_dkk=_to_decimal(entry.get("beloeb"), field="indbetaling.beloeb"),
                source=source,
            )
        )
    return tuple(out)


def _extract_payout_projections(
    udbetalingsplan: Mapping[str, object] | None,
) -> tuple[ParsedPayoutProjection, ...]:
    if not udbetalingsplan:
        return ()
    raw_rows = udbetalingsplan.get("udbetalinger") or udbetalingsplan.get("rows")
    if not isinstance(raw_rows, list):
        return ()
    out: list[ParsedPayoutProjection] = []
    for row in raw_rows:
        if not isinstance(row, Mapping):
            continue
        raw_year = row.get("aar") if "aar" in row else row.get("year")
        if raw_year is None:
            continue
        raw_age = row.get("alder") if "alder" in row else row.get("age")
        out.append(
            ParsedPayoutProjection(
                year=int(str(raw_year)),
                age=int(str(raw_age)) if raw_age is not None else None,
                ratepension_pre_tax_dkk=_to_decimal(
                    row.get("ratepension", row.get("ratepension_pre_tax_dkk", 0)),
                    field="payout.ratepension",
                ),
                livrente_pre_tax_dkk=_to_decimal(
                    row.get("livrente", row.get("livrente_pre_tax_dkk", 0)),
                    field="payout.livrente",
                ),
                aldersopsparing_pre_tax_dkk=_to_decimal(
                    row.get("aldersopsparing", row.get("aldersopsparing_pre_tax_dkk", 0)),
                    field="payout.aldersopsparing",
                ),
                public_pension_pre_tax_dkk=_to_decimal(
                    row.get("offentligPension", row.get("public_pension_pre_tax_dkk", 0)),
                    field="payout.offentligPension",
                ),
                after_tax_total_dkk=_to_optional_decimal(
                    row.get("efterSkatTotal", row.get("after_tax_total_dkk")),
                    field="payout.efterSkatTotal",
                ),
            )
        )
    return tuple(out)


def build_bundle_from_mit_pfa_responses(
    *,
    policy_number: str,
    as_of: date,
    products: Sequence[Mapping[str, object]] | None = None,
    products_total_dkk: Decimal | None = None,
    opsparing: Mapping[str, object] | None = None,
    afkast_by_date: Mapping[str, Mapping[str, object]] | None = None,
    indbetaling: Mapping[str, object] | None = None,
    udbetalingsplan: Mapping[str, object] | None = None,
    exported_at: datetime | None = None,
) -> MitPfaBundle:
    """Transform raw Mit PFA SPA JSON payloads into a sanitized ``MitPfaBundle``."""
    period_from, summary = _extract_policy_summary(opsparing)
    return MitPfaBundle(
        schema=MIT_PFA_BUNDLE_SCHEMA,
        exported_at=exported_at or datetime.now(tz=UTC),
        policy_number=policy_number.strip(),
        as_of=as_of,
        period_from=period_from,
        products_total_dkk=products_total_dkk,
        products=_extract_products(products),
        policy_summary=summary,
        historical_balances=_extract_historical_balances(afkast_by_date),
        contributions=_extract_contributions(indbetaling),
        payout_projections=_extract_payout_projections(udbetalingsplan),
    )


def render_browser_export_snippet(
    *,
    year: int | None = None,
    include_month_ends: bool = True,
) -> str:
    """Return a read-only DevTools console script for ``https://mit.pfa.dk``.

    The user logs into Mit PFA via MitID, opens DevTools Console on
    ``https://mit.pfa.dk/minopsparing/<policyId>``, and pastes this snippet.
    It calls only read-only ``GET /ds/api/...`` endpoints with the active
    same-origin session, drops PII (``cprnr``, ``firmaNavn``, document tokens),
    and downloads a validated ``penge.mit-pfa-bundle.v1`` JSON file.
    """
    target_year = year if year is not None else date.today().year
    config_json = json.dumps(
        {
            "schema": MIT_PFA_BUNDLE_SCHEMA,
            "year": target_year,
            "includeMonthEnds": include_month_ends,
        },
        separators=(",", ":"),
    )
    return f"""(async () => {{
  const CFG = {config_json};
  const getJson = async (path) => {{
    const res = await fetch(path, {{ credentials: "same-origin" }});
    if (!res.ok) throw new Error(`GET ${{path}} -> HTTP ${{res.status}}`);
    return res.json();
  }};
  const fmtDmy = (d) =>
    `${{String(d.getDate()).padStart(2, "0")}}.` +
    `${{String(d.getMonth() + 1).padStart(2, "0")}}.${{d.getFullYear()}}`;
  const fmtIso = (d) =>
    `${{d.getFullYear()}}-` +
    `${{String(d.getMonth() + 1).padStart(2, "0")}}-` +
    `${{String(d.getDate()).padStart(2, "0")}}`;
  const num2 = (v) => (v === null || v === undefined ? null : Number(v).toFixed(2));
  const toIso = (s) =>
    /^\\d{{2}}\\.\\d{{2}}\\.\\d{{4}}$/.test(s)
      ? `${{s.slice(6, 10)}}-${{s.slice(3, 5)}}-${{s.slice(0, 2)}}`
      : s.slice(0, 10);

  const overview = await getJson("/ds/api/temp/opsparing");
  const policy = overview?.policer?.[0];
  if (!policy?.id) throw new Error("No PFA policy found on /ds/api/temp/opsparing");
  const policyId = String(policy.id);
  const today = new Date();
  const asOf = fmtIso(today);

  // 1. Historical month-end policy totals via /ds/api/temp/afkast
  const historicalBalances = [];
  if (CFG.includeMonthEnds) {{
    const dates = [new Date(CFG.year - 1, 11, 31)];
    for (let m = 0; m < 12; m++) {{
      const end = new Date(CFG.year, m + 1, 0);
      if (end <= today) dates.push(end);
    }}
    for (const d of dates) {{
      const yr = d.getFullYear() < CFG.year ? d.getFullYear() : CFG.year;
      const url = `/ds/api/temp/afkast/${{policyId}}/01.01.${{yr}}/${{fmtDmy(d)}}`;
      const data = await getJson(url);
      const lines = Array.isArray(data?.afkastLinier) ? data.afkastLinier : [];
      let total = 0, ret = 0, fleksibel = null, kundekapital = null;
      for (const l of lines) {{
        const val = Number(l.opsparing || 0);
        total += val;
        ret += Number(l.afkastBeloeb || 0);
        if (l.contentId === "DL.AF01.C141") fleksibel = val;
        if (l.contentId === "DL.AF01.C146") kundekapital = val;
      }}
      historicalBalances.push({{
        as_of: fmtIso(d),
        total_dkk: num2(total),
        fleksibel_dkk: num2(fleksibel),
        kundekapital_dkk: num2(kundekapital),
        return_ytd_dkk: num2(ret),
      }});
    }}
  }}

  // 2. Dated monthly contributions (strip firmaNavn / employer PII)
  const indb = await getJson(`/ds/api/indbetaling/${{policyId}}/${{CFG.year}}`);
  const contributions = [];
  for (const m of (indb?.indbetalingerPrMaaned || [])) {{
    for (const item of (m?.indbetalinger || [])) {{
      const rawDate = item.indbetalingsDato || item.indregnetDato;
      if (!rawDate) continue;
      contributions.push({{
        payment_date: toIso(String(rawDate)),
        period_from: item.fraDato ? toIso(String(item.fraDato)) : null,
        period_to: item.tilDato ? toIso(String(item.tilDato)) : null,
        amount_dkk: num2(item.beloeb || 0),
        source: item.firmaNavn ? "employer" : "combined",
      }});
    }}
  }}

  // 3. Extract current product split from Opsparingsoversigt DOM if open
  const products = [];
  for (const tr of Array.from(document.querySelectorAll("tr"))) {{
    const txt = (tr.innerText || "").toLowerCase();
    const m = txt.match(/([0-9.]+,\\d{{2}})\\s*kr/);
    if (!m) continue;
    const bal = m[1].replace(/\\./g, "").replace(",", ".");
    if (txt.includes("ratepension")) {{
      products.push({{ scheme_kind: "ratepension", balance_dkk: bal }});
    }} else if (txt.includes("livspension") || txt.includes("livrente")) {{
      products.push({{ scheme_kind: "livrente", balance_dkk: bal }});
    }} else if (txt.includes("aldersopsparing")) {{
      products.push({{ scheme_kind: "aldersopsparing", balance_dkk: bal }});
    }}
  }}

  // 4. Assemble sanitized bundle (zero cookies, tokens, CPR numbers, or employer names)
  const bundle = {{
    schema: CFG.schema,
    exported_at: today.toISOString(),
    policy_number: policyId,
    as_of: asOf,
    products,
    historical_balances: historicalBalances,
    contributions,
  }};

  const blob = new Blob([JSON.stringify(bundle, null, 2)], {{ type: "application/json" }});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `mit-pfa-bundle-${{asOf}}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  console.log("Downloaded", a.download, {{
    products: products.length,
    historical_balances: historicalBalances.length,
    contributions: contributions.length,
  }});
}})();"""
