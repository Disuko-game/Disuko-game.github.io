import { useSyncExternalStore } from "react";
import { ANIMATION_SPEEDS, getAnimationSpeed, setAnimationSpeed, subscribeToAnimationSpeed } from "./animationSpeed";

export function AnimationSpeedControl() {
  const speed = useSyncExternalStore(subscribeToAnimationSpeed, getAnimationSpeed);
  return (
    <div className="animation-speed-control">
      <span id="animation-speed-label">Animation speed</span>
      <div className="count-selector speed-selector" data-tone="yellow" role="group" aria-labelledby="animation-speed-label">
        {ANIMATION_SPEEDS.map((value) => (
          <button
            aria-pressed={speed === value}
            className={speed === value ? "is-active" : ""}
            key={value}
            type="button"
            onClick={() => setAnimationSpeed(value)}
          >
            {value}×
          </button>
        ))}
      </div>
    </div>
  );
}
