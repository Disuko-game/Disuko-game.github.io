import { useSyncExternalStore } from "react";
import { ANIMATION_SPEEDS, getAnimationSpeed, setAnimationSpeed, subscribeToAnimationSpeed } from "./animationSpeed";

export function AnimationSpeedControl() {
  const speed = useSyncExternalStore(subscribeToAnimationSpeed, getAnimationSpeed);
  return (
    <label className="animation-speed-control">
      Animation speed
      <select value={speed} onChange={(event) => setAnimationSpeed(Number(event.currentTarget.value))}>
        {ANIMATION_SPEEDS.map((value) => <option key={value} value={value}>{value}×</option>)}
      </select>
    </label>
  );
}
