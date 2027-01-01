/** Penge Wrapped — interactive Spotify-Wrapped-style annual review page (ADR-0080). */

import { useCallback, useEffect, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { useWrappedAnnual } from "../api/wrappedQueries";
import { EmptyState, ErrorState, LoadingState } from "../components/primitives";
import { useDisplayCurrencySetting } from "../displayCurrency";
import { renderWrappedSlide, WRAPPED_SLIDES } from "../wrapped/WrappedSlides";
import "../wrapped/wrapped.css";

type ViewMode = "story" | "summary";

export function WrappedPage(): React.JSX.Element {
  const { t } = useTranslation("wrapped");
  const { currency } = useDisplayCurrencySetting();
  const [selectedYear, setSelectedYear] = useState<number | undefined>(undefined);
  const [slideIndex, setSlideIndex] = useState<number>(0);
  const [viewMode, setViewMode] = useState<ViewMode>("story");
  const touchStartX = useRef<number | null>(null);

  const query = useWrappedAnnual(selectedYear);
  const totalSlides = WRAPPED_SLIDES.length;

  const goNext = useCallback(() => {
    setSlideIndex((prev) => (prev + 1 < totalSlides ? prev + 1 : 0));
  }, [totalSlides]);

  const goPrev = useCallback(() => {
    setSlideIndex((prev) => (prev > 0 ? prev - 1 : prev));
  }, []);

  useEffect(() => {
    if (viewMode !== "story") {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) {
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        goNext();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewMode, goNext, goPrev]);

  const data = query.data;
  const activeSlide = WRAPPED_SLIDES[slideIndex] ?? "hero";

  return (
    <Stack spacing={3}>
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 2,
        }}
      >
        <Box>
          <Typography
            variant="overline"
            sx={{ color: "text.secondary", letterSpacing: "0.12em", display: "block" }}
          >
            {t("eyebrow")}
          </Typography>
          <Typography
            component="h1"
            sx={{
              fontFamily: "var(--font-display)",
              fontSize: { xs: "1.9rem", md: "2.4rem" },
              lineHeight: 1.1,
            }}
          >
            {t("pageTitle")} {data ? data.year : ""}
          </Typography>
        </Box>

        <Stack direction="row" sx={{ alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
          {data && data.available_years.length > 0 ? (
            <Select
              size="small"
              aria-label={t("yearLabel")}
              value={data.year}
              onChange={(event) => {
                const yr = Number(event.target.value);
                if (Number.isFinite(yr)) {
                  setSelectedYear(yr);
                  setSlideIndex(0);
                }
              }}
              sx={{ minWidth: 96 }}
            >
              {data.available_years.map((yr) => (
                <MenuItem key={yr} value={yr}>
                  {yr}
                </MenuItem>
              ))}
            </Select>
          ) : null}

          <ToggleButtonGroup
            size="small"
            exclusive
            value={viewMode}
            onChange={(_e, next: ViewMode | null) => {
              if (next !== null) {
                setViewMode(next);
              }
            }}
            aria-label={t("pageTitle")}
          >
            <ToggleButton value="story">{t("modeStory")}</ToggleButton>
            <ToggleButton value="summary">{t("modeSummary")}</ToggleButton>
          </ToggleButtonGroup>
        </Stack>
      </Box>

      {query.isPending ? (
        <LoadingState label={t("loading")} />
      ) : query.isError ? (
        <ErrorState
          label={t("pageTitle")}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : data === undefined ? (
        <LoadingState label={t("loading")} />
      ) : data.coverage_days === 0 && data.transaction_count === 0 ? (
        <EmptyState label={t("empty", { year: data.year })} />
      ) : viewMode === "story" ? (
        <Box
          className={`wrappedStage wrappedTheme-${activeSlide}`}
          onTouchStart={(event) => {
            touchStartX.current = event.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(event) => {
            if (touchStartX.current === null) {
              return;
            }
            const endX = event.changedTouches[0]?.clientX ?? touchStartX.current;
            const diff = endX - touchStartX.current;
            touchStartX.current = null;
            if (Math.abs(diff) > 48) {
              if (diff < 0) {
                goNext();
              } else {
                goPrev();
              }
            }
          }}
        >
          <div className="wrappedOrb wrappedOrbA" aria-hidden="true" />
          <div className="wrappedOrb wrappedOrbB" aria-hidden="true" />

          <div className="wrappedProgressRow" role="tablist" aria-label={t("pageTitle")}>
            {WRAPPED_SLIDES.map((sid, idx) => (
              <button
                key={sid}
                type="button"
                role="tab"
                aria-selected={idx === slideIndex}
                aria-label={t("slideCounter", { current: idx + 1, total: totalSlides })}
                className="wrappedProgressSeg"
                onClick={() => setSlideIndex(idx)}
              >
                <div
                  className="wrappedProgressFill"
                  style={{
                    transform: `scaleX(${idx <= slideIndex ? 1 : 0})`,
                    opacity: idx === slideIndex ? 1 : 0.65,
                  }}
                />
              </button>
            ))}
          </div>

          <div key={`${data.year}-${activeSlide}`} className="wrappedSlideBody">
            {renderWrappedSlide(activeSlide, data, currency)}
          </div>

          <div className="wrappedStageFooter">
            <Button
              type="button"
              variant="outlined"
              size="small"
              disabled={slideIndex === 0}
              onClick={goPrev}
              sx={{
                borderColor: "rgba(255,255,255,0.3)",
                color: "#f7f7f5",
                "&.Mui-disabled": {
                  color: "rgba(255,255,255,0.3)",
                  borderColor: "rgba(255,255,255,0.12)",
                },
              }}
            >
              {t("prev")}
            </Button>

            <Stack spacing={0.25} sx={{ alignItems: "center" }}>
              <Typography sx={{ fontSize: "0.82rem", fontWeight: 600 }}>
                {t("slideCounter", { current: slideIndex + 1, total: totalSlides })}
              </Typography>
              <Typography
                sx={{ fontSize: "0.72rem", opacity: 0.62, display: { xs: "none", sm: "block" } }}
              >
                {t("keyboardHint")}
              </Typography>
            </Stack>

            <Button
              type="button"
              variant="contained"
              size="small"
              onClick={goNext}
              sx={{ bgcolor: "#f7f7f5", color: "#111111", "&:hover": { bgcolor: "#e5e5e3" } }}
            >
              {slideIndex + 1 === totalSlides ? t("replay") : t("next")}
            </Button>
          </div>
        </Box>
      ) : (
        <div className="wrappedPosterGrid">
          {WRAPPED_SLIDES.map((sid) => (
            <Box
              key={sid}
              className={`wrappedStage wrappedTheme-${sid}`}
              sx={{ minHeight: "auto" }}
            >
              <div className="wrappedOrb wrappedOrbA" aria-hidden="true" />
              <div className="wrappedOrb wrappedOrbB" aria-hidden="true" />
              <div className="wrappedSlideBody">{renderWrappedSlide(sid, data, currency)}</div>
            </Box>
          ))}
        </div>
      )}
    </Stack>
  );
}
