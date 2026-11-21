import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { registerServiceWorker } from "./registerServiceWorker";
import { installTableAudio } from "./tableAudio";
import { installAnimationSpeed } from "./animationSpeed";

installTableAudio();
installAnimationSpeed();

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

registerServiceWorker();
