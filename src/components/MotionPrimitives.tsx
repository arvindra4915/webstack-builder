import type { ReactNode } from 'react';
import { motion } from 'motion/react';

export const RS_EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const RS_PAGE_VARIANTS = {
  initial: { opacity: 0, y: 10, scale: 0.99 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.28, ease: RS_EASE },
  },
  exit: {
    opacity: 0,
    y: -6,
    scale: 0.992,
    transition: { duration: 0.16, ease: RS_EASE },
  },
};

export const RS_STAGGER_CONTAINER = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: {
      staggerChildren: 0.055,
      delayChildren: 0.02,
    },
  },
};

export const RS_STAGGER_ITEM = {
  hidden: { opacity: 0, y: 12, scale: 0.985 },
  show: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.34, ease: RS_EASE },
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
