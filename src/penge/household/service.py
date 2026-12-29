"""Transactional household operations.

Callers own the database transaction and the shared refresh write intent.
Postgres advisory locking serializes the small household correction surface,
including rule learning and absent-row creation; source facts are row-locked.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Mapping
from collections.abc import Set as AbstractSet
from datetime import UTC, datetime
from decimal import Decimal
from functools import cache

from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from penge.household import defaults, transfers
from penge.household import models as m
from penge.household import schemas as s

BANK_PROVIDERS = ("gls", "ebank", "lunar", "wise")
CORRECTIONS_REQUIRED = 2


class HouseholdError(ValueError):
    """Explicit domain error safe for the household correction interface."""

    def __init__(self, message: str, *, status: int = 422) -> None:
        super().__init__(message)
        self.status = status


def lock_household(session: Session) -> None:
    """Serialize correction/rule changes across API and worker processes."""
    if session.get_bind().dialect.name == "postgresql":
        session.execute(select(func.pg_advisory_xact_lock(330)))


def require[Model: m.Base](session: Session, model: type[Model], key: uuid.UUID) -> Model:
    """Read an object; lock only within a household write session."""
    result = session.get(
        model,
        key,
        with_for_update=session.info.get("household_read_only") is not True,
        populate_existing=True,
    )
    if result is None:
        raise HouseholdError(f"{model.__name__} not found", status=404)
    return result


def check_revision(actual: int, expected: int) -> None:
    """Never silently overwrite a concurrent human correction."""
    if actual != expected:
        raise HouseholdError("revision conflict; reload and review the latest state", status=409)


def normalize_label(label: str) -> str:
    """Exact identity key: Unicode case folding and whitespace, not fuzzy matching."""
    return " ".join(label.casefold().split())


def _same_instant(left: datetime, right: datetime) -> bool:
    """Compare UTC instants across databases that return naive timestamps."""
    normalized = tuple(
        value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
        for value in (left, right)
    )
    return normalized[0] == normalized[1]


def processor_only_label(label: str) -> bool:
    """A payment processor's generic banking label is not a merchant identity."""
    return defaults.processor_only_label(label)


def audit(
    session: Session,
    subject_type: str,
    subject_id: uuid.UUID,
    action: str,
    before: dict[str, object] | None,
    after: dict[str, object],
) -> None:
    """Append a minimal snapshot inside the same transaction as the correction."""
    session.add(
        m.Audit(
            subject_type=subject_type,
            subject_id=subject_id,
            action=action,
            before=before,
            after=after,
            actor="household",
        )
    )


def save_category(
    session: Session, body: s.CategoryWrite, key: uuid.UUID | None = None
) -> m.Category:
    """Create or revise a stable category; kind is immutable after creation."""
    lock_household(session)
    category = require(session, m.Category, key) if key else None
    check_revision(category.revision if category else 0, body.expected_revision)
    before = s.CategoryOut.model_validate(category).model_dump(mode="json") if category else None
    if category and category.kind != body.kind:
        raise HouseholdError("category kind is immutable; create a new category")
    if not body.name.strip():
        raise HouseholdError("category name cannot be blank")
    parent_id = body.parent_id
    seen = {key} if key else set()
    while parent_id:
        if parent_id in seen:
            raise HouseholdError("category cycle")
        seen.add(parent_id)
        parent = require(session, m.Category, parent_id)
        if parent.kind != body.kind:
            raise HouseholdError("parent category must have the same financial type")
        parent_id = parent.parent_id
    if category is None:
        category = m.Category(id=uuid.uuid4(), revision=0)
        session.add(category)
    category.name = body.name.strip()
    category.kind = body.kind
    category.parent_id = body.parent_id
    category.sort_order = body.sort_order
    category.archived = body.archived
    category.revision += 1
    session.flush()
    audit(
        session,
        "category",
        category.id,
        "save",
        before,
        s.CategoryOut.model_validate(category).model_dump(mode="json"),
    )
    return category


def save_merchant(
    session: Session, body: s.MerchantWrite, key: uuid.UUID | None = None
) -> m.Merchant:
    """Local decisions never inherit public-reference category hints."""
    lock_household(session)
    merchant = require(session, m.Merchant, key) if key else None
    check_revision(merchant.revision if merchant else 0, body.expected_revision)
    before = s.MerchantOut.model_validate(merchant).model_dump(mode="json") if merchant else None
    if not body.name.strip():
        raise HouseholdError("merchant name cannot be blank")
    if merchant is None:
        merchant = m.Merchant(id=uuid.uuid4(), revision=0, rule_version=0)
        session.add(merchant)
    for field, value in body.model_dump(exclude={"expected_revision"}).items():
        setattr(merchant, field, value)
    merchant.name = body.name.strip()
    merchant.revision += 1
    session.flush()
    audit(
        session,
        "merchant",
        merchant.id,
        "save",
        before,
        s.MerchantOut.model_validate(merchant).model_dump(mode="json"),
    )
    if merchant.rule_version and (
        not merchant.confirmed or merchant.archived or merchant.identity_kind != "stable"
    ):
        disable_rule(session, merchant.id, "merchant identity is no longer confirmed and stable")
    return merchant


def save_alias(session: Session, body: s.AliasWrite, key: uuid.UUID | None = None) -> m.Alias:
    """Explicit provider-scoped identity confirmation/correction."""
    lock_household(session)
    require(session, m.Merchant, body.merchant_id)
    alias = require(session, m.Alias, key) if key else None
    check_revision(alias.revision if alias else 0, body.expected_revision)
    before = s.AliasOut.model_validate(alias).model_dump(mode="json") if alias else None
    normalized = normalize_label(body.label)
    if not normalized or not body.provider.strip():
        raise HouseholdError("alias label and provider cannot be blank")
    if body.confirmed and processor_only_label(body.label):
        raise HouseholdError("processor-only PayPal label cannot confirm a merchant identity")
    duplicate = session.scalar(
        select(m.Alias).where(m.Alias.provider == body.provider, m.Alias.normalized == normalized)
    )
    if duplicate and (alias is None or duplicate.id != alias.id):
        raise HouseholdError("provider alias already exists; correct it by revision", status=409)
    old_merchant = alias.merchant_id if alias else None
    if alias is None:
        alias = m.Alias(id=uuid.uuid4(), revision=0)
        session.add(alias)
    alias.merchant_id = body.merchant_id
    alias.provider = body.provider
    alias.normalized = normalized
    alias.confirmed = body.confirmed
    alias.revision += 1
    session.flush()
    audit(
        session,
        "alias",
        alias.id,
        "save",
        before,
        s.AliasOut.model_validate(alias).model_dump(mode="json"),
    )
    if (
        old_merchant
        and old_merchant != alias.merchant_id
        and require(session, m.Merchant, old_merchant).rule_version
    ):
        disable_rule(session, old_merchant, "alias identity corrected; review previous assignments")
    return alias


def source(session: Session, key: uuid.UUID) -> tuple[m.SourceTransaction, m.Account]:
    """Authoritative source amount/currency/date, never a PayPal gross substitution."""
    transaction = require(session, m.SourceTransaction, key)
    return transaction, require(session, m.Account, transaction.account_id)


def classification_out(session: Session, record: m.Classification) -> s.ClassificationOut:
    """Explain the effective correction and any resync/enrichment drift."""
    splits = session.scalars(
        select(m.Allocation)
        .where(m.Allocation.transaction_id == record.transaction_id)
        .order_by(m.Allocation.category_id)
    ).all()
    links = session.scalars(
        select(m.Link)
        .where(m.Link.transaction_id == record.transaction_id)
        .order_by(m.Link.related_transaction_id, m.Link.kind)
    ).all()
    details = session.scalars(
        select(m.DetailLink)
        .where(m.DetailLink.transaction_id == record.transaction_id)
        .order_by(m.DetailLink.detail_id)
    ).all()
    transaction, account = source(session, record.transaction_id)
    stale = any(
        require(session, m.PaymentDetail, link.detail_id).revision != link.detail_revision
        for link in details
    )
    source_changed = (
        record.source_amount != transaction.amount
        or record.source_currency != account.currency
        or record.source_ts != transaction.ts
        or record.source_counterparty != transaction.counterparty
        or record.source_kind != transaction.kind
    )
    return s.ClassificationOut(
        **{
            field: getattr(record, field)
            for field in s.ClassificationOut.model_fields
            if field
            not in {
                "allocations",
                "links",
                "detail_links",
                "source_changed",
                "detail_changed",
                "review_state",
            }
        },
        allocations=[s.Split.model_validate(row) for row in splits],
        links=[
            s.ReconciliationLink.model_validate(
                {
                    "related_transaction_id": row.related_transaction_id,
                    "kind": row.kind,
                }
            )
            for row in links
        ],
        detail_links=[s.PaymentDetailLink.model_validate(row) for row in details],
        review_state="needs_review" if source_changed or stale else record.review_state,
        source_changed=source_changed,
        detail_changed=stale,
    )


def validate_splits(
    session: Session,
    transaction: m.SourceTransaction,
    account: m.Account,
    body: s.ClassificationWrite,
    old: s.ClassificationOut | None,
) -> None:
    """Conserve exact signed source cents and validate financial category types."""
    if account.provider not in BANK_PROVIDERS:
        raise HouseholdError("household classifications currently require a bank movement")
    if account.currency not in ("EUR", "DKK"):
        raise HouseholdError("unsupported source currency precision; review required")
    money = [split.amount for split in body.allocations]
    ids = [split.category_id for split in body.allocations]
    if len(ids) != len(set(ids)):
        raise HouseholdError("duplicate split category")
    economic = body.treatment in ("expense", "income", "refund")
    if economic:
        validate_economic_splits(session, transaction, body, old)
    elif money:
        raise HouseholdError("transfer/excluded/unclassified treatments cannot have allocations")
    if body.identity_confirmed and body.merchant_id is None:
        raise HouseholdError("identity confirmation requires a merchant")
    if body.merchant_id:
        merchant = require(session, m.Merchant, body.merchant_id)
        if merchant.archived:
            raise HouseholdError("archived merchant cannot receive a new confirmation")


def validate_economic_splits(
    session: Session,
    transaction: m.SourceTransaction,
    body: s.ClassificationWrite,
    old: s.ClassificationOut | None,
) -> None:
    """Validate conservation, source precision/sign and retained category lifecycle."""
    money = [split.amount for split in body.allocations]
    if not money or sum(money, Decimal(0)) != transaction.amount:
        raise HouseholdError("splits must exactly conserve the signed source amount")
    if transaction.amount == 0:
        raise HouseholdError("zero movement cannot be income or spending")
    for amount in [transaction.amount, *money]:
        if amount != amount.quantize(Decimal("0.01")):
            raise HouseholdError("EUR/DKK allocations must use exact source cents")
        if amount == 0 or (amount > 0) != (transaction.amount > 0):
            raise HouseholdError("split sign must match the source movement")
    if (body.treatment == "expense") != (transaction.amount < 0):
        raise HouseholdError("expense must be debit; income/refund must be credit")
    for split in body.allocations:
        category = require(session, m.Category, split.category_id)
        kind = "income" if body.treatment == "income" else "expense"
        if category.kind != kind:
            raise HouseholdError("allocation category has the wrong financial type")
        retained = old and any(x.category_id == category.id for x in old.allocations)
        if category.archived and not retained:
            raise HouseholdError("archived category cannot receive a new assignment")


def validate_links(
    session: Session,
    transaction: m.SourceTransaction,
    account: m.Account,
    body: s.ClassificationWrite,
) -> None:
    """References are explicit; ambiguous matching never creates another expense."""
    keys = [(link.related_transaction_id, link.kind) for link in body.links]
    if len(keys) != len(set(keys)):
        raise HouseholdError("duplicate reconciliation reference")
    for link in body.links:
        if link.related_transaction_id == transaction.id:
            raise HouseholdError("transaction cannot reference itself")
        other, other_account = source(session, link.related_transaction_id)
        if link.kind == "transfer":
            if body.treatment != "transfer" or other_account.id == account.id:
                raise HouseholdError("transfer must link distinct own accounts")
            if (other.amount > 0) == (transaction.amount > 0):
                raise HouseholdError("transfer legs must have opposite signs")
        elif body.treatment != "refund" or other.amount >= 0:
            raise HouseholdError("refund must reference an original debit")
    validate_detail_links(session, transaction, body)


def validate_detail_links(
    session: Session,
    transaction: m.SourceTransaction,
    body: s.ClassificationWrite,
) -> None:
    """Preserve original gross currencies while reconciling signed bank allocations."""
    detail_ids = [link.detail_id for link in body.detail_links]
    if len(detail_ids) != len(set(detail_ids)):
        raise HouseholdError("duplicate payment detail")
    if body.detail_links:
        if sum((x.bank_amount for x in body.detail_links), Decimal(0)) != transaction.amount:
            raise HouseholdError("detail allocations must exactly conserve the signed bank amount")
        for link in body.detail_links:
            detail = require(session, m.PaymentDetail, link.detail_id)
            check_revision(detail.revision, link.detail_revision)
            if detail.event_kind == "funding":
                raise HouseholdError("wallet funding is not purchase/refund enrichment")
            if link.bank_amount != link.bank_amount.quantize(Decimal("0.01")):
                raise HouseholdError("detail allocation must use exact bank currency cents")
            if link.bank_amount == 0 or (link.bank_amount > 0) != (transaction.amount > 0):
                raise HouseholdError("detail allocation sign must match the bank movement")


def _learning_scopes(
    provider: str, counterparty: str | None, old: s.ClassificationOut | None
) -> set[tuple[str, str]]:
    labels = {normalize_label(counterparty or "")}
    if old and old.provenance == "manual":
        labels.add(normalize_label(old.source_counterparty or ""))
    return {(provider, label) for label in labels if label and not processor_only_label(label)}


def reconcile_default_transfers(
    session: Session,
    reference: Callable[[], defaults.ReferenceIndex],
    *,
    transfer_matches: Mapping[uuid.UUID, transfers.TransferMatch] | None = None,
    exclude_ids: AbstractSet[uuid.UUID] = frozenset(),
) -> int:
    """Re-evaluate bank movements whose ``transfer_pair`` default state drifted.

    Handles pairs newly formed, pairs invalidated by manual/rule edits or link
    changes, and previously paired components that became unbalanced.
    """
    resolved = (
        transfer_matches
        if transfer_matches is not None
        else transfers.detect_own_account_transfers(session)
    )
    existing_default_transfers = set(
        session.scalars(
            select(m.Classification.transaction_id).where(
                m.Classification.provenance == "default",
                m.Classification.default_source == "transfer_pair",
            )
        )
    )
    existing_links: dict[uuid.UUID, list[uuid.UUID]] = {}
    if existing_default_transfers:
        for tx_id, related_id in session.execute(
            select(m.Link.transaction_id, m.Link.related_transaction_id).where(
                m.Link.transaction_id.in_(existing_default_transfers),
                m.Link.kind == "transfer",
            )
        ):
            existing_links.setdefault(tx_id, []).append(related_id)

    affected: set[uuid.UUID] = set()
    for tx_id in existing_default_transfers:
        match = resolved.get(tx_id)
        if match is None or existing_links.get(tx_id) != [match.related_transaction_id]:
            affected.add(tx_id)
    for tx_id, match in resolved.items():
        if tx_id not in existing_default_transfers or existing_links.get(tx_id) != [
            match.related_transaction_id
        ]:
            affected.add(tx_id)

    writes = 0
    for tx_id in sorted(affected - set(exclude_ids), key=str):
        writes += apply_cascade(
            session,
            tx_id,
            movement_rule(session, tx_id),
            reference,
            transfer_matches=resolved,
            reconcile_transfer_partners=False,
        )
    return writes


def _transfer_graph_may_have_changed(
    old: s.ClassificationOut | None, body: s.ClassificationWrite
) -> bool:
    if old is None or old.provenance == "default":
        return True
    if old.treatment != body.treatment:
        return True
    return [(x.related_transaction_id, x.kind) for x in old.links] != [
        (x.related_transaction_id, x.kind) for x in body.links
    ]


def save_classification(
    session: Session,
    key: uuid.UUID,
    body: s.ClassificationWrite,
    *,
    rule: m.Rule | None = None,
    default_source: s.DefaultSource | None = None,
    replacing_rule_id: uuid.UUID | None = None,
    action: str = "save",
    pending_learning: set[tuple[str, str]] | None = None,
    reconcile_transfer_partners: bool = True,
) -> m.Classification:
    """Atomic correction/allocation/link/audit/learning operation.

    Automatic writes (rule or default) never replace a manual decision, and a
    default never replaces a rule decision. Only manual saves feed learning.
    """
    if rule is not None and default_source is not None:
        raise HouseholdError("a classification cannot be both rule and default")
    lock_household(session)
    transaction, account = source(session, key)
    record = session.get(m.Classification, key, with_for_update=True)
    check_revision(record.revision if record else 0, body.expected_revision)
    old = classification_out(session, record) if record else None
    automatic = rule is not None or default_source is not None
    if automatic and record and record.provenance == "manual":
        raise HouseholdError("manual override is protected", status=409)
    if (
        default_source
        and record
        and record.provenance == "rule"
        and (replacing_rule_id is None or record.rule_id != replacing_rule_id)
    ):
        raise HouseholdError("rule decision is protected from defaults", status=409)
    validate_splits(session, transaction, account, body, old)
    validate_links(session, transaction, account, body)
    if record is None:
        # A cleared automatic assignment has no live row, but stale clients retain its revision.
        last_cleared_revision = session.scalar(
            select(func.max(m.Audit.before["revision"].as_integer())).where(
                m.Audit.subject_id == key,
                m.Audit.subject_type == "classification",
                m.Audit.action.in_(("default_clear", "rule_clear")),
            )
        )
        record = m.Classification(transaction_id=key, revision=last_cleared_revision or 0)
        session.add(record)
    record.treatment = body.treatment
    record.review_state = "unclassified" if body.treatment == "unclassified" else "classified"
    record.merchant_id = body.merchant_id
    record.identity_confirmed = body.identity_confirmed
    record.provenance = "rule" if rule else "default" if default_source else "manual"
    record.default_source = default_source
    record.rule_id = rule.id if rule else None
    record.revision += 1
    record.source_amount = transaction.amount
    record.source_currency = account.currency
    record.source_ts = transaction.ts
    record.source_counterparty = transaction.counterparty
    record.source_kind = transaction.kind
    record.explanation = body.explanation
    session.flush()
    for model in (m.Allocation, m.Link, m.DetailLink):
        session.execute(delete(model).where(model.transaction_id == key))
    session.add_all(
        [
            m.Allocation(transaction_id=key, category_id=x.category_id, amount=x.amount)
            for x in body.allocations
        ]
    )
    session.add_all(
        [
            m.Link(transaction_id=key, related_transaction_id=x.related_transaction_id, kind=x.kind)
            for x in body.links
        ]
    )
    session.add_all([m.DetailLink(transaction_id=key, **x.model_dump()) for x in body.detail_links])
    session.flush()
    after = classification_out(session, record).model_dump(mode="json")
    audit(
        session, "classification", key, action, old.model_dump(mode="json") if old else None, after
    )
    session.flush()
    if not automatic:
        scopes = _learning_scopes(account.provider, transaction.counterparty, old)
        if pending_learning is None:
            for provider, label in sorted(scopes):
                learn(session, provider, label)
        else:
            pending_learning.update(scopes)
    if (
        reconcile_transfer_partners
        and default_source is None
        and _transfer_graph_may_have_changed(old, body)
    ):
        reconcile_default_transfers(
            session,
            lambda: defaults.load_reference_index(session),
            exclude_ids={key},
        )
    return record


def save_corrections(session: Session, corrections: list[s.TransactionCorrection]) -> int:
    """Check and save all selected manual revisions before reclassifying history."""
    if len({item.transaction_id for item in corrections}) != len(corrections):
        raise HouseholdError("duplicate transaction in bulk correction")
    pending: set[tuple[str, str]] = set()
    for item in corrections:
        save_classification(
            session,
            item.transaction_id,
            item.classification,
            pending_learning=pending,
            reconcile_transfer_partners=False,
        )
    for provider, label in sorted(pending):
        learn(session, provider, label)
    reconcile_default_transfers(
        session,
        lambda: defaults.load_reference_index(session),
        exclude_ids={item.transaction_id for item in corrections},
    )
    return len(corrections)


def latest_rule(session: Session, merchant: m.Merchant) -> m.Rule | None:
    """Return the current version, never an older still-active version."""
    return session.scalar(
        select(m.Rule).where(
            m.Rule.merchant_id == merchant.id, m.Rule.version == merchant.rule_version
        )
    )


def new_rule(
    session: Session,
    previous: m.Rule | None,
    *,
    provider: str | None,
    normalized: str | None,
    state: str,
    category_id: uuid.UUID | None,
    treatment: str | None,
    explanation: str,
    evidence: list[dict[str, object]],
) -> m.Rule:
    """Append a rule version; earlier explanations remain reproducible."""
    result = m.Rule(
        merchant_id=previous.merchant_id if previous else None,
        provider=provider,
        normalized=normalized,
        version=previous.version + 1 if previous else 1,
        state=state,
        category_id=category_id,
        treatment=treatment,
        explanation=explanation,
        evidence=evidence,
    )
    session.add(result)
    session.flush()
    audit(
        session,
        "rule",
        result.id,
        "version",
        None,
        s.RuleOut.model_validate(result).model_dump(mode="json"),
    )
    if result.merchant_id is not None:
        merchant = require(session, m.Merchant, result.merchant_id)
        merchant.rule_version = result.version
        records = session.scalars(
            select(m.Classification)
            .join(m.Rule, m.Rule.id == m.Classification.rule_id)
            .where(
                m.Rule.merchant_id == merchant.id,
                m.Classification.provenance == "rule",
                m.Classification.review_state != "needs_review",
            )
            .execution_options(yield_per=100)
        )
        for record in records:
            before = classification_out(session, record).model_dump(mode="json")
            record.review_state = "needs_review"
            record.revision += 1
            session.flush()
            audit(
                session,
                "classification",
                record.transaction_id,
                "rule_review",
                before,
                classification_out(session, record).model_dump(mode="json"),
            )
    elif (
        provider is not None
        and normalized is not None
        and (state == "active" or (previous and previous.state == "active"))
    ):
        reapply_counterparty(session, result, provider, normalized)
    return result


def _classification_snapshot(snapshot: dict[str, object]) -> s.ClassificationOut:
    if "default_source" not in snapshot and snapshot.get("provenance") in ("manual", "rule"):
        # Snapshots from before ADR-0060 are immutable; adapt only on read.
        snapshot = {**snapshot, "default_source": None}
    return s.ClassificationOut.model_validate(snapshot)


def counterparty_rule(session: Session, provider: str, normalized: str) -> m.Rule | None:
    """Look up only the newest version for this exact provider and label."""
    return session.scalar(
        select(m.Rule)
        .where(m.Rule.provider == provider, m.Rule.normalized == normalized)
        .order_by(m.Rule.version.desc())
        .limit(1)
    )


def current_rule(session: Session, rule: m.Rule) -> m.Rule | None:
    if rule.provider is not None and rule.normalized is not None:
        return counterparty_rule(session, rule.provider, rule.normalized)
    if rule.merchant_id is not None:
        return latest_rule(session, require(session, m.Merchant, rule.merchant_id))
    raise HouseholdError("rule has no scope")


def matching_labels(session: Session, provider: str, normalized: str) -> list[str]:
    """Resolve raw spellings once; SQL lower() is not Unicode case folding."""
    labels = session.scalars(
        select(m.SourceTransaction.counterparty)
        .join(m.Account, m.Account.id == m.SourceTransaction.account_id)
        .where(m.Account.provider == provider, m.SourceTransaction.counterparty.is_not(None))
        .distinct()
        .execution_options(yield_per=100)
    )
    return [label for label in labels if label and normalize_label(label) == normalized]


def manual_choice(snapshot: dict[str, object] | None) -> tuple[uuid.UUID, str] | None:
    if not snapshot or snapshot.get("provenance") != "manual":
        return None
    out = _classification_snapshot(snapshot)
    if (
        out.review_state != "classified"
        or out.treatment not in ("expense", "income")
        or len(out.allocations) != 1
    ):
        return None
    return out.allocations[0].category_id, out.treatment


def correction_evidence(
    session: Session, provider: str, normalized: str
) -> tuple[list[dict[str, object]], set[tuple[uuid.UUID, str]]]:
    """Read material human corrections in audit order, not source booking order."""
    events = session.scalars(
        select(m.Audit)
        .select_from(m.Classification)
        .join(m.SourceTransaction, m.SourceTransaction.id == m.Classification.transaction_id)
        .join(m.Account, m.Account.id == m.SourceTransaction.account_id)
        .join(m.Audit, m.Audit.subject_id == m.SourceTransaction.id)
        .where(
            m.Account.provider == provider,
            m.SourceTransaction.counterparty.in_(matching_labels(session, provider, normalized)),
            m.Classification.provenance == "manual",
            m.Classification.review_state == "classified",
            m.Classification.treatment.in_(("expense", "income")),
            m.Audit.subject_type == "classification",
            m.Audit.action.in_(("save", "undo", "source_changed")),
        )
        .order_by(m.Audit.created_at.desc(), m.Audit.id.desc())
        .execution_options(yield_per=100)
    )
    evidence: list[dict[str, object]] = []
    choices: set[tuple[uuid.UUID, str]] = set()
    withdrawn: set[uuid.UUID] = set()
    for event in events:
        if event.subject_id in withdrawn:
            continue
        choice = manual_choice(event.after)
        if event.action != "save" or choice is None:
            withdrawn.add(event.subject_id)
            continue
        label = event.after.get("source_counterparty")
        if not isinstance(label, str) or normalize_label(label) != normalized:
            continue
        if choice == manual_choice(event.before):
            continue  # Editing a note or enrichment is not another category correction.
        if (
            evidence
            and evidence[0]["transaction_id"] == str(event.subject_id)
            and choice in choices
        ):
            continue
        choices.add(choice)
        evidence.append(
            {
                "audit_id": str(event.id),
                "transaction_id": str(event.subject_id),
                "revision": event.after["revision"],
            }
        )
        if len(evidence) == CORRECTIONS_REQUIRED:
            break
    events.close()
    return evidence, choices


def learn(
    session: Session, provider: str, normalized: str, *, enable: bool = False
) -> m.Rule | None:
    previous = counterparty_rule(session, provider, normalized)
    if previous and previous.state == "disabled" and not enable:
        return previous
    evidence, choices = correction_evidence(session, provider, normalized)
    if not evidence and not previous:
        return None
    category_id, treatment = None, None
    if len(choices) > 1:
        state, explanation = "conflict", "latest two counterparty corrections disagree"
    elif len(evidence) == CORRECTIONS_REQUIRED:
        category_id, treatment = next(iter(choices))
        state, explanation = "active", "latest two counterparty corrections agree"
    else:
        state, explanation = "insufficient", "two single-category counterparty corrections required"
    if (
        previous
        and previous.state == state
        and previous.category_id == category_id
        and (state == "active" or previous.evidence == evidence)
    ):
        return previous
    return new_rule(
        session,
        previous,
        provider=provider,
        normalized=normalized,
        state=state,
        category_id=category_id,
        treatment=treatment,
        explanation=explanation,
        evidence=evidence,
    )


def disable_rule(session: Session, merchant_id: uuid.UUID, explanation: str) -> m.Rule:
    """Disable without deleting history or silently reverting classified rows."""
    merchant = require(session, m.Merchant, merchant_id)
    previous = latest_rule(session, merchant)
    if previous is None:
        raise HouseholdError("no merchant rule to disable")
    return new_rule(
        session,
        previous,
        provider=None,
        normalized=None,
        state="disabled",
        category_id=None,
        treatment=None,
        explanation=explanation,
        evidence=previous.evidence,
    )


def control_rule(session: Session, key: uuid.UUID, body: s.RuleControl) -> m.Rule:
    """Disable or explicitly re-evaluate the latest rule; conflicts cannot be forced active."""
    lock_household(session)
    rule = require(session, m.Rule, key)
    current = current_rule(session, rule)
    if current is None or current.id != key:
        raise HouseholdError("only the current rule version can be controlled", status=409)
    check_revision(rule.version, body.expected_version)
    if body.disabled:
        return new_rule(
            session,
            rule,
            provider=rule.provider,
            normalized=rule.normalized,
            state="disabled",
            category_id=None,
            treatment=None,
            explanation="explicitly disabled by household",
            evidence=rule.evidence,
        )
    if rule.provider is None or rule.normalized is None:
        raise HouseholdError("legacy merchant rules cannot be reactivated; correct two movements")
    updated = learn(session, rule.provider, rule.normalized, enable=True)
    if updated is None:
        raise HouseholdError("current counterparty rule not found", status=409)
    return updated


def suggest(session: Session, key: uuid.UUID) -> s.Suggestion:
    """Exact local alias/rule match; source kind is an explanation hint only."""
    transaction, account = source(session, key)
    alias = session.scalar(
        select(m.Alias).where(
            m.Alias.provider == account.provider,
            m.Alias.normalized == normalize_label(transaction.counterparty or ""),
        )
    )
    merchant = require(session, m.Merchant, alias.merchant_id) if alias else None
    rule = counterparty_rule(
        session, account.provider, normalize_label(transaction.counterparty or "")
    )
    if not rule and alias and alias.confirmed and merchant:
        rule = latest_rule(session, merchant)
    return s.Suggestion(
        transaction_id=key,
        merchant_id=merchant.id if merchant else None,
        rule=s.RuleOut.model_validate(rule) if rule else None,
        explanation=rule.explanation if rule else "no learned counterparty rule",
        source_hint=transaction.kind,
    )


def rule_matches(
    session: Session, rule: m.Rule, provider: str, normalized: str, alias: m.Alias | None
) -> bool:
    if rule.merchant_id is None:
        return (rule.provider, rule.normalized) == (provider, normalized)
    if not alias or not alias.confirmed or alias.merchant_id != rule.merchant_id:
        return False
    scoped = counterparty_rule(session, provider, normalized)
    return scoped is None or scoped.state == "insufficient"


def has_reconciliation(session: Session, key: uuid.UUID) -> bool:
    """Return whether a movement carries manual reconciliation or payment-detail links.

    Automatic ``transfer_pair`` defaults store a recomputable transfer link and
    must not block rule overrides or default recomputation.
    """
    if session.scalar(
        select(
            select(m.DetailLink.transaction_id).where(m.DetailLink.transaction_id == key).exists()
        )
    ):
        return True
    record = session.get(m.Classification, key)
    if (
        record is not None
        and record.provenance == "default"
        and record.default_source == "transfer_pair"
    ):
        return False
    return bool(
        session.scalar(
            select(select(m.Link.transaction_id).where(m.Link.transaction_id == key).exists())
        )
    )


def eligible_candidate(session: Session, rule: m.Rule, key: uuid.UUID) -> s.Candidate | None:
    """One safe candidate; manual decisions and reconciliation are never overwritten."""
    transaction, account = source(session, key)
    record = session.get(m.Classification, key)
    if account.provider not in BANK_PROVIDERS or account.currency not in ("EUR", "DKK"):
        return None
    if record and (
        record.provenance == "manual"
        or (record.rule_id == rule.id and not classification_out(session, record).source_changed)
    ):
        return None
    if record and has_reconciliation(session, key):
        return None
    if (
        transaction.amount == 0
        or (rule.treatment == "expense") != (transaction.amount < 0)
        or transaction.amount != transaction.amount.quantize(Decimal("0.01"))
    ):
        return None
    normalized = normalize_label(transaction.counterparty or "")
    alias = session.scalar(
        select(m.Alias).where(
            m.Alias.provider == account.provider,
            m.Alias.normalized == normalized,
        )
    )
    if not rule_matches(session, rule, account.provider, normalized, alias):
        return None
    return s.Candidate(
        transaction_id=key,
        expected_revision=record.revision if record else 0,
        source_amount=transaction.amount,
        source_currency=account.currency,
        source_ts=transaction.ts,
        source_kind=transaction.kind,
        source_counterparty=transaction.counterparty,
        provider=account.provider,
        normalized_counterparty=normalized,
        alias_id=alias.id if alias else None,
        alias_revision=alias.revision if alias else None,
    )


def preview_rule(session: Session, key: uuid.UUID, limit: int, offset: int) -> m.Preview:
    """Persist a bounded preview; creation makes no transaction assignments."""
    lock_household(session)
    rule = require(session, m.Rule, key)
    category = require(session, m.Category, rule.category_id) if rule.category_id else None
    if (
        rule.state != "active"
        or rule != current_rule(session, rule)
        or not category
        or category.archived
    ):
        raise HouseholdError("preview requires a current active rule and non-archived category")
    ids = session.scalars(
        select(m.SourceTransaction.id)
        .order_by(m.SourceTransaction.ts, m.SourceTransaction.id)
        .limit(limit)
        .offset(offset)
    ).all()
    candidates = [
        candidate.model_dump(mode="json")
        for key in ids
        if (candidate := eligible_candidate(session, rule, key)) is not None
    ]
    preview = m.Preview(rule_id=rule.id, candidates=candidates)
    session.add(preview)
    session.flush()
    audit(
        session,
        "preview",
        preview.id,
        "preview",
        None,
        s.PreviewOut.model_validate(preview).model_dump(mode="json"),
    )
    return preview


def apply_preview(session: Session, key: uuid.UUID) -> m.Preview:
    """All-or-nothing approval with source, alias, rule and edit revision checks."""
    lock_household(session)
    preview = require(session, m.Preview, key)
    if preview.applied:
        raise HouseholdError("preview already applied", status=409)
    rule = require(session, m.Rule, preview.rule_id)
    if current_rule(session, rule) != rule or rule.state != "active" or rule.category_id is None:
        raise HouseholdError("rule is no longer active", status=409)
    for raw in preview.candidates:
        candidate = s.Candidate.model_validate(raw)
        current = eligible_candidate(session, rule, candidate.transaction_id)
        if current is None or current != candidate:
            raise HouseholdError("preview is stale; create and approve a new preview", status=409)
    for raw in preview.candidates:
        candidate = s.Candidate.model_validate(raw)
        assign_rule(session, rule, candidate, reconcile_transfer_partners=False)
    reconcile_default_transfers(
        session,
        lambda: defaults.load_reference_index(session),
    )
    before = s.PreviewOut.model_validate(preview).model_dump(mode="json")
    preview.applied = True
    session.flush()
    audit(
        session,
        "preview",
        preview.id,
        "apply",
        before,
        s.PreviewOut.model_validate(preview).model_dump(mode="json"),
    )
    return preview


def undo_classification(session: Session, key: uuid.UUID, body: s.Undo) -> m.Classification:
    """Restore an audited prior state as a new protected manual revision."""
    lock_household(session)
    event = require(session, m.Audit, body.audit_id)
    if event.subject_type != "classification" or event.subject_id != key:
        raise HouseholdError("audit event does not belong to this classification")
    current = require(session, m.Classification, key)
    check_revision(current.revision, body.expected_revision)
    if event.before:
        old = _classification_snapshot(event.before)
        write = s.ClassificationWrite(
            expected_revision=current.revision,
            treatment=old.treatment,
            merchant_id=old.merchant_id,
            identity_confirmed=old.identity_confirmed,
            allocations=old.allocations,
            links=old.links,
            detail_links=old.detail_links,
            explanation=f"undo audit {event.id}",
        )
    else:
        write = s.ClassificationWrite(
            expected_revision=current.revision,
            treatment="unclassified",
            explanation=f"undo audit {event.id}",
        )
    return save_classification(session, key, write, action="undo")


def upsert_payment_detail(session: Session, body: s.PaymentDetailWrite) -> m.PaymentDetail:
    """Idempotent detail-only provider store; caller owns transaction/write intent."""
    lock_household(session)
    detail = session.scalar(
        select(m.PaymentDetail)
        .where(
            m.PaymentDetail.provider == body.provider,
            m.PaymentDetail.source_account_id == body.source_account_id,
            m.PaymentDetail.external_id == body.external_id,
        )
        .with_for_update()
    )
    values = body.model_dump()
    values["source_fields"] = body.source_fields.model_dump(mode="json")
    if detail is None:
        detail = m.PaymentDetail(**values)
        session.add(detail)
    elif any(
        (
            not _same_instant(detail.ts, value)
            if field == "ts" and isinstance(value, datetime)
            else getattr(detail, field) != value
        )
        for field, value in values.items()
        if field != "connection_id"
    ):
        detail.revision += 1
        for field, value in values.items():
            setattr(detail, field, value)
    detail.connection_id = body.connection_id
    detail.last_seen_at = m.now()
    session.flush()
    return detail


_PAYPAL_SETTLEMENT_LAG_MIN_DAYS = -1
_PAYPAL_SETTLEMENT_LAG_MAX_DAYS = 5


def _exact_cents(amount: Decimal) -> Decimal | None:
    quantized = amount.quantize(Decimal("0.01"))
    return quantized if amount == quantized else None


def _detail_has_label(detail: m.PaymentDetail) -> bool:
    return bool((detail.merchant_name or "").strip() or (detail.reference or "").strip())


def unique_paypal_suggestions(session: Session) -> dict[uuid.UUID, m.PaymentDetail]:
    """Return bidirectionally unique 1:1 PayPal suggestions across all eligible bank movements.

    A suggestion is emitted only when:
    - the bank movement is an unlinked bank transaction mentioning PayPal in its counterparty
      or description;
    - the PayPal detail is unmatched, non-funding, carries a non-empty merchant or reference,
      and matches exact currency, exact cents, and settlement lag in ``[-1, +5]`` days;
    - the bank movement matches exactly one such PayPal detail AND that PayPal detail matches
      exactly one eligible bank movement across the entire table.
    """
    unmatched = list(
        session.scalars(
            select(m.PaymentDetail).where(
                m.PaymentDetail.provider == "paypal",
                m.PaymentDetail.event_kind != "funding",
                ~m.PaymentDetail.id.in_(select(m.DetailLink.detail_id)),
            )
        )
    )
    details_by_key: dict[tuple[str, Decimal], list[m.PaymentDetail]] = {}
    currencies: set[str] = set()
    for detail in unmatched:
        if not _detail_has_label(detail):
            continue
        cents = _exact_cents(detail.amount)
        if cents is None:
            continue
        currency = detail.currency.upper()
        currencies.add(currency)
        details_by_key.setdefault((currency, cents), []).append(detail)
    if not details_by_key:
        return {}

    bank_rows = session.execute(
        select(
            m.SourceTransaction.id,
            m.SourceTransaction.ts,
            m.SourceTransaction.amount,
            m.Account.currency,
        )
        .join(m.Account, m.SourceTransaction.account_id == m.Account.id)
        .where(
            m.Account.provider.in_(BANK_PROVIDERS),
            m.Account.currency.in_(currencies),
            ~m.SourceTransaction.id.in_(select(m.DetailLink.transaction_id)),
            or_(
                func.lower(func.coalesce(m.SourceTransaction.counterparty, "")).contains("paypal"),
                func.lower(func.coalesce(m.SourceTransaction.description, "")).contains("paypal"),
            ),
        )
    ).all()

    edges: list[tuple[uuid.UUID, m.PaymentDetail]] = []
    txn_counts: dict[uuid.UUID, int] = {}
    detail_counts: dict[uuid.UUID, int] = {}
    for txn_id, txn_ts, txn_amount, txn_currency in bank_rows:
        cents = _exact_cents(txn_amount)
        if cents is None:
            continue
        bucket = details_by_key.get((txn_currency.upper(), cents))
        if not bucket:
            continue
        txn_day = txn_ts.date()
        for detail in bucket:
            delta_days = (txn_day - detail.ts.date()).days
            if _PAYPAL_SETTLEMENT_LAG_MIN_DAYS <= delta_days <= _PAYPAL_SETTLEMENT_LAG_MAX_DAYS:
                edges.append((txn_id, detail))
                txn_counts[txn_id] = txn_counts.get(txn_id, 0) + 1
                detail_counts[detail.id] = detail_counts.get(detail.id, 0) + 1

    return {
        txn_id: detail
        for txn_id, detail in edges
        if txn_counts[txn_id] == 1 and detail_counts[detail.id] == 1
    }


def default_signals(
    transaction: m.SourceTransaction, account: m.Account | None = None
) -> defaults.Signals:
    """Local source facts the default cascade may read."""
    return defaults.Signals(
        amount=transaction.amount,
        counterparty=transaction.counterparty,
        description=transaction.description,
        merchant_category_code=transaction.merchant_category_code,
        bank_transaction_code=transaction.bank_transaction_code,
        bank_transaction_sub_code=transaction.bank_transaction_sub_code,
        processor_only=processor_only_label(transaction.counterparty or ""),
        currency=account.currency if account is not None else None,
    )


def decide_default(
    session: Session,
    key: uuid.UUID,
    reference: defaults.ReferenceIndex,
    *,
    transfer_matches: Mapping[uuid.UUID, transfers.TransferMatch] | None = None,
    replacing_rule_id: uuid.UUID | None = None,
) -> defaults.DefaultDecision | None:
    """Default for one eligible bank movement; transfer pairs precede category defaults."""
    transaction, account = source(session, key)
    if (
        account.provider not in BANK_PROVIDERS
        or account.currency not in ("EUR", "DKK")
        or transaction.amount == 0
        or transaction.amount != transaction.amount.quantize(Decimal("0.01"))
    ):
        return None

    resolved_transfers = (
        transfer_matches
        if transfer_matches is not None
        else transfers.detect_own_account_transfers(
            session,
            replacing_transaction_ids={key} if replacing_rule_id is not None else frozenset(),
        )
    )
    transfer_match = resolved_transfers.get(key)
    if transfer_match is not None:
        return defaults.DefaultDecision(
            kind=None,
            category=None,
            source="transfer_pair",
            evidence=transfer_match.evidence,
            treatment="transfer",
            related_transaction_id=transfer_match.related_transaction_id,
        )

    def usable(category_id: uuid.UUID) -> bool:
        category = session.get(m.Category, category_id)
        return category is not None and not category.archived

    return defaults.decide(default_signals(transaction, account), reference, usable)


def _default_is_current(
    session: Session, record: m.Classification, decision: defaults.DefaultDecision
) -> bool:
    out = classification_out(session, record)
    transaction, _ = source(session, record.transaction_id)
    if decision.effective_treatment == "transfer":
        expected_allocations: list[tuple[uuid.UUID, Decimal]] = []
        expected_links: list[tuple[uuid.UUID, str]] = (
            [(decision.related_transaction_id, "transfer")]
            if decision.related_transaction_id is not None
            else []
        )
    else:
        if decision.category_id is None:
            raise HouseholdError("category default requires a category_id")
        expected_allocations = [(decision.category_id, transaction.amount)]
        expected_links = []
    return (
        out.review_state == "classified"
        and out.treatment == decision.effective_treatment
        and out.default_source == decision.source
        and out.explanation == decision.explanation
        and [(x.related_transaction_id, x.kind) for x in out.links] == expected_links
        and not out.detail_links
        and [(x.category_id, x.amount) for x in out.allocations] == expected_allocations
    )


def clear_automatic(session: Session, record: m.Classification) -> None:
    """Remove an automatic decision with no fallback; the audit retains its last state."""
    key = record.transaction_id
    before = classification_out(session, record).model_dump(mode="json")
    for model in (m.Allocation, m.Link, m.DetailLink):
        session.execute(delete(model).where(model.transaction_id == key))
    session.delete(record)
    session.flush()
    audit(
        session,
        "classification",
        key,
        "rule_clear" if before["provenance"] == "rule" else "default_clear",
        before,
        {"transaction_id": str(key), "cleared": True},
    )
    session.flush()


def apply_default(
    session: Session,
    key: uuid.UUID,
    reference: defaults.ReferenceIndex,
    *,
    replacing_rule_id: uuid.UUID | None = None,
    transfer_matches: Mapping[uuid.UUID, transfers.TransferMatch] | None = None,
    reconcile_transfer_partners: bool = True,
) -> bool:
    """Create, recompute or clear one default; manual and rule decisions are untouched.

    Returns whether anything was written. Idempotent for unchanged inputs.
    """
    lock_household(session)
    record = session.get(m.Classification, key, with_for_update=True, populate_existing=True)
    if (
        record is not None
        and record.provenance != "default"
        and not (
            record.provenance == "rule"
            and replacing_rule_id
            and record.rule_id == replacing_rule_id
        )
    ):
        return False
    decision = decide_default(
        session,
        key,
        reference,
        transfer_matches=transfer_matches,
        replacing_rule_id=replacing_rule_id,
    )
    if decision is None:
        if record is None:
            return False
        clear_automatic(session, record)
        return True
    if record is not None and _default_is_current(session, record, decision):
        return False
    transaction, _ = source(session, key)
    if decision.effective_treatment == "transfer":
        allocations: list[s.Split] = []
        links = (
            [
                s.ReconciliationLink(
                    related_transaction_id=decision.related_transaction_id, kind="transfer"
                )
            ]
            if decision.related_transaction_id is not None
            else []
        )
    else:
        if decision.category_id is None:
            raise HouseholdError("category default requires a category_id")
        allocations = [s.Split(category_id=decision.category_id, amount=transaction.amount)]
        links = []
    save_classification(
        session,
        key,
        s.ClassificationWrite(
            expected_revision=record.revision if record else 0,
            treatment=decision.effective_treatment,
            allocations=allocations,
            links=links,
            explanation=decision.explanation,
        ),
        default_source=decision.source,
        replacing_rule_id=replacing_rule_id,
        action="default_apply",
        reconcile_transfer_partners=reconcile_transfer_partners,
    )
    return True


def default_targets(session: Session) -> list[uuid.UUID]:
    """Bank movements without a decision or with a recomputable default."""
    return list(
        session.scalars(
            select(m.SourceTransaction.id)
            .join(m.Account, m.Account.id == m.SourceTransaction.account_id)
            .outerjoin(
                m.Classification,
                m.Classification.transaction_id == m.SourceTransaction.id,
            )
            .where(m.Account.provider.in_(BANK_PROVIDERS))
            .where(
                (m.Classification.transaction_id.is_(None))
                | (m.Classification.provenance == "default")
            )
            .order_by(m.SourceTransaction.ts, m.SourceTransaction.id)
        )
    )


def assign_rule(
    session: Session,
    rule: m.Rule,
    candidate: s.Candidate,
    *,
    reconcile_transfer_partners: bool = True,
) -> None:
    if rule.category_id is None:
        raise HouseholdError("cannot assign a rule without a category")
    merchant_id = rule.merchant_id
    if candidate.alias_id is not None:
        alias = require(session, m.Alias, candidate.alias_id)
        if alias.confirmed and not require(session, m.Merchant, alias.merchant_id).archived:
            merchant_id = alias.merchant_id
    save_classification(
        session,
        candidate.transaction_id,
        s.ClassificationWrite(
            expected_revision=candidate.expected_revision,
            treatment="expense" if rule.treatment == "expense" else "income",
            merchant_id=merchant_id,
            allocations=[s.Split(category_id=rule.category_id, amount=candidate.source_amount)],
            explanation=f"rule {rule.id} version {rule.version}: {rule.explanation}",
        ),
        rule=rule,
        action="rule_apply",
        reconcile_transfer_partners=reconcile_transfer_partners,
    )


def movement_rule(session: Session, key: uuid.UUID) -> m.Rule | None:
    transaction, account = source(session, key)
    return counterparty_rule(
        session, account.provider, normalize_label(transaction.counterparty or "")
    )


def try_apply_rule(
    session: Session,
    key: uuid.UUID,
    rule: m.Rule | None,
    *,
    reconcile_transfer_partners: bool = True,
) -> tuple[bool, bool]:
    """Apply an active learned rule if applicable.

    Returns ``(handled, wrote)`` where ``handled`` is True when the row is
    protected or governed by the active rule (manual or rule-assigned), so
    default classification should not run on it.
    """
    record = session.get(m.Classification, key)
    if record and record.provenance == "manual":
        return True, False
    if (
        rule
        and rule.state == "active"
        and rule.category_id
        and not require(session, m.Category, rule.category_id).archived
    ):
        if (
            record
            and record.rule_id == rule.id
            and not classification_out(session, record).source_changed
        ):
            return True, False
        candidate = eligible_candidate(session, rule, key)
        if candidate:
            assign_rule(
                session,
                rule,
                candidate,
                reconcile_transfer_partners=reconcile_transfer_partners,
            )
            return True, True
    return False, False


def apply_cascade(
    session: Session,
    key: uuid.UUID,
    rule: m.Rule | None,
    reference: Callable[[], defaults.ReferenceIndex],
    *,
    transfer_matches: Mapping[uuid.UUID, transfers.TransferMatch] | None = None,
    reconcile_transfer_partners: bool = True,
) -> bool:
    """Apply the effective rule or fall back in place, preserving edit and audit continuity."""
    handled, wrote = try_apply_rule(
        session, key, rule, reconcile_transfer_partners=reconcile_transfer_partners
    )
    if handled:
        return wrote
    record = session.get(m.Classification, key)
    if record and has_reconciliation(session, key):
        return False
    return apply_default(
        session,
        key,
        reference(),
        replacing_rule_id=record.rule_id if record else None,
        transfer_matches=transfer_matches,
        reconcile_transfer_partners=reconcile_transfer_partners,
    )


def reapply_counterparty(session: Session, rule: m.Rule, provider: str, normalized: str) -> None:
    """Reclassify non-manual history under the caller's lock, without a preview."""
    rows = list(
        session.scalars(
            select(m.SourceTransaction.id)
            .join(m.Account, m.Account.id == m.SourceTransaction.account_id)
            .outerjoin(m.Classification, m.Classification.transaction_id == m.SourceTransaction.id)
            .where(
                m.Account.provider == provider,
                m.SourceTransaction.counterparty.in_(
                    matching_labels(session, provider, normalized)
                ),
                (m.Classification.transaction_id.is_(None))
                | (m.Classification.provenance != "manual"),
            )
        )
    )
    if not rows:
        return

    @cache
    def reference() -> defaults.ReferenceIndex:
        return defaults.load_reference_index(session)

    fallback_ids: list[uuid.UUID] = []
    for key in rows:
        handled, _ = try_apply_rule(session, key, rule, reconcile_transfer_partners=False)
        if not handled:
            fallback_ids.append(key)

    transfer_matches = transfers.detect_own_account_transfers(
        session, replacing_transaction_ids=set(fallback_ids)
    )
    for key in fallback_ids:
        record = session.get(m.Classification, key)
        if record and has_reconciliation(session, key):
            continue
        apply_default(
            session,
            key,
            reference(),
            replacing_rule_id=record.rule_id if record else None,
            transfer_matches=transfer_matches,
            reconcile_transfer_partners=False,
        )
    reconcile_default_transfers(
        session, reference, transfer_matches=transfer_matches, exclude_ids=set(fallback_ids)
    )


def _sync_manual_drift(
    session: Session,
    key: uuid.UUID,
    record: m.Classification,
    assigned: m.Rule | None,
    legacy: bool,
) -> bool:
    out = classification_out(session, record)
    if not out.source_changed:
        return False
    before = out.model_dump(mode="json")
    record.review_state = "needs_review"
    record.revision += 1
    session.flush()
    audit(
        session,
        "classification",
        key,
        "source_changed",
        before,
        classification_out(session, record).model_dump(mode="json"),
    )
    _, account = source(session, key)
    label = normalize_label(record.source_counterparty or "")
    if legacy and assigned and assigned.merchant_id:
        disable_rule(session, assigned.merchant_id, "legacy source movement changed")
    elif label and not processor_only_label(label):
        learn(session, account.provider, label)
    return True


def on_bank_sync(
    session: Session,
    *,
    inserted_ids: list[uuid.UUID],
    changed_ids: list[uuid.UUID],
    reference: defaults.ReferenceIndex | None = None,
) -> int:
    """Classify new movements by active rule, otherwise by default (ADR-0060).

    Manual source drift flags review and withdraws stale evidence; active rules
    are applied before transfer matching so rule-classified movements never pair
    with defaults. Afterward, default transfer pairs are reconciled across all
    affected bank movements, including components that became balanced or
    unbalanced.
    """
    lock_household(session)

    @cache
    def reference_index() -> defaults.ReferenceIndex:
        return reference if reference is not None else defaults.load_reference_index(session)

    writes = 0
    default_candidates: list[uuid.UUID] = []
    for key in changed_ids:
        record = session.get(m.Classification, key)
        scoped = movement_rule(session, key)
        assigned = session.get(m.Rule, record.rule_id) if record and record.rule_id else None
        legacy = bool(assigned and assigned.merchant_id is not None and scoped is None)
        if record is None or (record.provenance != "manual" and not legacy):
            handled, wrote = try_apply_rule(session, key, scoped, reconcile_transfer_partners=False)
            writes += int(wrote)
            if not handled:
                default_candidates.append(key)
            continue
        writes += int(_sync_manual_drift(session, key, record, assigned, legacy))

    for key in inserted_ids:
        handled, wrote = try_apply_rule(
            session, key, movement_rule(session, key), reconcile_transfer_partners=False
        )
        writes += int(wrote)
        if not handled:
            default_candidates.append(key)

    transfer_matches = transfers.detect_own_account_transfers(
        session, replacing_transaction_ids=set(default_candidates)
    )
    for key in default_candidates:
        record = session.get(m.Classification, key)
        if record and has_reconciliation(session, key):
            continue
        writes += int(
            apply_default(
                session,
                key,
                reference_index(),
                replacing_rule_id=record.rule_id if record else None,
                transfer_matches=transfer_matches,
                reconcile_transfer_partners=False,
            )
        )

    writes += reconcile_default_transfers(
        session,
        reference_index,
        transfer_matches=transfer_matches,
        exclude_ids=set(default_candidates),
    )
    return writes


def invalidate_account_sources(session: Session, account_id: uuid.UUID) -> int:
    """Review any classified movement affected by an account-currency resync."""
    ids = session.scalars(
        select(m.Classification.transaction_id)
        .join(m.SourceTransaction, m.SourceTransaction.id == m.Classification.transaction_id)
        .where(m.SourceTransaction.account_id == account_id)
        .where(m.Classification.review_state != "needs_review")
        .execution_options(yield_per=100)
    )
    return sum(on_bank_sync(session, inserted_ids=[], changed_ids=[key]) for key in ids)
