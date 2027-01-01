/** The 8 interactive story slides for Penge Wrapped (ADR-0080). */

import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import type {
  WrappedAchievement,
  WrappedAnnualResponse,
  WrappedDkBenchmark,
  WrappedMoneyPair,
  WrappedWatchout,
} from "../api/wrappedSchemas";
import { displayIsoDate } from "../i18n/format";
import { currentLanguage } from "../i18n";
import type { Currency } from "../money";
import { CountUpNumber } from "./CountUpNumber";

export type SlideId =
  "hero" | "wealth" | "cashflow" | "dna" | "achievements" | "dk" | "watchouts" | "finale";

export const WRAPPED_SLIDES: readonly SlideId[] = [
  "hero",
  "wealth",
  "cashflow",
  "dna",
  "achievements",
  "dk",
  "watchouts",
  "finale",
];

function num(value: string | null | undefined): number {
  if (value === null || value === undefined) {
    return 0;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function optPairNum(pair: WrappedMoneyPair, currency: Currency): number | null {
  const raw = currency === "DKK" ? pair.dkk : pair.eur;
  if (raw === null) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function fmtOptMoney(value: number | null, currency: Currency, signed = false): string {
  return value === null ? "—" : fmtMoney(value, currency, signed);
}

function localeTag(): string {
  return currentLanguage() === "de" ? "de-DE" : "en-GB";
}

function fmtMoney(value: number, currency: Currency, signed = false): string {
  return new Intl.NumberFormat(localeTag(), {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
    signDisplay: signed ? "exceptZero" : "auto",
  }).format(value);
}

function fmtPct(value: number, signed = false): string {
  const formatted = new Intl.NumberFormat(localeTag(), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: signed ? "exceptZero" : "auto",
  }).format(value);
  return `${formatted} %`;
}

function fmtDecimal(value: number, digits = 1): string {
  return new Intl.NumberFormat(localeTag(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

const CONFETTI_SPECS = [
  { left: "6%", delay: "0s", color: "#6ee7b7", dx: "22px" },
  { left: "16%", delay: "0.7s", color: "#fde047", dx: "-18px" },
  { left: "27%", delay: "1.4s", color: "#38bdf8", dx: "28px" },
  { left: "39%", delay: "0.3s", color: "#f9a8d4", dx: "-22px" },
  { left: "52%", delay: "1.1s", color: "#fbbf24", dx: "16px" },
  { left: "64%", delay: "0.5s", color: "#34d399", dx: "-26px" },
  { left: "76%", delay: "1.7s", color: "#a5b4fc", dx: "20px" },
  { left: "88%", delay: "0.9s", color: "#fda4af", dx: "-14px" },
] as const;

type SlideProps = {
  readonly data: WrappedAnnualResponse;
  readonly currency: Currency;
};

/* ---- Slide 1: Net Worth Hero ---- */

function HeroSlide({ data, currency }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  const secondary: Currency = currency === "EUR" ? "DKK" : "EUR";
  const endVal = optPairNum(data.headline.end_net_worth, currency);
  const endSecondary = optPairNum(data.headline.end_net_worth, secondary);
  const deltaVal = optPairNum(data.headline.net_worth_delta, currency);
  const deltaPct =
    currency === "DKK"
      ? data.headline.net_worth_delta_dkk_pct
      : data.headline.net_worth_delta_eur_pct;
  const peakVal = optPairNum(data.headline.peak_net_worth, currency);

  const pts = data.headline.sparkline.filter((p) => (currency === "DKK" ? p.dkk : p.eur) !== null);
  const values = pts.map((p) => num(currency === "DKK" ? p.dkk : p.eur));
  const minV = values.length > 0 ? Math.min(...values) : 0;
  const maxV = values.length > 0 ? Math.max(...values) : 1;
  const span = Math.max(maxV - minV, 1);

  const width = 560;
  const height = 110;
  const pathD = pts
    .map((_p, idx) => {
      const x = pts.length <= 1 ? width / 2 : (idx / (pts.length - 1)) * width;
      const y = height - 12 - ((values[idx]! - minV) / span) * (height - 24);
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <Stack spacing={2.5}>
      <span className="wrappedKicker wrappedAnimUp" style={{ animationDelay: "40ms" }}>
        {t("slides.hero.kicker", { year: data.year })}
      </span>
      <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "120ms" }}>
        {t("slides.hero.title", { year: data.year })}
      </h2>
      <Box className="wrappedAnimPop" sx={{ animationDelay: "220ms" }}>
        {endVal !== null ? (
          <CountUpNumber
            target={endVal}
            format={(v) => fmtMoney(v, currency)}
            className="wrappedHeroNumber"
          />
        ) : (
          <span className="wrappedHeroNumber">—</span>
        )}
        <Typography sx={{ opacity: 0.72, mt: 0.5, fontSize: "1.05rem" }}>
          {fmtOptMoney(endSecondary, secondary)}
        </Typography>
      </Box>

      <Stack
        direction="row"
        sx={{ flexWrap: "wrap", gap: 1.25 }}
        className="wrappedAnimUp"
        style={{ animationDelay: "340ms" }}
      >
        <Chip
          label={t("slides.hero.deltaLine", {
            delta: fmtOptMoney(deltaVal, currency, true),
            pct: deltaPct !== null ? fmtPct(num(deltaPct), true) : "—",
            startDate: data.headline.start_date ? displayIsoDate(data.headline.start_date) : "—",
          })}
          sx={{
            bgcolor: (deltaVal ?? 0) >= 0 ? "rgba(94, 234, 212, 0.18)" : "rgba(255, 117, 137, 0.2)",
            color: (deltaVal ?? 0) >= 0 ? "#5eead4" : "#fda4af",
            fontWeight: 600,
            fontSize: "0.9rem",
            height: 34,
          }}
        />
        {data.headline.peak_date && peakVal !== null ? (
          <Chip
            label={t("slides.hero.peakLine", {
              peak: fmtMoney(peakVal, currency),
              peakDate: displayIsoDate(data.headline.peak_date),
            })}
            sx={{
              bgcolor: "rgba(255, 255, 255, 0.1)",
              color: "#f7f7f5",
              fontSize: "0.85rem",
              height: 34,
            }}
          />
        ) : null}
      </Stack>

      {pts.length >= 2 ? (
        <Box className="wrappedCardGlass wrappedAnimUp" sx={{ animationDelay: "440ms", py: 1.5 }}>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            width="100%"
            height="100"
            role="img"
            aria-label={t("slides.hero.kicker", { year: data.year })}
          >
            <path
              d={pathD}
              fill="none"
              stroke="var(--wrapped-accent)"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="wrappedSparklinePath"
            />
          </svg>
        </Box>
      ) : null}

      <Typography
        className="wrappedAnimUp"
        sx={{ opacity: 0.65, fontSize: "0.82rem", animationDelay: "520ms" }}
      >
        {t("slides.hero.coverageLine", {
          days: data.coverage_days,
          txCount: data.transaction_count,
          classifiedPct:
            data.classified_volume_pct !== null
              ? fmtDecimal(num(data.classified_volume_pct), 1)
              : "—",
        })}
      </Typography>
    </Stack>
  );
}

/* ---- Slide 2: Wealth Engine ---- */

function WealthEngineSlide({ data, currency }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  const w = data.wealth_engine;
  const contrib = optPairNum(w.net_contributions, currency);
  const gain = optPairNum(w.market_gain, currency);
  const twr = currency === "DKK" ? w.twr_dkk_pct : w.twr_eur_pct;
  const investedTwr = currency === "DKK" ? w.invested_twr_dkk_pct : w.invested_twr_eur_pct;
  const totalAbs = Math.max(Math.abs(contrib ?? 0) + Math.abs(gain ?? 0), 1);
  const contribWidth = contrib !== null ? Math.round((Math.abs(contrib) / totalAbs) * 100) : 0;
  const gainWidth = gain !== null ? Math.round((Math.abs(gain) / totalAbs) * 100) : 0;

  return (
    <Stack spacing={2.25}>
      <span className="wrappedKicker wrappedAnimUp">{t("slides.wealthEngine.kicker")}</span>
      <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "80ms" }}>
        {t("slides.wealthEngine.title")}
      </h2>

      <Box
        sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}
        className="wrappedAnimPop"
        style={{ animationDelay: "160ms" }}
      >
        <Box className="wrappedCardGlass">
          <Typography sx={{ opacity: 0.72, fontSize: "0.82rem" }}>
            {t("slides.wealthEngine.contributions")}
          </Typography>
          <Typography
            sx={{ fontSize: "1.9rem", fontWeight: 700, fontFamily: "var(--font-display)" }}
          >
            {contrib !== null ? (
              <CountUpNumber target={contrib} format={(v) => fmtMoney(v, currency, true)} />
            ) : (
              "—"
            )}
          </Typography>
          <Box sx={{ mt: 1, height: 8, borderRadius: 4, bgcolor: "rgba(255,255,255,0.12)" }}>
            <Box
              className="wrappedBarFill"
              sx={{
                width: `${contribWidth}%`,
                height: "100%",
                borderRadius: 4,
                bgcolor: "#38bdf8",
                animationDelay: "280ms",
              }}
            />
          </Box>
        </Box>

        <Box className="wrappedCardGlass">
          <Typography sx={{ opacity: 0.72, fontSize: "0.82rem" }}>
            {t("slides.wealthEngine.marketGain")}
          </Typography>
          <Typography
            sx={{
              fontSize: "1.9rem",
              fontWeight: 700,
              fontFamily: "var(--font-display)",
              color: (gain ?? 0) >= 0 ? "#fbbf24" : "#fda4af",
            }}
          >
            {gain !== null ? (
              <CountUpNumber target={gain} format={(v) => fmtMoney(v, currency, true)} />
            ) : (
              "—"
            )}
          </Typography>
          <Box sx={{ mt: 1, height: 8, borderRadius: 4, bgcolor: "rgba(255,255,255,0.12)" }}>
            <Box
              className="wrappedBarFill"
              sx={{
                width: `${gainWidth}%`,
                height: "100%",
                borderRadius: 4,
                bgcolor: "#fbbf24",
                animationDelay: "360ms",
              }}
            />
          </Box>
        </Box>
      </Box>

      <Stack
        direction="row"
        sx={{ flexWrap: "wrap", gap: 1 }}
        className="wrappedAnimUp"
        style={{ animationDelay: "300ms" }}
      >
        {investedTwr !== null ? (
          <Chip
            label={t("slides.wealthEngine.investedTwrBadge", {
              pct: fmtPct(num(investedTwr), true),
            })}
            sx={{ bgcolor: "rgba(251, 191, 36, 0.22)", color: "#fde68a", fontWeight: 700 }}
          />
        ) : null}
        {twr !== null ? (
          <Chip
            label={t("slides.wealthEngine.twrBadge", { pct: fmtPct(num(twr), true) })}
            sx={{
              bgcolor:
                investedTwr !== null ? "rgba(255, 255, 255, 0.12)" : "rgba(251, 191, 36, 0.2)",
              color: investedTwr !== null ? "#f7f7f5" : "#fde68a",
              fontWeight: 600,
            }}
          />
        ) : null}
        {w.market_months_of_spending !== null ? (
          <Typography sx={{ fontSize: "0.95rem", color: "#fef3c7", alignSelf: "center" }}>
            {t("slides.wealthEngine.marketMonthsHighlight", {
              months: fmtDecimal(num(w.market_months_of_spending), 1),
            })}
          </Typography>
        ) : null}
      </Stack>

      {w.best_account !== null ? (
        <Box className="wrappedCardGlass wrappedAnimUp" sx={{ animationDelay: "400ms" }}>
          <Typography sx={{ fontSize: "0.78rem", textTransform: "uppercase", opacity: 0.7 }}>
            {t("slides.wealthEngine.bestAccountLabel", { year: data.year })}
          </Typography>
          <Typography sx={{ fontSize: "1.2rem", fontWeight: 700, mt: 0.25 }}>
            {w.best_account.name}
          </Typography>
          <Typography sx={{ opacity: 0.82, fontSize: "0.9rem" }}>
            {t("slides.wealthEngine.bestAccountTwr", {
              pct: fmtPct(
                num(
                  currency === "DKK"
                    ? (w.best_account.twr_dkk_pct ?? w.best_account.twr_eur_pct)
                    : w.best_account.twr_eur_pct,
                ),
                true,
              ),
              value: fmtOptMoney(optPairNum(w.best_account.end_value, currency), currency),
            })}
          </Typography>
        </Box>
      ) : null}

      {w.asset_classes.length > 0 ? (
        <Box className="wrappedAnimUp" sx={{ animationDelay: "480ms" }}>
          <Typography sx={{ fontSize: "0.8rem", opacity: 0.72, mb: 0.75 }}>
            {t("slides.wealthEngine.assetMixTitle")}
          </Typography>
          <Stack spacing={0.75}>
            {w.asset_classes.map((slice, idx) => (
              <Box key={slice.asset_class} sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                <Typography sx={{ width: 120, fontSize: "0.85rem", opacity: 0.9 }}>
                  {t(`assetClasses.${slice.asset_class}`, { defaultValue: slice.asset_class })}
                </Typography>
                <Box
                  sx={{ flex: 1, height: 8, borderRadius: 4, bgcolor: "rgba(255,255,255,0.12)" }}
                >
                  <Box
                    className="wrappedBarFill"
                    sx={{
                      width: `${Math.min(100, Math.max(2, num(slice.share_pct)))}%`,
                      height: "100%",
                      borderRadius: 4,
                      bgcolor:
                        idx === 0
                          ? "#fbbf24"
                          : idx === 1
                            ? "#34d399"
                            : idx === 2
                              ? "#60a5fa"
                              : "#cbd5e1",
                      animationDelay: `${500 + idx * 80}ms`,
                    }}
                  />
                </Box>
                <Typography
                  sx={{ width: 52, textAlign: "right", fontSize: "0.82rem", opacity: 0.85 }}
                >
                  {fmtPct(num(slice.share_pct))}
                </Typography>
              </Box>
            ))}
          </Stack>
        </Box>
      ) : null}
    </Stack>
  );
}

/* ---- Slide 3: Cashflow & Savings Engine ---- */

function CashflowSlide({ data, currency }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  const cf = data.cashflow;
  const months = t("months", { returnObjects: true }) as readonly string[];
  const savingsRate = cf.savings_rate_pct !== null ? num(cf.savings_rate_pct) : null;
  const incomeVal = optPairNum(cf.total_income, currency);
  const spendingVal = optPairNum(cf.net_spending, currency);
  const surplusVal = optPairNum(cf.surplus, currency);
  const avgMonthVal = optPairNum(cf.avg_monthly_spending, currency);
  const maxMonthSpend = Math.max(
    ...cf.monthly.map((m) => Math.max(0, optPairNum(m.spending, currency) ?? 0)),
    1,
  );

  return (
    <Stack spacing={2.25}>
      <span className="wrappedKicker wrappedAnimUp">{t("slides.cashflow.kicker")}</span>
      <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "80ms" }}>
        {savingsRate !== null
          ? t("slides.cashflow.title", { pct: fmtPct(savingsRate) })
          : t("slides.cashflow.titleNoRate", { year: data.year })}
      </h2>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" },
          gap: 1.25,
        }}
        className="wrappedAnimPop"
        style={{ animationDelay: "180ms" }}
      >
        <Box className="wrappedCardGlass">
          <Typography sx={{ opacity: 0.72, fontSize: "0.8rem" }}>
            {t("slides.cashflow.income")}
          </Typography>
          <Typography sx={{ fontSize: "1.45rem", fontWeight: 700, color: "#6ee7b7" }}>
            {incomeVal !== null ? (
              <CountUpNumber target={incomeVal} format={(v) => fmtMoney(v, currency)} />
            ) : (
              "—"
            )}
          </Typography>
        </Box>
        <Box className="wrappedCardGlass">
          <Typography sx={{ opacity: 0.72, fontSize: "0.8rem" }}>
            {t("slides.cashflow.spending")}
          </Typography>
          <Typography sx={{ fontSize: "1.45rem", fontWeight: 700 }}>
            {spendingVal !== null ? (
              <CountUpNumber target={spendingVal} format={(v) => fmtMoney(v, currency)} />
            ) : (
              "—"
            )}
          </Typography>
          <Typography sx={{ opacity: 0.68, fontSize: "0.78rem" }}>
            {t("slides.cashflow.avgMonthly", {
              amount: fmtOptMoney(avgMonthVal, currency),
            })}
          </Typography>
        </Box>
        <Box className="wrappedCardGlass">
          <Typography sx={{ opacity: 0.72, fontSize: "0.8rem" }}>
            {t("slides.cashflow.surplus")}
          </Typography>
          <Typography sx={{ fontSize: "1.45rem", fontWeight: 700, color: "#93c5fd" }}>
            {surplusVal !== null ? (
              <CountUpNumber target={surplusVal} format={(v) => fmtMoney(v, currency, true)} />
            ) : (
              "—"
            )}
          </Typography>
        </Box>
      </Box>

      <Box className="wrappedCardGlass wrappedAnimUp" sx={{ animationDelay: "320ms" }}>
        <Typography sx={{ fontSize: "0.8rem", opacity: 0.74, mb: 1.25 }}>
          {t("slides.cashflow.monthlyTitle")}
        </Typography>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(12, 1fr)",
            gap: { xs: 0.5, sm: 1 },
            alignItems: "end",
            height: 112,
          }}
        >
          {cf.monthly.map((m, idx) => {
            const rawVal = optPairNum(m.spending, currency);
            const val = Math.max(0, rawVal ?? 0);
            const hPct = rawVal === null ? 6 : Math.max(6, Math.round((val / maxMonthSpend) * 100));
            const isPeak = cf.peak_spending_month?.month === m.month;
            const isLean = cf.leanest_spending_month?.month === m.month;
            return (
              <Box
                key={m.month}
                sx={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  height: "100%",
                  justifyContent: "flex-end",
                  gap: 0.5,
                }}
              >
                <Box
                  className="wrappedColFill"
                  title={`${months[m.month - 1] ?? m.month}: ${fmtOptMoney(rawVal, currency)}`}
                  sx={{
                    width: "100%",
                    height: `${hPct}%`,
                    borderRadius: "6px 6px 2px 2px",
                    bgcolor: isPeak ? "#fda4af" : isLean ? "#6ee7b7" : "rgba(147, 197, 253, 0.72)",
                    opacity: rawVal === null ? 0.3 : 1,
                    animationDelay: `${360 + idx * 45}ms`,
                  }}
                />
                <Typography sx={{ fontSize: "0.7rem", opacity: 0.75 }}>
                  {months[m.month - 1] ?? m.month}
                </Typography>
              </Box>
            );
          })}
        </Box>
      </Box>

      <Stack
        direction="row"
        sx={{ flexWrap: "wrap", gap: 1.25 }}
        className="wrappedAnimUp"
        style={{ animationDelay: "460ms" }}
      >
        {cf.peak_spending_month ? (
          <Chip
            label={t("slides.cashflow.peakMonth", {
              month: months[cf.peak_spending_month.month - 1] ?? cf.peak_spending_month.month,
              amount: fmtOptMoney(optPairNum(cf.peak_spending_month.spending, currency), currency),
            })}
            sx={{ bgcolor: "rgba(253, 164, 175, 0.18)", color: "#fecdd3" }}
          />
        ) : null}
        {cf.leanest_spending_month ? (
          <Chip
            label={t("slides.cashflow.leanestMonth", {
              month: months[cf.leanest_spending_month.month - 1] ?? cf.leanest_spending_month.month,
              amount: fmtOptMoney(
                optPairNum(cf.leanest_spending_month.spending, currency),
                currency,
              ),
            })}
            sx={{ bgcolor: "rgba(110, 231, 183, 0.18)", color: "#a7f3d0" }}
          />
        ) : null}
      </Stack>
    </Stack>
  );
}

/* ---- Slide 4: Spending DNA ---- */

function SpendingDnaSlide({ data, currency }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  const dna = data.spending_dna;
  const weekdays = t("weekdays", { returnObjects: true }) as readonly string[];
  const maxShare = Math.max(...dna.top_categories.map((c) => num(c.share_pct)), 1);

  return (
    <Stack spacing={2}>
      <span className="wrappedKicker wrappedAnimUp">{t("slides.spendingDna.kicker")}</span>
      <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "80ms" }}>
        {t("slides.spendingDna.title")}
      </h2>

      <Box className="wrappedCardGlass wrappedAnimUp" sx={{ animationDelay: "160ms" }}>
        <Typography sx={{ fontSize: "0.8rem", opacity: 0.72, mb: 1 }}>
          {t("slides.spendingDna.topCategories")}
        </Typography>
        <Stack spacing={1}>
          {dna.top_categories.map((cat, idx) => (
            <Box key={cat.category_id}>
              <Box
                sx={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "0.88rem",
                  mb: 0.35,
                }}
              >
                <Typography sx={{ fontWeight: 600, fontSize: "0.88rem" }}>
                  {idx + 1}. {cat.name}
                </Typography>
                <Typography sx={{ fontSize: "0.85rem", opacity: 0.9 }}>
                  {fmtOptMoney(optPairNum(cat.amount, currency), currency)} ·{" "}
                  {cat.share_pct !== null ? fmtPct(num(cat.share_pct)) : "—"}
                </Typography>
              </Box>
              <Box sx={{ height: 7, borderRadius: 4, bgcolor: "rgba(255,255,255,0.12)" }}>
                <Box
                  className="wrappedBarFill"
                  sx={{
                    width: `${Math.max(4, Math.round((num(cat.share_pct) / maxShare) * 100))}%`,
                    height: "100%",
                    borderRadius: 4,
                    bgcolor: idx === 0 ? "#fda4af" : idx === 1 ? "#f9a8d4" : "#f472b6",
                    animationDelay: `${240 + idx * 70}ms`,
                  }}
                />
              </Box>
            </Box>
          ))}
        </Stack>
      </Box>

      <Box
        sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.25 }}
        className="wrappedAnimPop"
        style={{ animationDelay: "380ms" }}
      >
        {dna.most_frequent_category ? (
          <Box className="wrappedCardGlass">
            <Typography sx={{ fontSize: "0.75rem", opacity: 0.7, textTransform: "uppercase" }}>
              {t("slides.spendingDna.mostFrequentLabel")}
            </Typography>
            <Typography sx={{ fontWeight: 600, mt: 0.35 }}>
              {t("slides.spendingDna.mostFrequentBody", {
                name: dna.most_frequent_category.name,
                count: dna.most_frequent_category.tx_count,
                perWeek: fmtDecimal(dna.most_frequent_category.tx_count / 52, 1),
              })}
            </Typography>
          </Box>
        ) : null}

        {dna.most_visited_merchant ? (
          <Box className="wrappedCardGlass">
            <Typography sx={{ fontSize: "0.75rem", opacity: 0.7, textTransform: "uppercase" }}>
              {t("slides.spendingDna.mostVisitedLabel")}
            </Typography>
            <Typography sx={{ fontWeight: 600, mt: 0.35 }}>
              {t("slides.spendingDna.mostVisitedBody", {
                label: dna.most_visited_merchant.label,
                count: dna.most_visited_merchant.tx_count,
                amount: fmtOptMoney(
                  optPairNum(dna.most_visited_merchant.amount, currency),
                  currency,
                ),
              })}
            </Typography>
          </Box>
        ) : null}

        {dna.biggest_spending_day ? (
          <Box className="wrappedCardGlass">
            <Typography sx={{ fontSize: "0.75rem", opacity: 0.7, textTransform: "uppercase" }}>
              {t("slides.spendingDna.biggestDayLabel")}
            </Typography>
            <Typography sx={{ fontWeight: 600, mt: 0.35 }}>
              {t("slides.spendingDna.biggestDayBody", {
                date: displayIsoDate(dna.biggest_spending_day.day),
                amount: fmtOptMoney(
                  optPairNum(dna.biggest_spending_day.amount, currency),
                  currency,
                ),
                label: dna.biggest_spending_day.top_label ?? "—",
              })}
            </Typography>
          </Box>
        ) : null}

        {dna.busiest_weekday !== null ? (
          <Box className="wrappedCardGlass">
            <Typography sx={{ fontSize: "0.75rem", opacity: 0.7, textTransform: "uppercase" }}>
              {t("slides.spendingDna.busiestWeekdayLabel")}
            </Typography>
            <Typography sx={{ fontWeight: 600, mt: 0.35 }}>
              {t("slides.spendingDna.busiestWeekdayBody", {
                weekday: weekdays[dna.busiest_weekday] ?? "",
                count: dna.busiest_weekday_tx_count,
              })}
            </Typography>
            {dna.eur_spending_share_pct !== null && dna.dkk_spending_share_pct !== null ? (
              <Typography sx={{ fontSize: "0.8rem", opacity: 0.75, mt: 0.5 }}>
                {t("slides.spendingDna.currencyMixBody", {
                  eur: fmtDecimal(num(dna.eur_spending_share_pct), 0),
                  dkk: fmtDecimal(num(dna.dkk_spending_share_pct), 0),
                })}
              </Typography>
            ) : null}
          </Box>
        ) : null}
      </Box>
    </Stack>
  );
}

/* ---- Slide 5: Achievements ---- */

function formatAchievementValue(item: WrappedAchievement): string {
  const v = num(item.value);
  if (item.unit === "eur") {
    return fmtMoney(v, "EUR");
  }
  if (item.unit === "dkk") {
    return fmtMoney(v, "DKK");
  }
  return fmtDecimal(v, 1);
}

function AchievementsSlide({ data }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  return (
    <>
      <div className="wrappedConfettiLayer" aria-hidden="true">
        {CONFETTI_SPECS.map((c, idx) => (
          <span
            key={idx}
            className="wrappedConfettiPiece"
            style={
              {
                left: c.left,
                animationDelay: c.delay,
                backgroundColor: c.color,
                "--confetti-dx": c.dx,
              } as React.CSSProperties
            }
          />
        ))}
      </div>
      <Stack spacing={2.25}>
        <span className="wrappedKicker wrappedAnimUp">{t("slides.achievements.kicker")}</span>
        <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "80ms" }}>
          {t("slides.achievements.title", { year: data.year })}
        </h2>

        {data.achievements.length === 0 ? (
          <Typography sx={{ opacity: 0.8 }}>{t("slides.achievements.empty")}</Typography>
        ) : (
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
              gap: 1.35,
            }}
          >
            {data.achievements.map((item, idx) => (
              <Box
                key={item.code}
                className="wrappedCardGlass wrappedAnimPop"
                sx={{
                  animationDelay: `${160 + idx * 90}ms`,
                  borderColor: "rgba(110, 231, 183, 0.35)",
                }}
              >
                <Typography sx={{ fontWeight: 700, fontSize: "1.05rem", color: "#6ee7b7" }}>
                  {t(`slides.achievements.items.${item.code}.title`)}
                </Typography>
                <Typography sx={{ fontSize: "0.9rem", opacity: 0.9, mt: 0.5 }}>
                  {t(
                    item.code === "double_digit_twr" &&
                      data.wealth_engine.invested_twr_eur_pct === null
                      ? "slides.achievements.items.double_digit_twr.bodyFallback"
                      : `slides.achievements.items.${item.code}.body`,
                    {
                      value: formatAchievementValue(item),
                      year: data.year,
                    },
                  )}
                </Typography>
              </Box>
            ))}
          </Box>
        )}
      </Stack>
    </>
  );
}

/* ---- Slide 6: Denmark Benchmarks ---- */

function formatBenchmarkValue(value: number, unit: WrappedDkBenchmark["unit"]): string {
  return unit === "dkk" ? fmtMoney(value, "DKK") : fmtPct(value);
}

function DkBenchmarksSlide({ data }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  return (
    <Stack spacing={1.4}>
      <span className="wrappedKicker wrappedAnimUp">{t("slides.dkBenchmarks.kicker")}</span>
      <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "80ms" }}>
        {t("slides.dkBenchmarks.title")}
      </h2>
      <Typography sx={{ opacity: 0.78, fontSize: "0.88rem" }} className="wrappedAnimUp">
        {t("slides.dkBenchmarks.subtitle")}
      </Typography>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
          gap: 1,
        }}
      >
        {data.dk_benchmarks.map((b, idx) => {
          const hhVal = num(b.household_value);
          const dkVal = num(b.benchmark_value);
          const maxV = Math.max(hhVal, dkVal, 1);
          const hhPct = Math.max(4, Math.round((hhVal / maxV) * 100));
          const dkPct = Math.max(4, Math.round((dkVal / maxV) * 100));
          const deltaVal = num(b.delta);
          const isPositive =
            b.direction === "higher_is_better"
              ? deltaVal >= 0
              : b.direction === "lower_is_better"
                ? deltaVal <= 0
                : true;
          const badgeText =
            b.unit === "dkk" && b.ratio !== null
              ? t("slides.dkBenchmarks.ratioBadge", { ratio: fmtDecimal(num(b.ratio), 1) })
              : t("slides.dkBenchmarks.deltaPts", {
                  delta: `${deltaVal >= 0 ? "+" : ""}${fmtDecimal(deltaVal, 1)}`,
                });
          const labelText = t(`slides.dkBenchmarks.items.${b.id}.label`);
          const detailText = `${t(`slides.dkBenchmarks.items.${b.id}.note`)} · ${t(
            "slides.dkBenchmarks.sourceNote",
            {
              source: b.source_table,
              year: b.reference_year,
            },
          )}`;

          return (
            <Tooltip
              key={b.id}
              title={detailText}
              arrow
              placement="top"
              enterTouchDelay={0}
              leaveTouchDelay={3500}
            >
              <Box
                className="wrappedCardGlass wrappedAnimUp"
                sx={{
                  animationDelay: `${150 + idx * 60}ms`,
                  px: 1.35,
                  py: 0.9,
                  cursor: "default",
                }}
              >
                <Box
                  sx={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 0.75,
                  }}
                >
                  <Box
                    sx={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 0.5,
                      minWidth: 0,
                    }}
                  >
                    <Typography
                      sx={{
                        fontWeight: 600,
                        fontSize: "0.86rem",
                        lineHeight: 1.25,
                      }}
                    >
                      {labelText}
                    </Typography>
                    <Box
                      component="button"
                      type="button"
                      aria-label={`${labelText}: ${detailText}`}
                      sx={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 16,
                        height: 16,
                        p: 0,
                        border: "1px solid rgba(255,255,255,0.28)",
                        borderRadius: "50%",
                        bgcolor: "transparent",
                        color: "rgba(255,255,255,0.68)",
                        fontSize: "0.65rem",
                        fontWeight: 700,
                        lineHeight: 1,
                        cursor: "help",
                        flexShrink: 0,
                        "&:hover, &:focus-visible": {
                          color: "#ffffff",
                          borderColor: "rgba(255,255,255,0.65)",
                          outline: "none",
                        },
                      }}
                    >
                      i
                    </Box>
                  </Box>
                  <Chip
                    size="small"
                    label={badgeText}
                    sx={{
                      height: 22,
                      bgcolor: isPositive
                        ? "rgba(110, 231, 183, 0.2)"
                        : "rgba(253, 186, 116, 0.22)",
                      color: isPositive ? "#6ee7b7" : "#fed7aa",
                      fontWeight: 700,
                      fontSize: "0.72rem",
                      flexShrink: 0,
                    }}
                  />
                </Box>

                <Stack spacing={0.35} sx={{ mt: 0.65 }}>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                    <Typography sx={{ width: 76, fontSize: "0.73rem", opacity: 0.85 }}>
                      {t("slides.dkBenchmarks.youLabel")}
                    </Typography>
                    <Box
                      sx={{
                        flex: 1,
                        height: 6,
                        borderRadius: 3,
                        bgcolor: "rgba(255,255,255,0.12)",
                      }}
                    >
                      <Box
                        className="wrappedBarFill"
                        sx={{
                          width: `${hhPct}%`,
                          height: "100%",
                          borderRadius: 3,
                          bgcolor: isPositive ? "#6ee7b7" : "#fb923c",
                          animationDelay: `${220 + idx * 60}ms`,
                        }}
                      />
                    </Box>
                    <Typography
                      sx={{
                        width: 90,
                        textAlign: "right",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {formatBenchmarkValue(hhVal, b.unit)}
                    </Typography>
                  </Box>

                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                    <Typography sx={{ width: 76, fontSize: "0.73rem", opacity: 0.65 }}>
                      {t("slides.dkBenchmarks.dkLabel")}
                    </Typography>
                    <Box
                      sx={{
                        flex: 1,
                        height: 6,
                        borderRadius: 3,
                        bgcolor: "rgba(255,255,255,0.08)",
                      }}
                    >
                      <Box
                        className="wrappedBarFill"
                        sx={{
                          width: `${dkPct}%`,
                          height: "100%",
                          borderRadius: 3,
                          bgcolor: "rgba(255,255,255,0.42)",
                          animationDelay: `${260 + idx * 60}ms`,
                        }}
                      />
                    </Box>
                    <Typography
                      sx={{
                        width: 90,
                        textAlign: "right",
                        fontSize: "0.78rem",
                        opacity: 0.72,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {formatBenchmarkValue(dkVal, b.unit)}
                    </Typography>
                  </Box>
                </Stack>
              </Box>
            </Tooltip>
          );
        })}
      </Box>
    </Stack>
  );
}

/* ---- Slide 7: Watchouts (Candid Check-in) ---- */

function watchoutBadgeColor(severity: WrappedWatchout["severity"]): { bg: string; fg: string } {
  if (severity === "high") {
    return { bg: "rgba(255, 117, 137, 0.24)", fg: "#fecdd3" };
  }
  if (severity === "medium") {
    return { bg: "rgba(251, 191, 36, 0.22)", fg: "#fde68a" };
  }
  return { bg: "rgba(147, 197, 253, 0.2)", fg: "#bfdbfe" };
}

function WatchoutsSlide({ data, currency }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  return (
    <Stack spacing={2}>
      <span className="wrappedKicker wrappedAnimUp">{t("slides.watchouts.kicker")}</span>
      <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "80ms" }}>
        {t("slides.watchouts.title")}
      </h2>
      <Typography sx={{ opacity: 0.78, fontSize: "0.9rem" }} className="wrappedAnimUp">
        {t("slides.watchouts.subtitle", { nextYear: data.year + 1 })}
      </Typography>

      {data.watchouts.length === 0 ? (
        <Box className="wrappedCardGlass">
          <Typography>{t("slides.watchouts.allClear", { year: data.year })}</Typography>
        </Box>
      ) : (
        <Stack spacing={1.25}>
          {data.watchouts.map((item, idx) => {
            const colors = watchoutBadgeColor(item.severity);
            return (
              <Box
                key={item.code}
                className="wrappedCardGlass wrappedAnimUp"
                sx={{
                  animationDelay: `${160 + idx * 80}ms`,
                  borderColor:
                    item.severity === "high"
                      ? "rgba(255, 117, 137, 0.38)"
                      : "rgba(253, 186, 116, 0.28)",
                }}
              >
                <Box
                  sx={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 1,
                  }}
                >
                  <Typography sx={{ fontWeight: 700, fontSize: "1rem" }}>
                    {t(`slides.watchouts.items.${item.code}.title`)}
                  </Typography>
                  <Chip
                    size="small"
                    label={t(`slides.watchouts.severity.${item.severity}`)}
                    sx={{
                      bgcolor: colors.bg,
                      color: colors.fg,
                      fontWeight: 700,
                      fontSize: "0.74rem",
                    }}
                  />
                </Box>
                <Typography sx={{ fontSize: "0.88rem", opacity: 0.88, mt: 0.5 }}>
                  {t(`slides.watchouts.items.${item.code}.body`, {
                    amount: item.amount
                      ? fmtOptMoney(optPairNum(item.amount, currency), currency)
                      : "—",
                    share: item.share_pct !== null ? fmtDecimal(num(item.share_pct), 1) : "—",
                    count: item.count ?? 0,
                    months: item.months !== null ? fmtDecimal(num(item.months), 1) : "—",
                    label: item.label ?? "",
                    year: data.year,
                  })}
                </Typography>
              </Box>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}

/* ---- Slide 8: Finale Poster ---- */

function FinaleSlide({ data, currency }: SlideProps): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  const twr = currency === "DKK" ? data.wealth_engine.twr_dkk_pct : data.wealth_engine.twr_eur_pct;
  const investedTwr =
    currency === "DKK"
      ? data.wealth_engine.invested_twr_dkk_pct
      : data.wealth_engine.invested_twr_eur_pct;
  const primaryTwr = investedTwr ?? twr;
  return (
    <Stack spacing={2.5}>
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          flexWrap: "wrap",
          gap: 1,
        }}
      >
        <span className="wrappedKicker wrappedAnimUp">
          {t("slides.finale.kicker", { year: data.year })}
        </span>
        <span
          style={{
            fontFamily: '"Chomsky", var(--font-display)',
            fontSize: "1.65rem",
            opacity: 0.88,
          }}
        >
          The Penge
        </span>
      </Box>

      <h2 className="wrappedHeadline wrappedAnimUp" style={{ animationDelay: "80ms" }}>
        {t("slides.finale.title", { year: data.year })}
      </h2>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr 1fr", md: "repeat(4, 1fr)" },
          gap: 1.25,
        }}
        className="wrappedAnimPop"
        style={{ animationDelay: "160ms" }}
      >
        <Box className="wrappedCardGlass">
          <Typography sx={{ fontSize: "0.75rem", opacity: 0.7 }}>
            {t("slides.finale.netWorth", { year: data.year })}
          </Typography>
          <Typography
            sx={{ fontSize: "1.35rem", fontWeight: 700, fontFamily: "var(--font-display)" }}
          >
            {fmtOptMoney(optPairNum(data.headline.end_net_worth, currency), currency)}
          </Typography>
        </Box>
        <Box className="wrappedCardGlass">
          <Typography sx={{ fontSize: "0.75rem", opacity: 0.7 }}>
            {t("slides.finale.delta")}
          </Typography>
          <Typography sx={{ fontSize: "1.35rem", fontWeight: 700, color: "#6ee7b7" }}>
            {fmtOptMoney(optPairNum(data.headline.net_worth_delta, currency), currency, true)}
          </Typography>
        </Box>
        <Box className="wrappedCardGlass">
          <Typography sx={{ fontSize: "0.75rem", opacity: 0.7 }}>
            {investedTwr !== null ? t("slides.finale.investedTwr") : t("slides.finale.twr")}
          </Typography>
          <Typography sx={{ fontSize: "1.35rem", fontWeight: 700, color: "#fde68a" }}>
            {primaryTwr !== null ? fmtPct(num(primaryTwr), true) : "—"}
          </Typography>
          {investedTwr !== null && twr !== null ? (
            <Typography sx={{ fontSize: "0.72rem", opacity: 0.68 }}>
              {t("slides.finale.netWorthTwrSub", { pct: fmtPct(num(twr), true) })}
            </Typography>
          ) : null}
        </Box>
        <Box className="wrappedCardGlass">
          <Typography sx={{ fontSize: "0.75rem", opacity: 0.7 }}>
            {t("slides.finale.savingsRate")}
          </Typography>
          <Typography sx={{ fontSize: "1.35rem", fontWeight: 700, color: "#93c5fd" }}>
            {data.cashflow.savings_rate_pct !== null
              ? fmtPct(num(data.cashflow.savings_rate_pct))
              : "—"}
          </Typography>
        </Box>
      </Box>

      {data.spending_dna.top_categories.length > 0 ? (
        <Box className="wrappedCardGlass wrappedAnimUp" sx={{ animationDelay: "280ms" }}>
          <Typography sx={{ fontSize: "0.78rem", opacity: 0.7, mb: 0.75 }}>
            {t("slides.finale.topThree")}
          </Typography>
          <Stack direction="row" sx={{ flexWrap: "wrap", gap: 1 }}>
            {data.spending_dna.top_categories.slice(0, 3).map((cat, idx) => (
              <Chip
                key={cat.category_id}
                label={`${idx + 1}. ${cat.name} · ${fmtOptMoney(optPairNum(cat.amount, currency), currency)}`}
                sx={{ bgcolor: "rgba(255,255,255,0.12)", color: "#ffffff", fontWeight: 600 }}
              />
            ))}
          </Stack>
        </Box>
      ) : null}

      {data.achievements.length > 0 ? (
        <Box className="wrappedAnimUp" sx={{ animationDelay: "360ms" }}>
          <Typography sx={{ fontSize: "0.78rem", opacity: 0.7, mb: 0.75 }}>
            {t("slides.finale.badgesEarned")}
          </Typography>
          <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.85 }}>
            {data.achievements.map((win) => (
              <Chip
                key={win.code}
                label={t(`slides.achievements.items.${win.code}.title`)}
                sx={{
                  bgcolor: "rgba(110, 231, 183, 0.16)",
                  border: "1px solid rgba(110, 231, 183, 0.35)",
                  color: "#a7f3d0",
                  fontWeight: 600,
                }}
              />
            ))}
          </Stack>
        </Box>
      ) : null}

      <Stack
        direction="row"
        sx={{ flexWrap: "wrap", gap: 1 }}
        className="wrappedAnimUp"
        style={{ animationDelay: "440ms" }}
      >
        <Button
          component={Link}
          to="/"
          variant="contained"
          size="small"
          sx={{ bgcolor: "#f7f7f5", color: "#111111", "&:hover": { bgcolor: "#e5e5e3" } }}
        >
          {t("slides.finale.ctaOverview")}
        </Button>
        <Button
          component={Link}
          to="/performance"
          variant="outlined"
          size="small"
          sx={{ borderColor: "rgba(255,255,255,0.35)", color: "#f7f7f5" }}
        >
          {t("slides.finale.ctaPerformance")}
        </Button>
        <Button
          component={Link}
          to="/household"
          variant="outlined"
          size="small"
          sx={{ borderColor: "rgba(255,255,255,0.35)", color: "#f7f7f5" }}
        >
          {t("slides.finale.ctaSpending")}
        </Button>
        <Button
          component={Link}
          to="/ask"
          variant="outlined"
          size="small"
          sx={{ borderColor: "rgba(253, 230, 138, 0.55)", color: "#fde68a" }}
        >
          {t("slides.finale.ctaAsk")}
        </Button>
      </Stack>
    </Stack>
  );
}

export function renderWrappedSlide(
  slideId: SlideId,
  data: WrappedAnnualResponse,
  currency: Currency,
): React.JSX.Element {
  switch (slideId) {
    case "hero":
      return <HeroSlide data={data} currency={currency} />;
    case "wealth":
      return <WealthEngineSlide data={data} currency={currency} />;
    case "cashflow":
      return <CashflowSlide data={data} currency={currency} />;
    case "dna":
      return <SpendingDnaSlide data={data} currency={currency} />;
    case "achievements":
      return <AchievementsSlide data={data} currency={currency} />;
    case "dk":
      return <DkBenchmarksSlide data={data} currency={currency} />;
    case "watchouts":
      return <WatchoutsSlide data={data} currency={currency} />;
    case "finale":
      return <FinaleSlide data={data} currency={currency} />;
  }
}
