import { useEffect, useState } from "react";
import { isTableSoundEnabled, setTableSoundEnabled } from "./tableAudio";

export function SoundToggle() {
  const [enabled, setEnabled] = useState(isTableSoundEnabled);
  useEffect(() => {
    const update = () => setEnabled(isTableSoundEnabled());
    window.addEventListener("disuko-sound-change", update);
    return () => window.removeEventListener("disuko-sound-change", update);
  }, []);
  return (
    <label className={`tabletop-toggle ${enabled ? "is-active" : ""}`} data-sound-toggle>
      <span>
        Sound
        <small>Dice rolls, taps and alerts.</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={enabled}
        onChange={(event) => setTableSoundEnabled(event.currentTarget.checked)}
      />
      <span className="toggle-track" aria-hidden="true"><span /></span>
    </label>
  );
}
