import type { Variants } from 'framer-motion';

export const sababEase = {
  out: [0.22, 1, 0.36, 1] as const,
  in: [0.4, 0, 1, 1] as const,
  standard: [0.2, 0, 0, 1] as const,
  enter: [0, 0, 0.2, 1] as const,
  exit: [0.4, 0, 1, 1] as const,
};

export const sababDurationMs = {
  fast: 100,
  normal: 150,
  dropdown: 200,
  dropdownExit: 150,
  modal: 250,
  modalExit: 175,
  drawer: 350,
  drawerExit: 250,
  page: 400,
  stagger: 30,
} as const;

export const sababDuration = {
  fast: 0.1,
  normal: 0.15,
  dropdown: 0.2,
  dropdownExit: 0.15,
  modal: 0.25,
  modalExit: 0.175,
  drawer: 0.35,
  drawerExit: 0.25,
  page: 0.4,
  stagger: 0.03,
  base: 0.2,
  slow: 0.35,
} as const;

export const sababOverlayDurationMs = sababDurationMs.modal;

export const sababModuleEntry = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.35, ease: sababEase.standard },
};
export const sababRevealVariants: Variants = {
  hidden: { opacity: 0, y: -4 },
  show: { opacity: 1, y: 0, transition: { duration: sababDuration.dropdown, ease: sababEase.enter } },
  exit: { opacity: 0, transition: { duration: sababDuration.dropdownExit, ease: sababEase.exit } },
};
export const sababReducedRevealVariants: Variants = {
  hidden: { opacity: 1, y: 0 },
  show: { opacity: 1, y: 0, transition: { duration: 0 } },
  exit: { opacity: 1, y: 0, transition: { duration: 0 } },
};
