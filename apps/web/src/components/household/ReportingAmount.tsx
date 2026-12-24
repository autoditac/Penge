import Box from "@mui/material/Box";
import { useTranslation } from "react-i18next";

import { useDisplayCurrency } from "../../displayCurrency";
import { formatMoney, parseDecimal } from "../../money";

export type ReportCurrencyAmount =
  | {
      readonly complete: true;
      readonly amount: string;
      readonly knownSubtotal: string;
    }
  | {
      readonly complete: false;
      readonly amount: null;
      readonly knownSubtotal: string;
    };

type ReportingAmountProps = {
  readonly eur: ReportCurrencyAmount;
  readonly dkk: ReportCurrencyAmount;
};

/** A report amount in the display currency; incomplete FX shows as a labelled subtotal. */
export function ReportingAmount({ eur, dkk }: ReportingAmountProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const currency = useDisplayCurrency();
  const value = currency === "EUR" ? eur : dkk;
  const amount = value.complete ? value.amount : value.knownSubtotal;

  return (
    <Box component="span" sx={{ display: "block", fontVariantNumeric: "tabular-nums" }}>
      <Box component="strong" sx={{ fontWeight: 700, fontSize: "1rem" }}>
        {formatMoney(parseDecimal(amount), currency)}
      </Box>
      {!value.complete ? (
        <Box
          component="small"
          sx={{ display: "block", color: "text.secondary", fontSize: "0.75rem" }}
        >
          {t("amount.knownSubtotal", { currency })}
        </Box>
      ) : null}
    </Box>
  );
}
