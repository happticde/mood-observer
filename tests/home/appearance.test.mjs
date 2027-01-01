import assert from "node:assert/strict";
import test from "node:test";
import { checkPaint } from "./appearance.mjs";

test("the painted lake tolerates one channel level but rejects missing or incorrect artwork", () => {
  checkPaint([235, 237, 218, 255], "dark", "Linux Chrome at 390 px");
  checkPaint([236, 237, 218, 255], "dark", "macOS Chrome at 390 px");
  checkPaint([255, 220, 155, 255], "light", "daylight");
  for (const pixel of [[234, 237, 218, 255], [236, 237, 218, 0], [255, 220, 155, 255], [27, 50, 76, 255]])
    assert.throws(() => checkPaint(pixel, "dark", "wrong scene"), /wrong scene/);
});
