/** Connections page: link, authorize, sync and renew Enable Banking consents. */
const connections = {
  page: {
    title: "Bank connections",
    description:
      "Link a provider through Enable Banking, authorize the consent once, then sync on demand. A consent is reused for roughly 180 days; renew it from the connection card when it expires — the connection keeps its accounts and history.",
  },
  disabled: {
    title: "Bank connections are disabled in this deployment.",
    body: "The Enable Banking signing key is not configured here. Mount the key and set <code>ENABLEBANKING_APPLICATION_ID</code> + <code>ENABLEBANKING_KEY_PATH</code> on the API, or set <code>VITE_PENGE_DEMO=true</code> for a synthetic walkthrough.",
  },
  link: {
    eyebrow: "1 · Start a consent",
    title: "Link a bank",
    banksLabel: "banks",
    bank: "Bank",
    belongsTo: "Belongs to",
    belongsToPlaceholder: "e.g. Alex",
    detailOnlySuffix: " · detail-only",
    starting: "Starting…",
    startConsent: "Start consent",
    paypalNote:
      "PayPal is a detail-only source. Its wallet balance and payment rows are not added as household cashflow; unmatched details require review and an approved link to a checking transaction. PayPal has not been live-authorized in this deployment, so available history and merchant details are not yet verified.",
    instructions:
      "Open the consent URL, complete the bank login (SCA), then copy the <code>code</code> (and <code>state</code>) from the callback page into step 2.",
    openConsentPage: "Open consent page",
    state: "state",
    validUntil: "valid until",
  },
  authorize: {
    notifyAuthorized: "Authorized {{bank}}. You can sync it below.",
    eyebrow: "2 · Authorize the callback code",
    title: "Complete the consent",
    code: "Code",
    codePlaceholder: "?code= value from the callback",
    state: "State (optional)",
    statePlaceholder: "?state= value",
    authorizing: "Authorizing…",
    authorize: "Authorize",
  },
  list: {
    title: "Connections",
    label: "connections",
    demoData: "Demo data",
    empty: "No bank connections yet. Start a consent above to link your first account.",
  },
  card: {
    notifyPaymentDetails_one:
      "Synced {{count}} payment details; no ledger transactions or balances were added.",
    notifyPaymentDetails_other:
      "Synced {{count}} payment details; no ledger transactions or balances were added.",
    notifyImported: "Imported {{transactions}}, {{snapshots}}.",
    transactions_one: "{{count}} transactions",
    transactions_other: "{{count}} transactions",
    snapshots_one: "{{count}} snapshots",
    snapshots_other: "{{count}} snapshots",
    detailOnly: "detail-only",
    account: "Account",
    noAccounts: "No accounts authorized yet.",
    lastSync: "Last sync",
    validUntil: "Valid until",
    syncing: "Syncing…",
    syncDetails: "Sync details",
    syncNow: "Sync now",
    restartConsent: "Restart consent",
    renewConsent: "Renew consent",
  },
  statuses: {
    authorized: "authorized",
    linking: "linking",
    expired: "expired",
    error: "error",
  },
  syncStatuses: {
    ok: "ok",
    error: "error",
  },
  psuTypes: {
    personal: "personal",
    business: "business",
  },
  renew: {
    title: "Renew consent · {{bank}}",
    body: "{{entity}}'s connection keeps its accounts and transaction history. Start a new consent, log in at the bank, then paste the <code>code</code> from the callback page.",
    notifyRenewed: "Renewed {{bank}}. Sync now to import new transactions.",
    stateHint: "State <code>{{state}}</code> is filled in for you.",
    cancel: "Cancel",
  },
  errorDetail: {
    summary: "Last error in <code>{{step}}</code>",
    at: "at {{time}}",
  },
  demoErrors: {
    unknownProvider: "Unknown provider: {{provider}}",
    connectionNotFound: "Connection not found",
    noPending: "No pending connection to authorize",
  },
} as const;

export default connections;
