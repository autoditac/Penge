/** Button to trigger the guarded dbt-only refresh from the WebUI (#285).
 *
 * Does not re-sync bank connections — it only reruns the shadow
 * build/test/promote pipeline described in ADR-0046, reusing the same
 * shared lock and durable pending marker as the manual connection sync and
 * the scheduled worker. Shows an indeterminate progress bar (the exact
 * dbt-build duration can't be estimated up front, so a fake percentage
 * would be misleading) and disables itself while a refresh is in flight to
 * prevent duplicate submissions.
 */

import { useEffect } from "react";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import LinearProgress from "@mui/material/LinearProgress";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { useTriggerMetaRefresh } from "../api/queries";
import { LineIcon } from "./LineIcon";
import { useNotify } from "./Notifications";

export function MetaRefreshButton({
  compact = false,
}: {
  readonly compact?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const refresh = useTriggerMetaRefresh();
  const notify = useNotify();

  useEffect(() => {
    if (refresh.isSuccess) {
      notify(t("refresh.done", { completedAt: refresh.data.completed_at }), "success");
    }
  }, [refresh.isSuccess, refresh.data, notify, t]);

  useEffect(() => {
    if (refresh.isError) {
      notify(refresh.error.message, "error");
    }
  }, [refresh.isError, refresh.error, notify]);

  if (compact) {
    const label = refresh.isPending ? t("refresh.pending") : t("refresh.action");
    return (
      <Stack sx={{ position: "relative" }} aria-live="polite">
        <Tooltip title={label}>
          <span>
            <IconButton
              aria-label={label}
              color="inherit"
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}
            >
              <LineIcon name="refresh" />
            </IconButton>
          </span>
        </Tooltip>
        {refresh.isPending ? (
          <LinearProgress
            aria-label={t("refresh.building")}
            sx={{ position: "absolute", bottom: 0, width: "100%", height: 2 }}
          />
        ) : null}
      </Stack>
    );
  }

  return (
    <Stack spacing={0.5} sx={{ minWidth: 176 }}>
      <Button
        type="button"
        variant="outlined"
        size="small"
        disabled={refresh.isPending}
        onClick={() => refresh.mutate()}
        sx={{ minHeight: "2.75rem", whiteSpace: "nowrap" }}
      >
        {refresh.isPending ? t("refresh.pendingShort") : t("refresh.action")}
      </Button>
      {refresh.isPending ? (
        <Stack spacing={0.25} aria-live="polite">
          <LinearProgress aria-label={t("refresh.pending")} />
          <Typography component="span" color="text.secondary" sx={{ fontSize: "0.72rem" }}>
            {t("refresh.buildingProgress")}
          </Typography>
        </Stack>
      ) : null}
    </Stack>
  );
}
