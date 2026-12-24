/** Renewing an expired bank consent from its connection card (ADR-0064).
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Connection } from "../src/api/schemas";
import { NotificationsProvider } from "../src/components/Notifications";
import { i18n } from "../src/i18n";
import { needsRenewal, RenewConsentDialog } from "../src/pages/Connections";
import { renderWithTheme } from "./test-utils";

const NOW = new Date("2026-06-01T00:00:00Z");

function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    accounts: [{ name: "Checking", iban_masked: null, currency: "EUR", product: null }],
    aspsp_country: "DE",
    aspsp_name: "GLS Gemeinschaftsbank",
    created_at: "2026-01-01T09:00:00Z",
    data_role: "cash_account",
    entity_name: "Alex",
    id: "00000000-0000-0000-0000-000000000001",
    last_error: null,
    last_sync_at: null,
    last_sync_status: null,
    provider: "gls",
    status: "expired",
    updated_at: "2026-01-01T09:00:00Z",
    valid_until: "2026-05-01T09:00:00Z",
    ...overrides,
  };
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("needsRenewal", () => {
  it("flags unusable and soon-expiring consents only", () => {
    expect(needsRenewal(connection({ status: "expired" }), NOW)).toBe(true);
    expect(needsRenewal(connection({ status: "error" }), NOW)).toBe(true);
    expect(
      needsRenewal(connection({ status: "authorized", valid_until: "2026-06-20T00:00:00Z" }), NOW),
    ).toBe(true);
    expect(
      needsRenewal(connection({ status: "authorized", valid_until: "2026-09-01T00:00:00Z" }), NOW),
    ).toBe(false);
    expect(needsRenewal(connection({ status: "authorized", valid_until: null }), NOW)).toBe(false);
  });
});

describe("RenewConsentDialog", () => {
  it("renews the same connection and authorizes with the issued state", async () => {
    const renewed = connection({ status: "authorized", valid_until: "2026-11-28T09:00:00Z" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          connection_id: renewed.id,
          consent_url: "https://auth.example/renew",
          state: "renew-state",
          valid_until: "2026-11-28T09:00:00Z",
        }),
      )
      .mockResolvedValueOnce(jsonResponse(renewed));
    vi.stubGlobal("fetch", fetchMock);
    const onClose = vi.fn();
    const user = userEvent.setup();

    renderWithTheme(
      <QueryClientProvider client={new QueryClient()}>
        <NotificationsProvider>
          <RenewConsentDialog connection={connection()} onClose={onClose} />
        </NotificationsProvider>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Start consent" }));
    expect(await screen.findByRole("link", { name: /Open consent page/ })).toHaveAttribute(
      "href",
      "https://auth.example/renew",
    );
    await user.type(screen.getByRole("textbox", { name: "Code" }), " callback-code ");
    await user.click(screen.getByRole("button", { name: "Authorize" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [renewUrl, renewInit] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(renewUrl.pathname).toBe(`/connections/${renewed.id}/renew`);
    expect(renewInit.method).toBe("POST");
    const [authorizeUrl, authorizeInit] = fetchMock.mock.calls[1] as [URL, RequestInit];
    expect(authorizeUrl.pathname).toBe("/connections/authorize");
    expect(JSON.parse(String(authorizeInit.body))).toStrictEqual({
      code: "callback-code",
      state: "renew-state",
    });
    expect(await screen.findByText(/Renewed GLS Gemeinschaftsbank/)).toBeInTheDocument();
  });

  it("renders the renewal flow in German", async () => {
    await i18n.changeLanguage("de");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        jsonResponse({
          connection_id: connection().id,
          consent_url: "https://auth.example/renew",
          state: "renew-state",
          valid_until: "2026-11-28T09:00:00Z",
        }),
      ),
    );
    const user = userEvent.setup();

    renderWithTheme(
      <QueryClientProvider client={new QueryClient()}>
        <NotificationsProvider>
          <RenewConsentDialog connection={connection()} onClose={vi.fn()} />
        </NotificationsProvider>
      </QueryClientProvider>,
    );

    expect(
      screen.getByRole("dialog", { name: "Freigabe erneuern · GLS Gemeinschaftsbank" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Die Verbindung von Alex behält/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Freigabe starten" }));
    expect(await screen.findByRole("link", { name: /Freigabeseite öffnen/ })).toBeInTheDocument();
    expect(screen.getByText(/wird für dich ausgefüllt/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bestätigen" })).toBeDisabled();
  });
});
