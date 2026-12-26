import { expect, it } from "vitest";
import { idleGroundChange } from "./tellus-grounding";

it("recovers an idle walker above streamed ground without snapping onto an unloaded tile", () => {
  expect(idleGroundChange(27, null)).toBeNull();
  expect(idleGroundChange(27, NaN)).toBeNull();
  expect(idleGroundChange(27, 4)).toBe("fall");
  expect(idleGroundChange(4.9, 4)).toBe("settle");
  expect(idleGroundChange(3, 4)).toBe("rise");
  expect(idleGroundChange(4.02, 4)).toBeNull();
});
