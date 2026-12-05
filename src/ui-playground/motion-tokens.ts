import type { CSSProperties } from "react";

/** Shared timing vocabulary. Milliseconds, deliberately short for rapid RTS input. */
export const MOTION_TOKENS = {
  hover: 120,
  press: 70,
  selection: 140,
  open: 180,
  close: 140,
  queue: 220,
  ease: "cubic-bezier(0.2, 0.7, 0.2, 1)",
} as const;

type MotionTiming = { [K in keyof typeof MOTION_TOKENS]: K extends "ease" ? string : number };
export function motionVariables(timing: MotionTiming = MOTION_TOKENS): CSSProperties {
  return Object.fromEntries(Object.entries(timing).map(([key,value]) =>
    ["--ss-motion-"+key, typeof value === "number" ? value+"ms" : value],
  )) as CSSProperties;
}
