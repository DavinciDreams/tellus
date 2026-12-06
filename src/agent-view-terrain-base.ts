// Base-terrain export for the headless agent-view page.
//
// Hyades grounds and describes the world for agents, but it only stores what was SCULPTED (per-chunk
// offsets). The ground those offsets sit on — the procedural / template / height-raster base — exists
// only in this client's terrain code, so the server took it to be a flat plane: every chunked world was
// "meadow at height 0" to an agent, including open sea. Rather than port (and forever re-port) that
// terrain code, the page that already runs it exports the base as a coarse heightfield; Hyades stores it
// and adds its own sculpt offsets on top.
//
// The grid covers the whole world: (chunksW·S + 1) × (chunksH·S + 1) samples, S per chunk side, row-major
// with z as the row. It is served in row bands so one call stays small and fast.

/** Heights travel as little-endian int16 in units of this many world units (range ≈ ±655). */
export const TERRAIN_BASE_HEIGHT_UNIT = 0.02;

export interface TerrainBaseBand {
  samplesPerChunk: number;
  /** Samples per row (chunksW·S + 1) and rows in the whole field (chunksH·S + 1). */
  cols: number;
  rows: number;
  rowStart: number;
  rowCount: number;
  heightUnit: number;
  /** base64 of rowCount·cols little-endian int16 heights. */
  heights: string;
  /** base64 of rowCount·cols bytes, each an index into kindNames. */
  kinds: string;
  kindNames: string[];
}

export interface TerrainBaseBandInput {
  chunksW: number;
  chunksH: number;
  span: number;
  samplesPerChunk: number;
  rowStart: number;
  rowCount: number;
  heightAt: (x: number, z: number) => number;
  kindAt: (x: number, z: number, y: number) => string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/** Sample one band of rows. Out-of-range rows are clipped; an empty band has rowCount 0. */
export function encodeTerrainBaseBand(input: TerrainBaseBandInput): TerrainBaseBand {
  const s = Math.max(1, Math.min(64, Math.round(input.samplesPerChunk)));
  const cols = input.chunksW * s + 1;
  const rows = input.chunksH * s + 1;
  const rowStart = Math.max(0, Math.min(rows, Math.round(input.rowStart)));
  const rowCount = Math.max(0, Math.min(rows - rowStart, Math.round(input.rowCount)));
  const step = input.span / s;
  const heights = new Uint8Array(rowCount * cols * 2);
  const heightView = new DataView(heights.buffer);
  const kinds = new Uint8Array(rowCount * cols);
  const kindNames: string[] = [];
  const kindIndex = new Map<string, number>();
  for (let r = 0; r < rowCount; r++) {
    const z = (rowStart + r) * step;
    for (let c = 0; c < cols; c++) {
      const x = c * step;
      const raw = input.heightAt(x, z);
      const y = Number.isFinite(raw) ? raw : 0;
      const quantised = Math.max(-32768, Math.min(32767, Math.round(y / TERRAIN_BASE_HEIGHT_UNIT)));
      heightView.setInt16((r * cols + c) * 2, quantised, true);
      const kind = input.kindAt(x, z, y) || "meadow";
      let index = kindIndex.get(kind);
      if (index === undefined) {
        // A band can only name 256 kinds; there are a few dozen in total, so this never bites.
        index = Math.min(255, kindNames.length);
        if (index === kindNames.length) kindNames.push(kind);
        kindIndex.set(kind, index);
      }
      kinds[r * cols + c] = index;
    }
  }
  return {
    samplesPerChunk: s,
    cols,
    rows,
    rowStart,
    rowCount,
    heightUnit: TERRAIN_BASE_HEIGHT_UNIT,
    heights: toBase64(heights),
    kinds: toBase64(kinds),
    kindNames,
  };
}

/** Stable short hash of everything the base terrain depends on — equal fingerprints mean an equal field. */
export function terrainBaseFingerprint(parts: Record<string, unknown>): string {
  const text = JSON.stringify(parts, Object.keys(parts).sort());
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b + code, 0x85ebca6b) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}
