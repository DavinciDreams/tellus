import { describe, expect, it } from "vitest";
import {
  TERRAIN_BASE_HEIGHT_UNIT,
  encodeTerrainBaseBand,
  terrainBaseFingerprint,
} from "./agent-view-terrain-base";

const decodeHeights = (b64: string): number[] => {
  const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Array.from({ length: bytes.length / 2 }, (_, i) => view.getInt16(i * 2, true) * TERRAIN_BASE_HEIGHT_UNIT);
};
const decodeKinds = (b64: string, names: string[]): string[] =>
  Array.from(atob(b64), (ch) => names[ch.charCodeAt(0)]);

describe("agent-view base-terrain export", () => {
  const input = {
    chunksW: 2,
    chunksH: 3,
    span: 96,
    samplesPerChunk: 4,
    heightAt: (x: number, z: number) => x / 10 - z / 20,
    kindAt: (_x: number, _z: number, y: number) => (y < -3.35 ? "water" : y < 0 ? "beach" : "meadow"),
  };

  it("covers the whole world on a (chunks·S + 1) grid, row-major with z as the row", () => {
    const band = encodeTerrainBaseBand({ ...input, rowStart: 0, rowCount: 999 });
    expect([band.cols, band.rows, band.rowStart, band.rowCount]).toEqual([9, 13, 0, 13]);
    const heights = decodeHeights(band.heights);
    expect(heights).toHaveLength(9 * 13);
    // row 5, col 3 → x = 3·24 = 72, z = 5·24 = 120 → 7.2 − 6 = 1.2
    expect(heights[5 * 9 + 3]).toBeCloseTo(1.2, 2);
    // last sample is the far corner (192, 288) → 19.2 − 14.4
    expect(heights[heights.length - 1]).toBeCloseTo(4.8, 2);
    const kinds = decodeKinds(band.kinds, band.kindNames);
    expect(kinds[0]).toBe("meadow"); // (0,0) → 0
    expect(kinds[12 * 9]).toBe("water"); // (0,288) → −14.4
    expect(kinds[1 * 9]).toBe("beach"); // (0,24) → −1.2
  });

  it("serves bands that concatenate to the full field", () => {
    const whole = decodeHeights(encodeTerrainBaseBand({ ...input, rowStart: 0, rowCount: 13 }).heights);
    const first = encodeTerrainBaseBand({ ...input, rowStart: 0, rowCount: 5 });
    const second = encodeTerrainBaseBand({ ...input, rowStart: 5, rowCount: 100 });
    expect(second.rowCount).toBe(8);
    expect([...decodeHeights(first.heights), ...decodeHeights(second.heights)]).toEqual(whole);
    expect(encodeTerrainBaseBand({ ...input, rowStart: 13, rowCount: 4 }).rowCount).toBe(0);
  });

  it("clamps heights it cannot represent and never emits NaN", () => {
    const band = encodeTerrainBaseBand({
      ...input,
      chunksW: 1,
      chunksH: 1,
      samplesPerChunk: 1,
      rowStart: 0,
      rowCount: 2,
      heightAt: (x, z) => (x === 0 && z === 0 ? Number.NaN : x === 0 ? 5000 : -5000),
    });
    const heights = decodeHeights(band.heights);
    expect(heights[0]).toBe(0);
    expect(heights[1]).toBeCloseTo(-655.36, 2);
    expect(heights[2]).toBeCloseTo(655.34, 2);
  });

  it("fingerprints by content, not key order", () => {
    const a = terrainBaseFingerprint({ world: "w", template: "t", scale: 1 });
    expect(a).toBe(terrainBaseFingerprint({ scale: 1, template: "t", world: "w" }));
    expect(a).not.toBe(terrainBaseFingerprint({ world: "w", template: "t2", scale: 1 }));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });
});
