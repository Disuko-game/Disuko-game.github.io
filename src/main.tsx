import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { registerServiceWorker } from "./registerServiceWorker";
import { installTableAudio } from "./tableAudio";
import { installAnimationSpeed } from "./animationSpeed";

installTableAudio();
installAnimationSpeed();

// Let each color roll once. Time spent loading the bundle already counts toward that pass.
const splashDice = document.querySelector<HTMLElement>(".splash-dice");
const firstDie = splashDice?.querySelector(".splash-die");
const roll = firstDie?.getAnimations?.().find(
  (animation) => "animationName" in animation && animation.animationName === "splashDieRoll"
);
const passMs = splashDice ? parseFloat(getComputedStyle(splashDice).getPropertyValue("--splash-roll-pass")) : 0;
const remainingRollMs = roll && Number.isFinite(passMs)
  ? Math.max(0, passMs - Number(roll.currentTime))
  : 0;

window.setTimeout(() => {
  createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}, remainingRollMs);

registerServiceWorker();
