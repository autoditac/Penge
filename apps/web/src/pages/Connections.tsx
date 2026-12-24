/** Connections: link, authorize, and sync Enable Banking bank connections
 * from inside Penge (#230, ADR-0040).
 *
 * The flow mirrors the PSD2 consent dance without a local callback listener:
 *
 *   1. Pick a bank + the person it belongs to → "Start consent" returns the
 *      bank's consent URL (open it, complete SCA in the browser).
 *   2. The callback page shows a `code` (and `state`); paste them back here →
 *      "Authorize" stores the long-lived session (~180 days).
 *   3. "Sync now" pulls transactions + balances into Postgres. Re-syncs reuse
 *      the stored session until it expires — no fresh consent needed.
 *
 * An expired (or soon expiring) consent is renewed from its card: the renew
 * dialog repeats steps 1–2 for the same connection, so its accounts and
 * history stay attached (ADR-0064).
 *
 * Every failed link/authorize/sync persists a sanitised debug payload that is
 * surfaced inline, so a 422 ALREADY_AUTHORIZED (and friends) is never silent.
 *
 * When the deployment has no signing key the API answers 503; the page then
 * explains the feature is disabled rather than erroring out.
 */

import { useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { Trans, useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Link from "@mui/material/Link";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";

import { demoMode } from "../api/client";
import {
  useAspsps,
  useAuthorizeConnection,
  useConnections,
  useRenewConnection,
  useStartConnectionLink,
  useSyncConnection,
} from "../api/queries";
import type { Connection, ConnectionError, LinkResponse } from "../api/schemas";
import { useNotify } from "../components/Notifications";
import { ErrorState, LoadingState, PageHeader, Panel, Pill } from "../components/primitives";
import type { Tone } from "../components/primitives";
import { PengeApiError } from "../errors";
import { LineIcon } from "../components/LineIcon";
import { dateTimeFormat } from "../i18n/format";

// MUI's "small" TextField input is ~40px tall; bump it to the 44px mobile
// touch-target minimum (#271 acceptance) without switching to the taller
// "medium" size everywhere.
const TOUCH_TARGET_FIELD_SX = { "& .MuiInputBase-root": { minHeight: "2.75rem" } } as const;

const STATUS_TONE: Readonly<Record<string, Tone>> = {
  authorized: "good",
  linking: "watch",
  expired: "critical",
  error: "critical",
};

function statusTone(status: string): Tone {
  return STATUS_TONE[status] ?? "info";
}

type ConnectionsT = TFunction<"connections">;

function statusLabel(status: string, t: ConnectionsT): string {
  switch (status) {
    case "authorized":
    case "linking":
    case "expired":
    case "error":
      return t(`statuses.${status}`);
    default:
      return status;
  }
}

function syncStatusLabel(status: string, t: ConnectionsT): string {
  switch (status) {
    case "ok":
    case "error":
      return t(`syncStatuses.${status}`);
    default:
      return status;
  }
}

function psuTypeLabel(psuType: string, t: ConnectionsT): string {
  switch (psuType) {
    case "personal":
    case "business":
      return t(`psuTypes.${psuType}`);
    default:
      return psuType;
  }
}

// Offer renewal a month ahead so a consent never lapses between syncs.
const RENEWAL_WARNING_DAYS = 30;
const DAY_MS = 86_400_000;

/** Whether a connection's consent is unusable or about to lapse. */
export function needsRenewal(
  connection: Pick<Connection, "status" | "valid_until">,
  now: Date = new Date(),
): boolean {
  if (connection.status !== "authorized") {
    return true;
  }
  if (connection.valid_until === null) {
    return false;
  }
  const until = new Date(connection.valid_until).getTime();
  if (Number.isNaN(until)) {
    return false;
  }
  return until - now.getTime() <= RENEWAL_WARNING_DAYS * DAY_MS;
}

function formatTimestamp(value: string | null): string {
  if (value === null) {
    return "—";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return dateTimeFormat({
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).format(parsed);
}

function isDisabled(error: Error): boolean {
  return error instanceof PengeApiError && error.status === 503;
}

export function ConnectionsPage(): React.JSX.Element {
  const { t } = useTranslation("connections");
  return (
    <>
      <PageHeader title={t("page.title")} description={t("page.description")} />
      <LinkPanel />
      <AuthorizePanel />
      <ConnectionsList />
    </>
  );
}

function DisabledNote(): React.JSX.Element {
  const { t } = useTranslation("connections");
  return (
    <Alert severity="info" variant="outlined" sx={{ borderRadius: 3 }}>
      <Box component="strong" sx={{ display: "block" }}>
        {t("disabled.title")}
      </Box>
      <Typography sx={{ fontSize: "0.85rem", mt: 0.5 }}>
        <Trans ns="connections" i18nKey="disabled.body" components={{ code: <code /> }} />
      </Typography>
    </Alert>
  );
}

function LinkPanel(): React.JSX.Element {
  const { t } = useTranslation("connections");
  const aspsps = useAspsps();
  const startLink = useStartConnectionLink();
  const [provider, setProvider] = useState<string>("");
  const [entityName, setEntityName] = useState<string>("");
  const [result, setResult] = useState<LinkResponse | null>(null);

  if (aspsps.isPending) {
    return (
      <Panel eyebrow={t("link.eyebrow")} title={t("link.title")}>
        <LoadingState label={t("link.banksLabel")} />
      </Panel>
    );
  }
  if (aspsps.isError) {
    return (
      <Panel eyebrow={t("link.eyebrow")} title={t("link.title")}>
        {isDisabled(aspsps.error) ? (
          <DisabledNote />
        ) : (
          <ErrorState
            label={t("link.banksLabel")}
            error={aspsps.error}
            onRetry={() => void aspsps.refetch()}
          />
        )}
      </Panel>
    );
  }

  const providers = aspsps.data.providers;
  const selected = provider === "" ? (providers[0]?.provider ?? "") : provider;
  const selectedProvider = providers.find((item) => item.provider === selected);
  const canSubmit = selected !== "" && entityName.trim() !== "" && !startLink.isPending;

  return (
    <Panel eyebrow={t("link.eyebrow")} title={t("link.title")}>
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) {
            return;
          }
          startLink.mutate(
            { provider: selected, entityName: entityName.trim() },
            { onSuccess: (data) => setResult(data) },
          );
        }}
        sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "flex-end" }}
      >
        <TextField
          select
          label={t("link.bank")}
          value={selected}
          onChange={(event) => setProvider(event.target.value)}
          sx={{ minWidth: "16rem", ...TOUCH_TARGET_FIELD_SX }}
          size="small"
        >
          {providers.map((aspsp) => (
            <MenuItem key={aspsp.provider} value={aspsp.provider}>
              {aspsp.aspsp_name} ({aspsp.aspsp_country}) · {psuTypeLabel(aspsp.psu_type, t)}
              {aspsp.data_role === "payment_detail" ? t("link.detailOnlySuffix") : ""}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          label={t("link.belongsTo")}
          value={entityName}
          placeholder={t("link.belongsToPlaceholder")}
          onChange={(event) => setEntityName(event.target.value)}
          size="small"
          sx={TOUCH_TARGET_FIELD_SX}
        />
        <Button type="submit" variant="contained" disabled={!canSubmit} sx={{ minHeight: 44 }}>
          {startLink.isPending ? t("link.starting") : t("link.startConsent")}
        </Button>
      </Box>
      {selectedProvider?.data_role === "payment_detail" ? (
        <Alert severity="info" variant="outlined" sx={{ mt: 1.5, borderRadius: 3 }}>
          {t("link.paypalNote")}
        </Alert>
      ) : null}
      {startLink.isError ? (
        <Typography role="alert" color="error.main" sx={{ fontSize: "0.85rem", mt: 1.5 }}>
          {startLink.error.message}
        </Typography>
      ) : null}
      {result !== null ? (
        <Box
          sx={{
            mt: 2,
            p: 1.5,
            borderRadius: 3,
            border: "1px solid",
            borderColor: "divider",
            bgcolor: "background.default",
          }}
        >
          <Typography sx={{ fontSize: "0.9rem" }}>
            <Trans ns="connections" i18nKey="link.instructions" components={{ code: <code /> }} />
          </Typography>
          <Link
            href={result.consent_url}
            target="_blank"
            rel="noreferrer"
            sx={{ display: "inline-block", mt: 1 }}
          >
            {t("link.openConsentPage")} <LineIcon name="external" aria-hidden="true" />
          </Link>
          <Stack
            component="dl"
            direction="row"
            spacing={3}
            sx={{ mt: 1.5, mb: 0, flexWrap: "wrap" }}
          >
            <Box component="div" sx={{ m: 0 }}>
              <Typography
                component="dt"
                color="text.secondary"
                sx={{ fontSize: "0.72rem", textTransform: "uppercase" }}
              >
                {t("link.state")}
              </Typography>
              <Box component="dd" sx={{ m: 0 }}>
                <Box component="code">{result.state}</Box>
              </Box>
            </Box>
            <Box component="div" sx={{ m: 0 }}>
              <Typography
                component="dt"
                color="text.secondary"
                sx={{ fontSize: "0.72rem", textTransform: "uppercase" }}
              >
                {t("link.validUntil")}
              </Typography>
              <Box component="dd" sx={{ m: 0 }}>
                {formatTimestamp(result.valid_until)}
              </Box>
            </Box>
          </Stack>
        </Box>
      ) : null}
    </Panel>
  );
}

function AuthorizePanel(): React.JSX.Element {
  const { t } = useTranslation("connections");
  const authorize = useAuthorizeConnection();
  const [code, setCode] = useState<string>("");
  const [state, setState] = useState<string>("");
  const notify = useNotify();

  useEffect(() => {
    if (authorize.isSuccess) {
      notify(t("authorize.notifyAuthorized", { bank: authorize.data.aspsp_name }), "success");
    }
  }, [authorize.isSuccess, authorize.data, notify, t]);

  const canSubmit = code.trim() !== "" && !authorize.isPending;

  return (
    <Panel eyebrow={t("authorize.eyebrow")} title={t("authorize.title")}>
      <Box
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) {
            return;
          }
          authorize.mutate({
            code: code.trim(),
            state: state.trim() === "" ? undefined : state.trim(),
          });
        }}
        sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "flex-end" }}
      >
        <TextField
          label={t("authorize.code")}
          value={code}
          placeholder={t("authorize.codePlaceholder")}
          onChange={(event) => setCode(event.target.value)}
          size="small"
          sx={{ minWidth: "16rem", ...TOUCH_TARGET_FIELD_SX }}
        />
        <TextField
          label={t("authorize.state")}
          value={state}
          placeholder={t("authorize.statePlaceholder")}
          onChange={(event) => setState(event.target.value)}
          size="small"
          sx={{ minWidth: "12rem", ...TOUCH_TARGET_FIELD_SX }}
        />
        <Button type="submit" variant="contained" disabled={!canSubmit} sx={{ minHeight: 44 }}>
          {authorize.isPending ? t("authorize.authorizing") : t("authorize.authorize")}
        </Button>
      </Box>
      {authorize.isError ? (
        <Typography role="alert" color="error.main" sx={{ fontSize: "0.85rem", mt: 1.5 }}>
          {authorize.error.message}
        </Typography>
      ) : null}
    </Panel>
  );
}

function ConnectionsList(): React.JSX.Element {
  const { t } = useTranslation("connections");
  const connections = useConnections();

  if (connections.isPending) {
    return (
      <Panel title={t("list.title")}>
        <LoadingState label={t("list.label")} />
      </Panel>
    );
  }
  if (connections.isError) {
    return (
      <Panel title={t("list.title")}>
        {isDisabled(connections.error) ? (
          <DisabledNote />
        ) : (
          <ErrorState
            label={t("list.label")}
            error={connections.error}
            onRetry={() => void connections.refetch()}
          />
        )}
      </Panel>
    );
  }

  const items = connections.data.connections;

  return (
    <Panel
      title={t("list.title")}
      actions={demoMode ? <Pill tone="watch">{t("list.demoData")}</Pill> : undefined}
    >
      {items.length === 0 ? (
        <Box
          sx={{
            border: "1px dashed",
            borderColor: "divider",
            borderRadius: 1,
            p: 1.5,
            color: "text.secondary",
          }}
        >
          {t("list.empty")}
        </Box>
      ) : (
        <Stack component="ul" spacing={1.5} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {items.map((connection) => (
            <ConnectionCard key={connection.id} connection={connection} />
          ))}
        </Stack>
      )}
    </Panel>
  );
}

function ConnectionCard({ connection }: { readonly connection: Connection }): React.JSX.Element {
  const { t } = useTranslation("connections");
  const sync = useSyncConnection();
  const notify = useNotify();
  const [renewOpen, setRenewOpen] = useState(false);
  const renewalDue = needsRenewal(connection);

  useEffect(() => {
    if (sync.isSuccess) {
      if (sync.data.connection.data_role === "payment_detail") {
        notify(t("card.notifyPaymentDetails", { count: sync.data.payment_details }), "success");
      } else {
        notify(
          t("card.notifyImported", {
            transactions: t("card.transactions", { count: sync.data.transactions }),
            snapshots: t("card.snapshots", { count: sync.data.holding_snapshots }),
          }),
          "success",
        );
      }
    }
  }, [sync.isSuccess, sync.data, notify, t]);
  useEffect(() => {
    if (sync.isError) {
      notify(sync.error.message, "error");
    }
  }, [sync.isError, sync.error, notify]);

  return (
    <Box
      component="li"
      sx={{
        borderBottom: "1px solid",
        borderColor: "divider",
        py: 1.5,
        display: "flex",
        flexDirection: "column",
        gap: 1,
      }}
    >
      <Stack
        direction="row"
        sx={{ justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 1 }}
      >
        <Box>
          <Box component="strong" sx={{ display: "block" }}>
            {connection.aspsp_name}
          </Box>
          <Typography component="small" color="text.secondary" sx={{ fontSize: "0.82rem" }}>
            {connection.entity_name} · {connection.aspsp_country}
          </Typography>
        </Box>
        <Stack direction="row" spacing={0.75}>
          {connection.data_role === "payment_detail" ? (
            <Pill tone="info">{t("card.detailOnly")}</Pill>
          ) : null}
          <Pill tone={statusTone(connection.status)}>{statusLabel(connection.status, t)}</Pill>
        </Stack>
      </Stack>

      {connection.accounts.length > 0 ? (
        <Stack component="ul" spacing={0.5} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {connection.accounts.map((account, index) => (
            <Box component="li" key={`${connection.id}-${index}`} sx={{ fontSize: "0.9rem" }}>
              <Box component="span">{account.name ?? t("card.account")}</Box>{" "}
              <Typography component="small" color="text.secondary" sx={{ fontSize: "0.8rem" }}>
                {[account.iban_masked, account.currency, account.product]
                  .filter((value): value is string => value !== null && value !== undefined)
                  .join(" · ")}
              </Typography>
            </Box>
          ))}
        </Stack>
      ) : (
        <Typography color="text.secondary" sx={{ fontSize: "0.85rem" }}>
          {t("card.noAccounts")}
        </Typography>
      )}

      <Stack component="dl" direction="row" spacing={3} sx={{ m: 0, flexWrap: "wrap" }}>
        <Box component="div" sx={{ m: 0 }}>
          <Typography
            component="dt"
            color="text.secondary"
            sx={{ fontSize: "0.72rem", textTransform: "uppercase" }}
          >
            {t("card.lastSync")}
          </Typography>
          <Box component="dd" sx={{ m: 0, fontSize: "0.88rem" }}>
            {formatTimestamp(connection.last_sync_at)}
            {connection.last_sync_status !== null
              ? ` · ${syncStatusLabel(connection.last_sync_status, t)}`
              : ""}
          </Box>
        </Box>
        <Box component="div" sx={{ m: 0 }}>
          <Typography
            component="dt"
            color="text.secondary"
            sx={{ fontSize: "0.72rem", textTransform: "uppercase" }}
          >
            {t("card.validUntil")}
          </Typography>
          <Box component="dd" sx={{ m: 0, fontSize: "0.88rem" }}>
            {formatTimestamp(connection.valid_until)}
          </Box>
        </Box>
      </Stack>

      {connection.last_error !== null ? <ErrorDetail error={connection.last_error} /> : null}

      <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", flexWrap: "wrap" }}>
        <Button
          type="button"
          variant="outlined"
          size="small"
          disabled={sync.isPending}
          onClick={() => sync.mutate({ connectionId: connection.id })}
          sx={{ minHeight: "2.75rem" }}
        >
          {sync.isPending
            ? t("card.syncing")
            : connection.data_role === "payment_detail"
              ? t("card.syncDetails")
              : t("card.syncNow")}
        </Button>
        <Button
          type="button"
          variant={renewalDue ? "contained" : "text"}
          size="small"
          onClick={() => setRenewOpen(true)}
          sx={{ minHeight: "2.75rem" }}
        >
          {connection.status === "linking" ? t("card.restartConsent") : t("card.renewConsent")}
        </Button>
      </Stack>
      {renewOpen ? (
        <RenewConsentDialog connection={connection} onClose={() => setRenewOpen(false)} />
      ) : null}
    </Box>
  );
}

/** Walks a fresh consent for an existing connection: start → bank login →
 * paste the callback code. Mounted only while open so every renewal starts
 * from a clean state. */
export function RenewConsentDialog({
  connection,
  onClose,
}: {
  readonly connection: Connection;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("connections");
  const renew = useRenewConnection();
  const authorize = useAuthorizeConnection();
  const notify = useNotify();
  const [code, setCode] = useState<string>("");
  const titleId = `renew-consent-${connection.id}`;
  const started = renew.data;
  const canAuthorize = started !== undefined && code.trim() !== "" && !authorize.isPending;

  return (
    <Dialog open onClose={onClose} aria-labelledby={titleId} fullWidth maxWidth="sm">
      <DialogTitle id={titleId}>{t("renew.title", { bank: connection.aspsp_name })}</DialogTitle>
      <DialogContent>
        <Typography sx={{ fontSize: "0.9rem" }}>
          <Trans
            ns="connections"
            i18nKey="renew.body"
            values={{ entity: connection.entity_name }}
            components={{ code: <code /> }}
          />
        </Typography>
        {started === undefined ? (
          <Button
            type="button"
            variant="contained"
            disabled={renew.isPending}
            onClick={() => renew.mutate(connection.id)}
            sx={{ mt: 2, minHeight: 44 }}
          >
            {renew.isPending ? t("link.starting") : t("link.startConsent")}
          </Button>
        ) : (
          <Box
            component="form"
            id={`${titleId}-form`}
            onSubmit={(event) => {
              event.preventDefault();
              if (!canAuthorize) {
                return;
              }
              authorize.mutate(
                { code: code.trim(), state: started.state },
                {
                  onSuccess: (data) => {
                    notify(t("renew.notifyRenewed", { bank: data.aspsp_name }), "success");
                    onClose();
                  },
                },
              );
            }}
            sx={{ mt: 2, display: "flex", flexDirection: "column", gap: 1.5 }}
          >
            <Link href={started.consent_url} target="_blank" rel="noreferrer">
              {t("link.openConsentPage")} <LineIcon name="external" aria-hidden="true" />
            </Link>
            <TextField
              label={t("authorize.code")}
              value={code}
              placeholder={t("authorize.codePlaceholder")}
              onChange={(event) => setCode(event.target.value)}
              size="small"
              sx={TOUCH_TARGET_FIELD_SX}
            />
            <Typography color="text.secondary" sx={{ fontSize: "0.8rem" }}>
              <Trans
                ns="connections"
                i18nKey="renew.stateHint"
                values={{ state: started.state }}
                components={{ code: <code /> }}
              />
            </Typography>
          </Box>
        )}
        {renew.isError ? (
          <Typography role="alert" color="error.main" sx={{ fontSize: "0.85rem", mt: 1.5 }}>
            {renew.error.message}
          </Typography>
        ) : null}
        {authorize.isError ? (
          <Typography role="alert" color="error.main" sx={{ fontSize: "0.85rem", mt: 1.5 }}>
            {authorize.error.message}
          </Typography>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button type="button" onClick={onClose} sx={{ minHeight: 44 }}>
          {t("renew.cancel")}
        </Button>
        {started !== undefined ? (
          <Button
            type="submit"
            form={`${titleId}-form`}
            variant="contained"
            disabled={!canAuthorize}
            sx={{ minHeight: 44 }}
          >
            {authorize.isPending ? t("authorize.authorizing") : t("authorize.authorize")}
          </Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );
}

function ErrorDetail({ error }: { readonly error: ConnectionError }): React.JSX.Element {
  const { t } = useTranslation("connections");
  return (
    <Box
      component="details"
      sx={{
        fontSize: "0.85rem",
        border: "1px solid",
        borderColor: "error.main",
        borderRadius: 2,
        p: 1,
      }}
    >
      <Box component="summary" sx={{ cursor: "pointer", fontWeight: 600 }}>
        <Trans
          ns="connections"
          i18nKey="errorDetail.summary"
          values={{ step: error.step }}
          components={{ code: <code /> }}
        />
        {error.code !== null && error.code !== undefined ? ` · ${error.code}` : ""}
        {error.status_code !== null && error.status_code !== undefined
          ? ` (HTTP ${error.status_code})`
          : ""}
      </Box>
      <Typography sx={{ mt: 0.5 }}>{error.message}</Typography>
      <Typography component="small" color="text.secondary" sx={{ fontSize: "0.78rem" }}>
        {t("errorDetail.at", { time: formatTimestamp(error.at) })}
      </Typography>
    </Box>
  );
}
