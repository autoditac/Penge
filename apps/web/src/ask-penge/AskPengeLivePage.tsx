import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { i18n } from "../i18n";
import { AskPengePage } from "./AskPengePage";
import { AskChatClientError, createAskChatClient } from "./liveClient";
import type { AskAuthStatus, AskChatClient, FetchLike } from "./liveClient";
import { useSignOutGuard } from "./signOutGuard";

type AskPengeLivePageProps = {
  readonly configuredBaseUrl?: string;
  readonly fetchFn?: FetchLike;
  readonly navigate?: (url: string) => void;
};

type ClientResolution =
  | { readonly client: AskChatClient; readonly error: null }
  | { readonly client: null; readonly error: string };

export function AskPengeLivePage({
  configuredBaseUrl = import.meta.env.VITE_PENGE_CHAT_BASE_URL,
  fetchFn = fetch,
  navigate = (url) => window.location.assign(url),
}: AskPengeLivePageProps): React.JSX.Element {
  const resolution = useMemo<ClientResolution | null>(() => {
    if (configuredBaseUrl === undefined || configuredBaseUrl.trim() === "") {
      return null;
    }
    try {
      return {
        client: createAskChatClient(configuredBaseUrl, fetchFn),
        error: null,
      };
    } catch (error) {
      return {
        client: null,
        error:
          error instanceof AskChatClientError ? error.message : i18n.t("ask:live.configInvalid"),
      };
    }
  }, [configuredBaseUrl, fetchFn]);

  if (resolution === null) {
    return <AskPengePage />;
  }
  if (resolution.client === null) {
    return <AskPengePage serviceState="error" serviceError={resolution.error} />;
  }

  return <ConfiguredAskPengePage client={resolution.client} navigate={navigate} />;
}

function ConfiguredAskPengePage({
  client,
  navigate,
}: {
  readonly client: AskChatClient;
  readonly navigate: (url: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation("ask");
  // A failed sign-out keeps asking blocked until sign-out succeeds, so a status
  // refresh cannot re-enable asking for an account that is still linked. The
  // guard outlives a remount, such as the one a language switch causes.
  const guard = useSignOutGuard();
  const [status, setStatus] = useState<AskAuthStatus | null>(null);
  const [serviceState, setServiceState] = useState<"loading" | "ready" | "error">(() =>
    guard.failed ? "error" : "loading",
  );
  const [serviceError, setServiceError] = useState<string | null>(() =>
    guard.failed ? i18n.t("ask:live.signOutFailed") : null,
  );
  const [retrySignOut, setRetrySignOut] = useState(() => guard.failed);
  const statusRequestId = useRef(0);
  const mounted = useRef(false);

  const refreshStatus = useCallback(async (): Promise<void> => {
    const requestId = ++statusRequestId.current;
    if (!guard.failed) {
      setServiceState("loading");
      setServiceError(null);
    }
    try {
      const nextStatus = await client.getStatus();
      if (requestId !== statusRequestId.current) {
        return;
      }
      setStatus(nextStatus);
      if (!guard.failed) {
        setServiceState("ready");
      }
    } catch {
      if (requestId !== statusRequestId.current || guard.failed) {
        return;
      }
      setStatus(null);
      setServiceError(i18n.t("ask:live.unreachable"));
      setServiceState("error");
    }
  }, [client, guard]);

  const settleSignOut = useCallback(
    (signedOut: boolean): void => {
      if (!mounted.current) {
        return;
      }
      if (signedOut) {
        setRetrySignOut(false);
        void refreshStatus();
      } else {
        setRetrySignOut(true);
        setServiceError(i18n.t("ask:live.signOutFailed"));
        setServiceState("error");
      }
    },
    [refreshStatus],
  );

  useEffect(() => {
    mounted.current = true;
    if (guard.pending === null) {
      void refreshStatus();
    } else {
      // Remounted while signing out: follow the attempt that is already in flight.
      void guard.pending.then(settleSignOut);
    }
    return () => {
      mounted.current = false;
    };
  }, [guard, refreshStatus, settleSignOut]);

  const refreshStatusUnlessUnlinking = (): void => {
    if (guard.pending === null && !guard.failed) {
      void refreshStatus();
    }
  };

  const unlinkGitHub = (): void => {
    if (guard.pending !== null) {
      return;
    }
    statusRequestId.current += 1;
    setServiceState("loading");
    setServiceError(null);
    const attempt = client.unlinkGitHub().then(
      () => true,
      () => false,
    );
    guard.pending = attempt.then((signedOut) => {
      guard.failed = !signedOut;
      guard.pending = null;
      return signedOut;
    });
    void guard.pending.then(settleSignOut);
  };

  const isLocalAuth = status?.authMode === "local";

  return (
    <AskPengePage
      transport={client.transport}
      authMode={isLocalAuth ? "local" : "oauth"}
      authState={status?.github.state ?? "not-configured"}
      modelAvailable={status?.model.available ?? false}
      featureEnabled={status?.featureEnabled ?? false}
      serviceState={serviceState}
      serviceError={serviceError}
      onRetryStatus={retrySignOut ? unlinkGitHub : refreshStatusUnlessUnlinking}
      {...(retrySignOut ? { retryLabel: t("live.retrySignOut") } : {})}
      onAuthExpired={refreshStatusUnlessUnlinking}
      onModelUnavailable={refreshStatusUnlessUnlinking}
      onListConversations={client.listConversations}
      onLoadConversation={client.getConversation}
      onDeleteConversation={client.deleteConversation}
      {...(!isLocalAuth ? { onLinkGitHub: () => navigate(client.githubStartUrl) } : {})}
      {...(!isLocalAuth && (status?.github.state === "linked" || status?.github.state === "expired")
        ? { onUnlinkGitHub: unlinkGitHub }
        : {})}
    />
  );
}
