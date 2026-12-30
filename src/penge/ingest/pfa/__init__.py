"""PFA pension ingest connector.

Supports annual *Pensionsoversigt* PDFs, Mit PFA portal PDFs, and
sanitized Mit PFA JSON bundles (``penge.mit-pfa-bundle.v1``, ADR-0073).

Public API mirrors the Nordnet / Growney connectors:

- pure parser surface (``parse_pensionsoversigt``,
  ``parse_mit_pfa_bundle``, ``parse_holdings_rows``,
  ``parse_scheme_rows``, ``synthesize_external_id``);
- read-only browser export helper (``render_browser_export_snippet``,
  ``build_bundle_from_mit_pfa_responses``);
- loader entrypoints (``load_files``, ``load_records``);
- ``penge-pfa`` CLI.

See ``docs/connectors/pfa.md`` for the field-mapping table and
runbook.
"""

from penge.ingest.pfa.bundle import (
    MIT_PFA_BUNDLE_SCHEMA,
    MitPfaBundle,
    is_mit_pfa_bundle_bytes,
    parse_mit_pfa_bundle,
    parse_mit_pfa_bundle_data,
    synthesize_policy_contribution_id,
)
from penge.ingest.pfa.constants import (
    ACCOUNT_KIND_ALDERSOPSPARING,
    ACCOUNT_KIND_LIVRENTE,
    ACCOUNT_KIND_RATEPENSION,
    PROVIDER,
    TXN_KIND_CONTRIBUTION,
    TXN_KIND_FEE,
    TXN_KIND_PAL_SKAT,
    TXN_KIND_RETURN,
    TXN_KIND_WITHDRAWAL,
)
from penge.ingest.pfa.exporter import (
    build_bundle_from_mit_pfa_responses,
    render_browser_export_snippet,
)
from penge.ingest.pfa.loader import LoadResult, load_files, load_records
from penge.ingest.pfa.models import (
    ParsedContribution,
    ParsedHolding,
    ParsedPayoutProjection,
    ParsedPensionsoversigt,
    ParsedPolicyBalanceObservation,
    ParsedPolicyContribution,
    ParsedPolicySummary,
    ParsedProduct,
    ParsedScheme,
)
from penge.ingest.pfa.parser import (
    parse_holdings_rows,
    parse_pensionsoversigt,
    parse_scheme_rows,
    synthesize_external_id,
)

__all__ = [
    "ACCOUNT_KIND_ALDERSOPSPARING",
    "ACCOUNT_KIND_LIVRENTE",
    "ACCOUNT_KIND_RATEPENSION",
    "MIT_PFA_BUNDLE_SCHEMA",
    "PROVIDER",
    "TXN_KIND_CONTRIBUTION",
    "TXN_KIND_FEE",
    "TXN_KIND_PAL_SKAT",
    "TXN_KIND_RETURN",
    "TXN_KIND_WITHDRAWAL",
    "LoadResult",
    "MitPfaBundle",
    "ParsedContribution",
    "ParsedHolding",
    "ParsedPayoutProjection",
    "ParsedPensionsoversigt",
    "ParsedPolicyBalanceObservation",
    "ParsedPolicyContribution",
    "ParsedPolicySummary",
    "ParsedProduct",
    "ParsedScheme",
    "build_bundle_from_mit_pfa_responses",
    "is_mit_pfa_bundle_bytes",
    "load_files",
    "load_records",
    "parse_holdings_rows",
    "parse_mit_pfa_bundle",
    "parse_mit_pfa_bundle_data",
    "parse_pensionsoversigt",
    "parse_scheme_rows",
    "render_browser_export_snippet",
    "synthesize_external_id",
    "synthesize_policy_contribution_id",
]
