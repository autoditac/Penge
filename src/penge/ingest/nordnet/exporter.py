"""Nordnet read-only browser export snippet and raw `/api/2/...` sanitizer.

Nordnet's official External API onboarding is currently closed (#284), while
the Nordnet web SPA (`https://www.nordnet.dk`) fetches structured JSON from
same-origin `/api/2/...` endpoints using the user's interactive MitID session
(ADR-0074). This module provides:

1. ``render_browser_export_snippet(...)`` — a self-contained read-only
   JavaScript snippet for the browser DevTools console on ``nordnet.dk``.
   It fetches accounts, positions, ledgers, and transactions using the active
   same-origin session, strips PII/credentials in-browser, and downloads a
   ``penge.nordnet-bundle.v1`` JSON file.
2. ``build_bundle_from_nordnet_api_responses(...)`` — a pure Python sanitizer
   that transforms raw Nordnet `/api/2/...` payloads into a validated
   :class:`~penge.ingest.nordnet.bundle.NordnetBundle`.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation

from penge.ingest.nordnet.bundle import NORDNET_BUNDLE_SCHEMA, NordnetBundle
from penge.ingest.nordnet.constants import (
    TXN_KIND_BUY,
    TXN_KIND_CASH_INTEREST,
    TXN_KIND_DEPOSIT,
    TXN_KIND_DIVIDEND,
    TXN_KIND_SELL,
    TXN_KIND_TAX_ASK_CHARGE,
    TXN_KIND_TAX_ASK_PAYMENT,
    TXN_KIND_WITHDRAWAL,
)
from penge.ingest.nordnet.models import (
    ParsedCashBalance,
    ParsedHolding,
    ParsedHoldingsFile,
    ParsedTransaction,
)
from penge.ingest.nordnet.parser import _extract_counter_account, _resolve_canonical_kind

# Additional API-level English/code transaction types Nordnet `/api/2` may emit.
_API_TXN_TYPE_ALIASES: dict[str, str] = {
    "BUY": TXN_KIND_BUY,
    "BOUGHT": TXN_KIND_BUY,
    "SELL": TXN_KIND_SELL,
    "SOLD": TXN_KIND_SELL,
    "DIVIDEND": TXN_KIND_DIVIDEND,
    "DEPOSIT": TXN_KIND_DEPOSIT,
    "WITHDRAWAL": TXN_KIND_WITHDRAWAL,
    "INTEREST": TXN_KIND_CASH_INTEREST,
    "CREDIT_INTEREST": TXN_KIND_CASH_INTEREST,
    "DEBIT_INTEREST": TXN_KIND_CASH_INTEREST,
    "TAX_ASK_CHARGE": TXN_KIND_TAX_ASK_CHARGE,
    "TAX_ASK_PAYMENT": TXN_KIND_TAX_ASK_PAYMENT,
}


_EPOCH_MS_THRESHOLD = 1e11
_ISO_DATE_LEN = 10


def _extract_amount(value: object) -> tuple[Decimal | None, str | None]:
    """Extract ``(Decimal, currency)`` from a Nordnet scalar or ``{value, currency}`` dict."""
    if value is None or isinstance(value, bool):
        return None, None
    if isinstance(value, Mapping):
        dec, _ = _extract_amount(value.get("value"))
        ccy = value.get("currency")
        return dec, (str(ccy).strip().upper() if ccy else None)
    if isinstance(value, Decimal | int | float):
        return (value if isinstance(value, Decimal) else Decimal(str(value))), None
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None, None
        cleaned = cleaned.replace(".", "").replace(",", ".") if "," in cleaned else cleaned
        try:
            return Decimal(cleaned), None
        except InvalidOperation as exc:
            raise ValueError(f"Invalid Nordnet decimal value: {value!r}") from exc
    raise ValueError(f"Unsupported Nordnet amount type: {type(value).__name__}")


def _to_date(value: object, *, field: str) -> date:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, int | float) and not isinstance(value, bool):
        # Nordnet `/api/2` sometimes encodes dates as epoch milliseconds.
        numeric = float(value)
        seconds = numeric / 1000.0 if numeric > _EPOCH_MS_THRESHOLD else numeric
        return datetime.fromtimestamp(seconds, tz=UTC).date()
    if isinstance(value, str):
        cleaned = value.strip()
        if len(cleaned) >= _ISO_DATE_LEN:
            return date.fromisoformat(cleaned[:_ISO_DATE_LEN])
    raise ValueError(f"Unrecognised Nordnet date for {field}: {value!r}")


def _to_optional_date(value: object, *, field: str) -> date | None:
    if value is None or value == "":
        return None
    return _to_date(value, field=field)


def _resolve_api_txn_kind(
    *,
    raw_type: str,
    amount: Decimal,
    counter_account: str | None,
) -> str:
    upper = raw_type.strip().upper()
    if upper in _API_TXN_TYPE_ALIASES:
        return _API_TXN_TYPE_ALIASES[upper]
    return _resolve_canonical_kind(
        nordnet_type=upper,
        amount=amount,
        counter_account=counter_account,
    )


def _extract_holdings_for_account(
    *,
    account_number: str,
    as_of: date,
    raw_positions: Sequence[Mapping[str, object]],
) -> ParsedHoldingsFile:
    holdings: list[ParsedHolding] = []
    for pos in raw_positions:
        instrument = pos.get("instrument")
        inst_map = instrument if isinstance(instrument, Mapping) else {}
        name = str(inst_map.get("name") or pos.get("name") or "").strip()
        if not name:
            continue
        qty, _ = _extract_amount(pos.get("qty", pos.get("quantity")))
        if qty is None:
            raise ValueError(f"Nordnet position {name!r} is missing qty")
        avg_cost, avg_ccy = _extract_amount(pos.get("acq_price"))
        last_price, price_ccy = _extract_amount(
            pos.get("main_market_price") or pos.get("morning_price") or pos.get("last_price")
        )
        mv_dkk, mv_ccy = _extract_amount(
            pos.get("market_value_acc") or pos.get("market_value_dkk") or pos.get("market_value")
        )
        currency = (
            str(inst_map.get("currency") or pos.get("currency") or price_ccy or avg_ccy or mv_ccy)
            .strip()
            .upper()
        )
        if not currency or currency == "NONE":
            currency = "DKK"
        raw_isin = inst_map.get("isin") or pos.get("isin")
        holdings.append(
            ParsedHolding(
                name=name,
                currency=currency,
                quantity=qty,
                avg_cost=avg_cost,
                last_price=last_price,
                market_value_dkk=mv_dkk,
                return_pct=None,
                return_dkk=None,
                isin=str(raw_isin).strip() if raw_isin else None,
            )
        )
    return ParsedHoldingsFile(
        account_number=account_number,
        as_of=as_of,
        holdings=tuple(holdings),
    )


def _extract_cash_for_account(
    *,
    account_number: str,
    as_of: date,
    raw_ledgers: Mapping[str, object] | Sequence[Mapping[str, object]],
) -> list[ParsedCashBalance]:
    entries: list[Mapping[str, object]] = []
    if isinstance(raw_ledgers, Mapping):
        nested = raw_ledgers.get("ledgers")
        if isinstance(nested, list):
            entries.extend(item for item in nested if isinstance(item, Mapping))
    else:
        entries.extend(item for item in raw_ledgers if isinstance(item, Mapping))

    out: list[ParsedCashBalance] = []
    for ledger in entries:
        saldo, ccy_from_val = _extract_amount(
            ledger.get("account_sum") or ledger.get("own_capital") or ledger.get("saldo")
        )
        if saldo is None:
            continue
        raw_ccy = ledger.get("currency") or ccy_from_val or "DKK"
        out.append(
            ParsedCashBalance(
                account_number=account_number,
                currency=str(raw_ccy).strip().upper(),
                saldo=saldo,
                as_of=as_of,
            )
        )
    return out


def _extract_transactions_for_account(
    *,
    account_number: str,
    raw_transactions: Sequence[Mapping[str, object]],
) -> list[ParsedTransaction]:
    out: list[ParsedTransaction] = []
    for txn in raw_transactions:
        raw_id = txn.get("transaction_id") or txn.get("id") or txn.get("nordnet_id")
        if raw_id is None:
            raise ValueError("Nordnet transaction payload is missing transaction_id")
        nordnet_type = str(
            txn.get("transaction_type_name")
            or txn.get("transaction_type")
            or txn.get("nordnet_type")
            or ""
        ).strip()
        raw_text = txn.get("transaction_text") or txn.get("text")
        text = str(raw_text).strip() if raw_text else None
        counter_account = _extract_counter_account(text)
        amount, amount_ccy = _extract_amount(txn.get("amount"))
        if amount is None:
            raise ValueError(f"Nordnet transaction {raw_id!r} is missing amount")
        currency = str(txn.get("amount_currency") or amount_ccy or "DKK").strip().upper()
        canonical_kind = _resolve_api_txn_kind(
            raw_type=nordnet_type,
            amount=amount,
            counter_account=counter_account,
        )
        instrument = txn.get("instrument")
        inst_map = instrument if isinstance(instrument, Mapping) else {}
        inst_name = inst_map.get("name") or txn.get("instrument_name")
        raw_isin = inst_map.get("isin") or txn.get("isin")
        qty, _ = _extract_amount(txn.get("quantity", txn.get("qty")))
        price, _ = _extract_amount(txn.get("price"))
        fees, _ = _extract_amount(txn.get("total_charges", txn.get("fees")))
        saldo, _ = _extract_amount(txn.get("balance", txn.get("saldo")))
        fx_rate, _ = _extract_amount(txn.get("exchange_rate", txn.get("fx_rate")))
        book_date = _to_date(
            txn.get("accounting_date") or txn.get("bookkeeping_date"),
            field="transaction.accounting_date",
        )
        out.append(
            ParsedTransaction(
                nordnet_id=str(raw_id).strip(),
                bookkeeping_date=book_date,
                trade_date=_to_optional_date(
                    txn.get("business_date") or txn.get("trade_date"),
                    field="transaction.business_date",
                ),
                value_date=_to_optional_date(
                    txn.get("settlement_date") or txn.get("value_date"),
                    field="transaction.settlement_date",
                ),
                account_number=account_number,
                nordnet_type=nordnet_type,
                canonical_kind=canonical_kind,
                instrument_name=str(inst_name).strip() if inst_name else None,
                isin=str(raw_isin).strip().upper() if raw_isin else None,
                quantity=qty,
                price=price,
                fees=fees,
                amount=amount,
                amount_currency=currency,
                saldo=saldo,
                fx_rate=fx_rate,
                text=text,
                counter_account=counter_account,
            )
        )
    return out


def build_bundle_from_nordnet_api_responses(
    *,
    as_of: date,
    accounts: Sequence[Mapping[str, object]],
    positions_by_account: Mapping[str, Sequence[Mapping[str, object]]] | None = None,
    ledgers_by_account: Mapping[str, Mapping[str, object] | Sequence[Mapping[str, object]]]
    | None = None,
    transactions_by_account: Mapping[str, Sequence[Mapping[str, object]]] | None = None,
    exported_at: datetime | None = None,
) -> NordnetBundle:
    """Transform raw Nordnet `/api/2/...` JSON payloads into a sanitized bundle."""
    holdings_files: list[ParsedHoldingsFile] = []
    cash_balances: list[ParsedCashBalance] = []
    transactions: list[ParsedTransaction] = []

    pos_map = positions_by_account or {}
    led_map = ledgers_by_account or {}
    txn_map = transactions_by_account or {}

    for acct in accounts:
        raw_accno = acct.get("accno") or acct.get("account_number")
        raw_accid = acct.get("accid")
        if raw_accno is None:
            continue
        account_number = str(raw_accno).strip()
        lookup_keys = [account_number]
        if raw_accid is not None:
            lookup_keys.append(str(raw_accid).strip())

        pos_rows = next((pos_map[k] for k in lookup_keys if k in pos_map), None)
        if pos_rows is not None:
            holdings_files.append(
                _extract_holdings_for_account(
                    account_number=account_number,
                    as_of=as_of,
                    raw_positions=pos_rows,
                )
            )
        led_data = next((led_map[k] for k in lookup_keys if k in led_map), None)
        if led_data is not None:
            cash_balances.extend(
                _extract_cash_for_account(
                    account_number=account_number,
                    as_of=as_of,
                    raw_ledgers=led_data,
                )
            )
        txn_rows = next((txn_map[k] for k in lookup_keys if k in txn_map), None)
        if txn_rows is not None:
            transactions.extend(
                _extract_transactions_for_account(
                    account_number=account_number,
                    raw_transactions=txn_rows,
                )
            )

    return NordnetBundle(
        schema=NORDNET_BUNDLE_SCHEMA,
        exported_at=exported_at or datetime.now(tz=UTC),
        as_of=as_of,
        transactions=tuple(transactions),
        holdings=tuple(holdings_files),
        cash_balances=tuple(cash_balances),
    )


def render_browser_export_snippet(*, from_date: date | None = None) -> str:
    """Return a read-only DevTools console script for ``https://www.nordnet.dk``.

    The user logs into Nordnet via MitID, opens DevTools Console on
    ``https://www.nordnet.dk``, and pastes this snippet. It calls only
    read-only ``GET /api/2/...`` endpoints with the active same-origin
    session, strips PII/credentials in-browser, and downloads a
    ``penge.nordnet-bundle.v1`` JSON file covering all accounts.
    """
    today = date.today()
    start = from_date if from_date is not None else date(today.year, 1, 1)
    cfg_json = json.dumps(
        {"schema": NORDNET_BUNDLE_SCHEMA, "fromDate": start.isoformat()},
        separators=(",", ":"),
    )
    return f"""(async () => {{
  const CFG = {cfg_json};
  const headers = {{ Accept: "application/json", "Accept-Language": "da" }};
  const getJson = async (path) => {{
    const res = await fetch(path, {{ credentials: "same-origin", headers }});
    if (!res.ok) throw new Error(`GET ${{path}} -> HTTP ${{res.status}}`);
    return res.json();
  }};
  const today = new Date();
  const asOf = today.toISOString().slice(0, 10);
  const valOf = (x) => (x && typeof x === "object" && "value" in x ? x.value : x);
  const ccyOf = (x) => (x && typeof x === "object" && x.currency ? String(x.currency) : null);
  const decStr = (x) => {{
    const v = valOf(x);
    return v === null || v === undefined || v === "" ? null : String(v);
  }};
  const toIso = (v) => {{
    if (!v) return null;
    if (typeof v === "number") {{
      const ms = v > 1e11 ? v : v * 1000;
      return new Date(ms).toISOString().slice(0, 10);
    }}
    return String(v).slice(0, 10);
  }};
  const mapKind = (rawType, amt, counter) => {{
    const t = String(rawType || "").trim().toUpperCase();
    const direct = {{
      "KØBT": "buy", BUY: "buy", "SOLGT": "sell", SELL: "sell",
      "UDBYTTE": "dividend", DIVIDEND: "dividend",
      "INDBETALING": "deposit", DEPOSIT: "deposit", WITHDRAWAL: "withdrawal",
      "KREDITRENTE": "cash_interest", "DEPOTRENTE": "cash_interest",
      "OVERBELÅNINGSRENTE": "cash_interest", INTEREST: "cash_interest",
      "AFKASTSKAT ASK": "tax_ask_charge",
      "SKATTEINDBETALING ASK": "tax_ask_payment",
    }};
    if (direct[t]) return direct[t];
    if (t === "INDSÆTTELSE" || t === "HÆVNING") {{
      if (counter) return "internal_transfer";
      return Number(amt) < 0 ? "withdrawal" : "deposit";
    }}
    if (t.endsWith("RENTE")) return "cash_interest";
    return t.toLowerCase();
  }};

  const accounts = await getJson("/api/2/accounts");
  const holdings = [];
  const cashBalances = [];
  const transactions = [];

  for (const acct of accounts || []) {{
    const accid = acct.accid;
    const accno = String(acct.accno || "");
    if (!accid || !accno) continue;

    // 1. Positions (with ISIN)
    const rawPos = await getJson(`/api/2/accounts/${{accid}}/positions`);
    const posList = [];
    for (const p of rawPos || []) {{
      const inst = p.instrument || {{}};
      const name = String(inst.name || p.name || "").trim();
      if (!name) continue;
      posList.push({{
        name,
        currency: String(inst.currency || ccyOf(p.main_market_price) || "DKK").toUpperCase(),
        quantity: decStr(p.qty),
        avg_cost: decStr(p.acq_price),
        last_price: decStr(p.main_market_price || p.morning_price),
        market_value_dkk: decStr(p.market_value_acc || p.market_value),
        isin: inst.isin ? String(inst.isin).trim().toUpperCase() : null,
      }});
    }}
    holdings.push({{ account_number: accno, as_of: asOf, holdings: posList }});

    // 2. Ledgers (explicit per-currency cash balances)
    try {{
      const ledResp = await getJson(`/api/2/accounts/${{accid}}/ledgers`);
      const ledgers = Array.isArray(ledResp?.ledgers) ? ledResp.ledgers : [];
      for (const l of ledgers) {{
        const saldo = decStr(l.account_sum ?? l.own_capital);
        if (saldo === null) continue;
        cashBalances.push({{
          account_number: accno,
          currency: String(l.currency || ccyOf(l.account_sum) || "DKK").toUpperCase(),
          saldo,
          as_of: asOf,
        }});
      }}
    }} catch (_e) {{ /* optional if account exposes no ledgers */ }}

    // 3. Transactions
    try {{
      const qs = `from=${{CFG.fromDate}}&to=${{asOf}}`;
      const rawTxns = await getJson(`/api/2/accounts/${{accid}}/transactions?${{qs}}`);
      const txnArr = Array.isArray(rawTxns) ? rawTxns : (rawTxns?.transactions || []);
      for (const tx of txnArr) {{
        const tid = tx.transaction_id ?? tx.id;
        const amt = decStr(tx.amount);
        if (!tid || amt === null) continue;
        const rawType = String(tx.transaction_type_name || tx.transaction_type || "").trim();
        const text = tx.transaction_text ? String(tx.transaction_text).trim() : null;
        const m = text ? text.match(/\\bInternal\\s+(?:from|to)\\s+(\\d+)\\b/i) : null;
        const counter = m ? m[1] : null;
        const inst = tx.instrument || {{}};
        transactions.push({{
          nordnet_id: String(tid),
          bookkeeping_date: toIso(tx.accounting_date || tx.bookkeeping_date),
          trade_date: toIso(tx.business_date || tx.trade_date),
          value_date: toIso(tx.settlement_date || tx.value_date),
          account_number: accno,
          nordnet_type: rawType,
          canonical_kind: mapKind(rawType, amt, counter),
          instrument_name: inst.name ? String(inst.name).trim() : null,
          isin: inst.isin ? String(inst.isin).trim().toUpperCase() : null,
          quantity: decStr(tx.quantity ?? tx.qty),
          price: decStr(tx.price),
          fees: decStr(tx.total_charges ?? tx.fees),
          amount: amt,
          amount_currency: String(ccyOf(tx.amount) || "DKK").toUpperCase(),
          saldo: decStr(tx.balance ?? tx.saldo),
          fx_rate: decStr(tx.exchange_rate ?? tx.fx_rate),
          text,
          counter_account: counter,
        }});
      }}
    }} catch (_e) {{ /* optional if transaction range unavailable */ }}
  }}

  const bundle = {{
    schema: CFG.schema,
    exported_at: today.toISOString(),
    as_of: asOf,
    transactions,
    holdings,
    cash_balances: cashBalances,
  }};
  const blob = new Blob([JSON.stringify(bundle, null, 2)], {{ type: "application/json" }});
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `nordnet-bundle-${{asOf}}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  console.log("Downloaded", a.download, {{
    accounts: holdings.length,
    transactions: transactions.length,
    cash_balances: cashBalances.length,
  }});
}})();"""
