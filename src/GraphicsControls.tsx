import { useRef, useState, type ReactNode, type RefObject } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import type { TellusWorldApi } from "./tellus-types";
import { loadGraphics, presets, saveGraphics, type Graphics } from "./tellus-graphics";

export function GraphicsControls({ worldRef, fps }: {
  worldRef: RefObject<TellusWorldApi | null>;
  fps: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(true);
  const [settings, setSettings] = useState(loadGraphics);
  const apply = (changes: Partial<Graphics>) => {
    const next = { ...settings, ...changes };
    setSettings(next);
    setSaved(saveGraphics(next));
    worldRef.current?.setGraphics(next);
  };

  return <>
    <button type="button" className="graphics-button" aria-label="Graphics" aria-haspopup="dialog"
      onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
      <SlidersHorizontal size={16} /><span>Graphics</span>
    </button>
    <dialog ref={dialog} className="graphics-dialog" aria-labelledby="graphics-title"
      onClose={() => setOpen(false)} onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="graphics-body">
        <header>
          <h2 id="graphics-title">Graphics</h2>
          <span>{open && fps} FPS</span>
          <button type="button" aria-label="Close graphics" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="graphics-presets" role="group" aria-label="Quality presets">
          {Object.entries(presets).map(([name, preset]) =>
            <button type="button" key={name} onClick={() => apply(preset)}
              aria-pressed={Object.entries(preset).every(([k, v]) => settings[k as keyof Graphics] === v)}>{name}</button>)}
        </div>
        <label>Resolution cap
          <select value={settings.pixelRatio} onChange={(e) => apply({ pixelRatio: Number(e.target.value) as Graphics["pixelRatio"] })}>
            <option value="0.75">0.75×</option><option value="1">1×</option><option value="1.5">1.5×</option>
          </select>
        </label>
        <label>Water reflections
          <select value={settings.reflections} onChange={(e) => apply({ reflections: Number(e.target.value) as Graphics["reflections"] })}>
            <option value="0">Off</option><option value="6">Reduced</option><option value="20">Full</option>
          </select>
        </label>
        {([["shadows", "Shadows"], ["plants", "Trees and plants"],
          ["distantDetail", "Detailed distant plants"], ["wind", "Wind in foliage"]] as const)
          .map(([key, label]) =>
            <label key={key}>{label}
              <input type="checkbox" checked={settings[key]} disabled={(key === "wind" || key === "distantDetail") && !settings.plants}
                onChange={(e) => apply({ [key]: e.target.checked })} />
            </label>)}
        <p>{saved ? "Applies only in this browser." : "Storage unavailable. Changes apply for this visit."}
          {" "}Hiding plants clears your view without removing them from the world.</p>
      </div>
    </dialog>
  </>;
}
