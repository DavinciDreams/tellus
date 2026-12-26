import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { AssetLibraryModel, GeneratedThing } from "./tellus-types";
import { assetStoreGameOptimizedModelUrl, assetStoreIdFromModelUrl, tellusAssetLibraryUrl } from "./tellus-urls-identity";
import { disposeObject, fittedModelDimensions, inferGeneratedKind, loadGeneratedModel } from "./tellus-scene-builders";
import { defaultScaleForRealisticKind, inferAssetVehicleMode, STANDARD_HUMANOID_HEIGHT } from "./tellus-world-object-profile";
import { degrees, fitHull, hullTarget, radians, resizedBounds, type Pose, type Size } from "./tellus-asset-sizing";

export function catalogThing(model: AssetLibraryModel): GeneratedThing {
  const description = model.description?.trim() || model.name;
  const kind = inferGeneratedKind(description, "visitor");
  const id = model.assetStoreModelId ?? (model.source === "asset-library" ? model.id :
    model.modelUrl ? assetStoreIdFromModelUrl(model.modelUrl) ?? undefined : undefined);
  return {
    id: model.id, kind, prompt: model.name, creatorId: "visitor",
    color: 0xffffff, rotationY: 0, verticalOffset: 0, position: { x: 0, y: 0, z: 0 },
    scale: defaultScaleForRealisticKind(kind, description), vehicleMode: inferAssetVehicleMode(model),
    assetStoreModelId: id, modelUrl: id ? assetStoreGameOptimizedModelUrl(id)
      : model.modelUrl ?? assetStoreGameOptimizedModelUrl(model.id),
  };
}

type Props = {
  thing: GeneratedThing;
  catalog?: AssetLibraryModel;
  measured?: Size | null;
  onClose: () => void;
  onApply: (pose: Pose) => void;
};

export function AssetInspector({ thing, catalog, measured, onClose, onApply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const draw = useRef<((pose: Pose) => void) | null>(null);
  const [size, setSize] = useState<Size | null>(measured ?? null);
  const [status, setStatus] = useState(catalog ? "Loading model…" : "");
  const [preview, setPreview] = useState(false);
  const [thumbError, setThumbError] = useState(false);
  const [scale, setScale] = useState(String(thing.scale));
  const [angles, setAngles] = useState([thing.rotationX ?? 0, thing.rotationY, thing.rotationZ ?? 0].map(v => String(degrees(v))));
  const target = hullTarget(thing);
  const valid = Number(scale) >= 0.1 && Number(scale) <= 12 && angles.every(a => a !== "" && Number.isFinite(Number(a)));
  const bounds = size && valid ? resizedBounds(thing, size, Number(scale)) : null;
  const [rotationX, rotationY, rotationZ] = angles.map((a, i) => {
    const initial = [thing.rotationX ?? 0, thing.rotationY, thing.rotationZ ?? 0][i];
    return Number(a) === degrees(initial) ? initial : radians(Number(a));
  });
  const pose = { scale: Number(scale), rotationX, rotationY, rotationZ };
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    if (!catalog || !thing.modelUrl) return;
    let stopped = false;
    let renderer: THREE.WebGLRenderer | undefined;
    let object: THREE.Object3D | undefined;
    // Load just the inspected item. Nothing enters the world until Place is confirmed.
    void loadGeneratedModel(thing.modelUrl, thing).then(model => {
      if (stopped) { disposeObject(model); return; }
      object = model;
      const dims = fittedModelDimensions(model);
      if (!dims || !(dims.height > 0)) throw new Error("No bounds");
      setSize(dims);
      if (target) setScale(String(fitHull(thing, dims, target)));
      setStatus("");
      try {
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(36, 2, 0.01, 10000);
        const light = new THREE.DirectionalLight(0xfff2d6, 2.2);
        light.position.set(3, 5, 4);
        scene.add(model, light, new THREE.HemisphereLight(0xfffdf3, 0xa7bfc6, 1.8));
        renderer = new THREE.WebGLRenderer({ canvas: canvas.current!, alpha: true, antialias: true });
        renderer.setSize(720, 360, false);
        draw.current = pose => {
          model.position.set(0, 0, 0);
          model.rotation.set(pose.rotationX, pose.rotationY, pose.rotationZ);
          const center = new THREE.Vector3(0, dims.height / 2, 0).applyQuaternion(model.quaternion);
          const radius = Math.hypot(dims.width, dims.height, dims.depth) / 2;
          camera.position.set(0.6, 0.4, 1).normalize().multiplyScalar(radius * 3.5).add(center);
          camera.lookAt(center);
          renderer!.render(scene, camera);
        };
        setPreview(true);
      } catch {
        setStatus("3D preview unavailable. Model measurements are still available.");
      }
    }).catch(() => {
      if (!stopped) setStatus("Couldn’t load this model. Nothing has been placed.");
    });
    return () => {
      stopped = true;
      draw.current = null;
      renderer?.dispose();
      if (object) disposeObject(object);
    };
  }, [catalog, thing, target]);
  useEffect(() => {
    if (preview && valid) draw.current?.({ scale: Number(scale), rotationX, rotationY, rotationZ });
  }, [preview, scale, valid, rotationX, rotationY, rotationZ]);

  const base = () => {
    setScale("1");
    setAngles(["0", "0", "0"]);
  };
  return <dialog ref={dialog} className="asset-inspector" aria-labelledby="asset-title"
    onCancel={onClose} onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={e => { e.preventDefault(); if (valid && (!catalog || size)) onApply(pose); }}>
      <header><b>{catalog ? "Catalog preview" : "Size & rotation"}</b>
        <button type="button" onClick={onClose} aria-label="Close">×</button></header>
      <h2 id="asset-title">{thing.prompt}</h2>
      {catalog && <div className="asset-preview">
        <canvas ref={canvas} hidden={!preview} aria-label="Model preview" />
        {!preview && catalog.hasThumbnail && !thumbError && <img alt="" onError={() => setThumbError(true)}
          src={tellusAssetLibraryUrl("/api/assets/model/" + encodeURIComponent(catalog.assetStoreModelId ?? catalog.id) + "/thumbnail")} />}
      </div>}
      {status && <small role="status">{status}</small>}
      {bounds ? <div className="asset-measure">
        <b>{bounds.width.toFixed(2)} × {bounds.height.toFixed(2)} × {bounds.depth.toFixed(2)}</b>
        <small>Width × height × depth in world units before rotation. Standard avatar height {STANDARD_HUMANOID_HEIGHT}.</small>
      </div> : !catalog && <small>{thing.generationStatus === "failed" ? "Generation failed." :
        thing.generationStatus === "local" && !thing.modelUrl ? "Local object without a mesh URL." :
        "Measured dimensions unavailable. Reopen once the model loads."}</small>}
      <div className="asset-size-line">
        <label>Scale ×<input type="number" required min="0.1" max="12" step="any" value={scale}
          onChange={e => setScale(e.target.value)} /></label>
        {[0.5, 1, 2, 4].map(v => <button type="button" key={v} onClick={() => setScale(String(v))}>{v}×</button>)}
        {size && target && <button type="button" onClick={() => setScale(String(fitHull(thing, size, target)))}>Fit hull</button>}
      </div>
      {target && size && <small>Fit hull aims for {target} units along the longer horizontal side, within the model’s scale limits.</small>}
      {["Pitch X", "Yaw Y", "Roll Z"].map((axis, i) => {
        const change = (value: string) => setAngles(a => a.map((old, j) => j === i ? value : old));
        return <div key={axis} className="asset-angle">
          <label>{axis} °<input type="number" step="any" required value={angles[i]} onChange={e => change(e.target.value)} /></label>
          {[-90, -15, 15, 90].map(step => <button key={step} type="button"
            aria-label={axis + " " + step + " degrees"} onClick={() => change(String(Number(angles[i]) + step))}>
            {step > 0 ? "+" : ""}{step}°</button>)}
        </div>;
      })}
      <footer><button type="button" onClick={base}>Reset</button><button type="button" onClick={onClose}>Cancel</button>
        <button type="submit" disabled={!valid || (!!catalog && !size)}>{catalog ? "Place" : "Apply"}</button></footer>
    </form>
  </dialog>;
}
