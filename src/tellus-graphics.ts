export type Graphics = {
  pixelRatio: 0.75 | 1 | 1.5;
  shadows: boolean;
  reflections: 0 | 6 | 20;
  plants: boolean;
  distantDetail: boolean;
  wind: boolean;
};

export const presets: Record<string, Graphics> = {
  Full: { pixelRatio: 1.5, shadows: true, reflections: 20, plants: true, distantDetail: true, wind: true },
  Balanced: { pixelRatio: 1, shadows: true, reflections: 6, plants: true, distantDetail: false, wind: true },
  Fast: { pixelRatio: 0.75, shadows: false, reflections: 0, plants: true, distantDetail: false, wind: false },
};

const key = "tellus.graphics.v1";

export function loadGraphics(): Graphics {
  try {
    const s = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (s && [0.75, 1, 1.5].includes(s.pixelRatio) && [0, 6, 20].includes(s.reflections)
      && [s.shadows, s.plants, s.distantDetail, s.wind].every((v) => typeof v === "boolean")) return s;
  } catch { /* Private browsing or invalid saved settings. */ }
  return presets.Full;
}

export function saveGraphics(settings: Graphics): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
