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
