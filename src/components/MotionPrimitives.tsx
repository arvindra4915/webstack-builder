import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { motion } from 'motion/react';

export const RS_EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const RS_PAGE_VARIANTS = {
  initial: { opacity: 0, y: 4 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.15, ease: 'easeOut' as const },
  },
  exit: {
    opacity: 0,
    y: -2,
    transition: { duration: 0.12, ease: 'easeOut' as const },
  },
};

export const RS_STAGGER_CONTAINER = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: {
      staggerChildren: 0.015,
      delayChildren: 0,
    },
  },
};

export const RS_STAGGER_ITEM = {
  hidden: { opacity: 0, y: 4 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.15, ease: 'easeOut' as const },
  },
};

interface PageStageProps {
  children: ReactNode;
  className?: string;
}

export function PageStage({ children, className }: PageStageProps) {
  return (
    <motion.div
      variants={RS_PAGE_VARIANTS}
      initial="initial"
      animate="animate"
      exit="exit"
      className={className}
    >
      {children}
    </motion.div>
  );
}

interface StaggerGroupProps {
  children: ReactNode;
  className?: string;
}

export function StaggerGroup({ children, className }: StaggerGroupProps) {
  return (
    <motion.div
      variants={RS_STAGGER_CONTAINER}
      initial="hidden"
      animate="show"
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function StaggerItem({ children, className }: StaggerGroupProps) {
  return (
    <motion.div variants={RS_STAGGER_ITEM} className={className}>
      {children}
    </motion.div>
  );
}

interface AnimatedCounterProps {
  value: number;
  durationMs?: number;
  animateOnMount?: boolean;
  format?: (n: number) => string;
}

export function AnimatedCounter({
  value,
  durationMs = 450,
  animateOnMount = false,
  format = (n) => Math.round(n).toLocaleString(),
}: AnimatedCounterProps) {
  const shouldStartZero =
    animateOnMount &&
    value > 0 &&
    typeof window !== 'undefined' &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const [display, setDisplay] = useState<number>(shouldStartZero ? 0 : value);
  const prevRef = useRef<number>(shouldStartZero ? 0 : value);

  useEffect(() => {
    const startVal = prevRef.current;
    const endVal = value;
    prevRef.current = endVal;

    if (
      startVal === endVal ||
      typeof window === 'undefined' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      setDisplay(endVal);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(startVal + (endVal - startVal) * eased);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setDisplay(endVal);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [value, durationMs]);

  return <span className="tabular-nums">{format(display)}</span>;
}

export function ViewSkeletonFallback() {
  return (
    <div className="w-full space-y-4" aria-busy="true" aria-label="Loading">
      <div className="flex items-center justify-between gap-4">
        <div className="h-7 w-52 rounded-md rs-skeleton" />
        <div className="h-8 w-28 rounded-md rs-skeleton" />
      </div>
      <div className="rs-surface rounded-md overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-x divide-slate-200 dark:divide-slate-800">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="p-4 space-y-2.5">
            <div className="h-3 w-20 rounded rs-skeleton" />
            <div className="h-7 w-24 rounded rs-skeleton" />
            <div className="h-3 w-16 rounded rs-skeleton" />
          </div>
        ))}
      </div>
      <div className="rs-surface rounded-md p-4 space-y-3">
        <div className="h-9 w-full rounded-md rs-skeleton" />
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="h-8 w-full rounded rs-skeleton" />
        ))}
      </div>
    </div>
  );
}
