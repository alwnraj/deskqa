import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { annotateScreenshot } from "../evidence/annotator.js";

describe("annotateScreenshot", () => {
  it("produces a valid PNG with matching dimensions with and without bounding boxes", async () => {
    const basePng = await sharp({
      create: {
        width: 640,
        height: 480,
        channels: 4,
        background: { r: 245, g: 247, b: 250, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const withBox = await annotateScreenshot(basePng, [
      {
        box: [0.15, 0.2, 0.75, 0.65],
        label: "unexpected_error_dialog [blocker] & <details>",
        color: "#ef4444",
      },
    ]);

    expect(withBox.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const metaBox = await sharp(withBox).metadata();
    expect(metaBox.width).toBe(640);
    expect(metaBox.height).toBe(480);

    const bannerOnly = await annotateScreenshot(basePng, [
      {
        box: null,
        label: "ASSERTION FAILED: artifact-exists",
        color: "#ef4444",
      },
      {
        label: "HEALED: step-1",
        color: "#f59e0b",
      },
    ]);

    expect(bannerOnly.subarray(0, 4)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47])
    );
    const metaBanner = await sharp(bannerOnly).metadata();
    expect(metaBanner.width).toBe(640);
    expect(metaBanner.height).toBe(480);
  });
});
