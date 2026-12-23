// speeds.js (v45, Marko 23.12.2026: "up to the 4x speed step by step or quickly by ... one pop-up menu"): the ONE scale of
// reading speeds. − / + (buttons, keys, the door's step) walk it; the menu on the speed shows it whole. app/Audio.swift plays up to 4.
export const SPEEDS = [0.8, 0.9, 1, 1.1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.5, 2.8, 3, 3.2, 3.5, 3.8, 4]
export const onScale = v => SPEEDS.find(s => Math.abs(s - v) < 0.001) ?? null
export const label = v => v.toFixed(1) + '×'
export function next(v, dir) {
  const i = Math.max(0, SPEEDS.indexOf(onScale(v) ?? 1))
  return SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + dir))]
}
