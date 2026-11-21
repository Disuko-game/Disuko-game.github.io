export const ANIMATION_SPEEDS = [0.5, 0.75, 1, 1.5, 2] as const;
const storageKey = "disuko-animation-speed";
const listeners = new Set<() => void>();

function savedSpeed(): number {
  try {
    const value = Number(window.localStorage.getItem(storageKey));
    return ANIMATION_SPEEDS.find((speed) => speed === value) ?? 1;
  } catch {
    return 1;
  }
}

let currentSpeed = savedSpeed();

export function getAnimationSpeed(): number {
  return currentSpeed;
}

export function animationMs(milliseconds: number): number {
  return milliseconds / currentSpeed;
}

// Speed up the whole opening throw. For rerolls, preserve the gather before accelerating the tumble.
export function rollSampleTime(presentationMs: number, gatherMs: number): number {
  return Math.min(presentationMs, gatherMs) + 2 * Math.max(0, presentationMs - gatherMs);
}

export function subscribeToAnimationSpeed(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function applySpeed(speed: number) {
  currentSpeed = speed;
  document.documentElement.style.setProperty("--animation-speed", String(speed));
  listeners.forEach((listener) => listener());
}

export function installAnimationSpeed() {
  applySpeed(savedSpeed());
  window.addEventListener("storage", (event) => {
    if (event.key === storageKey || event.key === null) applySpeed(savedSpeed());
  });
}

export function setAnimationSpeed(speed: number) {
  if (!ANIMATION_SPEEDS.some((option) => option === speed)) return;
  applySpeed(speed);
  try {
    window.localStorage.setItem(storageKey, String(speed));
  } catch {
    // Keep using the session preference if browser storage is unavailable.
  }
}
