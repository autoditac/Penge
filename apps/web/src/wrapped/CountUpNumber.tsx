/** Smooth requestAnimationFrame count-up display with reduced-motion fallback. */

import { useEffect, useState } from "react";

type CountUpProps = {
  readonly target: number;
  readonly format: (value: number) => string;
  readonly durationMs?: number;
  readonly className?: string;
};

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function CountUpNumber({
  target,
  format,
  durationMs = 900,
  className,
}: CountUpProps): React.JSX.Element {
  const [current, setCurrent] = useState<number>(() => (prefersReducedMotion() ? target : 0));

  useEffect(() => {
    if (prefersReducedMotion() || durationMs <= 0) {
      setCurrent(target);
      return;
    }
    let frameId = 0;
    const start = performance.now();
    const tick = (now: number): void => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      // Cubic ease-out for crisp Spotify-Wrapped deceleration
      const eased = 1 - Math.pow(1 - progress, 3);
      setCurrent(target * eased);
      if (progress < 1) {
        frameId = requestAnimationFrame(tick);
      } else {
        setCurrent(target);
      }
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [target, durationMs]);

  return <span className={className}>{format(current)}</span>;
}
