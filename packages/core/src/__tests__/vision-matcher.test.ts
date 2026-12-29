import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  computeFrameDHash,
  computeFrameMad,
  computeRegionMad,
} from "../vision/frame-diff.js";
import {
  cropVisualPatch,
  matchPatchAtAnchor,
  searchPatchInWindow,
} from "../vision/patch-matcher.js";
import { renderHtmlReport } from "../evidence/html-report.js";

async function renderButtonScene(
  width: number,
  height: number,
  btn: { x: number; y: number; w: number; h: number; label: string; fill?: string },
  extraBtns: Array<{ x: number; y: number; w: number; h: number; label: string; fill?: string }> = []
): Promise<Buffer> {
  const shapes = [btn, ...extraBtns]
    .map(
      (b) => `
      <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6" fill="${b.fill ?? "#1d4d72"}" stroke="#0d2336" stroke-width="2" />
      <text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + 5}" font-family="sans-serif" font-size="14" fill="#ffffff" text-anchor="middle">${b.label}</text>`
    )
    .join("");

  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${width}" height="${height}" fill="#f6f4ef" />
    ${shapes}
  </svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe("frame-diff", () => {
  it("computes stable dHash, zero MAD for identical frames, and region-scoped MAD", async () => {
    const a = await renderButtonScene(400, 300, {
      x: 40,
      y: 40,
      w: 120,
      h: 44,
      label: "Alpha",
    });
    const b = await renderButtonScene(400, 300, {
      x: 40,
      y: 40,
      w: 120,
      h: 44,
      label: "Beta",
      fill: "#b91c1c",
    });

    const hashA1 = await computeFrameDHash(a);
    const hashA2 = await computeFrameDHash(a);
    expect(hashA1).toBe(hashA2);
    expect(await computeFrameMad(a, a)).toBe(0);
    expect(await computeFrameMad(a, b)).toBeGreaterThan(0.5);

    // Region outside button stays unchanged (~0 MAD); region on button shifts significantly
    const unchangedMad = await computeRegionMad(a, b, [0.6, 0.6, 0.9, 0.9]);
    const buttonMad = await computeRegionMad(a, b, [0.08, 0.1, 0.42, 0.3]);
    expect(unchangedMad).toBeLessThan(0.5);
    expect(buttonMad).toBeGreaterThan(5);
  });
});

describe("patch-matcher", () => {
  it("matches Tier 1 anchor, finds Tier 2 shifted control, and rejects mutated visual style", async () => {
    const baseScene = await renderButtonScene(480, 320, {
      x: 40,
      y: 48,
      w: 140,
      h: 44,
      label: "Save Draft",
    });
    const crop = await cropVisualPatch(baseScene, {
      normX: 110 / 480,
      normY: 70 / 320,
      box: [36 / 480, 44 / 320, 184 / 480, 96 / 320],
    });
    const anchor = {
      norm_x: 110 / 480,
      norm_y: 70 / 320,
      target_box: crop.target_box,
      patch_relpath: ".qa-cache/demo/patches/save.png",
      recorded_window_size: { width: 480, height: 320 },
      match_threshold: 0.88,
    };

    // Tier 1 exact hit
    const t1 = await matchPatchAtAnchor(baseScene, crop.buffer, anchor);
    expect(t1.matched).toBe(true);
    expect(t1.score).toBeGreaterThan(0.95);

    // Shifted by +160px right, +120px down -> Tier 1 misses, Tier 2 finds it
    const shiftedScene = await renderButtonScene(480, 320, {
      x: 200,
      y: 168,
      w: 140,
      h: 44,
      label: "Save Draft",
    });
    const t1Miss = await matchPatchAtAnchor(shiftedScene, crop.buffer, anchor);
    expect(t1Miss.matched).toBe(false);

    const t2Hit = await searchPatchInWindow(
      shiftedScene,
      crop.buffer,
      { width: 480, height: 320 },
      0.88
    );
    expect(t2Hit.matched).toBe(true);
    expect(t2Hit.norm_x).toBeCloseTo(270 / 480, 1);
    expect(t2Hit.norm_y).toBeCloseTo(190 / 320, 1);

    // Completely different button text & color pattern -> Tier 2 misses cleanly
    const mutatedScene = await renderButtonScene(480, 320, {
      x: 200,
      y: 168,
      w: 140,
      h: 44,
      label: "XXXXX",
      fill: "#f6f4ef",
    });
    const t2Miss = await searchPatchInWindow(
      mutatedScene,
      crop.buffer,
      { width: 480, height: 320 },
      0.88
    );
    expect(t2Miss.matched).toBe(false);
  });

  it("rejects ambiguous duplicate buttons and solid flat patches", async () => {
    const dupScene = await renderButtonScene(
      480,
      320,
      { x: 40, y: 48, w: 120, h: 44, label: "Confirm" },
      [{ x: 260, y: 48, w: 120, h: 44, label: "Confirm" }]
    );
    const crop = await cropVisualPatch(dupScene, {
      normX: 100 / 480,
      normY: 70 / 320,
      box: [36 / 480, 44 / 320, 164 / 480, 96 / 320],
    });
    const ambiguous = await searchPatchInWindow(
      dupScene,
      crop.buffer,
      { width: 480, height: 320 },
      0.88,
      0.08
    );
    expect(ambiguous.matched).toBe(false);
    expect(ambiguous.reason).toContain("ambiguous_match");

    const flatPatch = await sharp({
      create: {
        width: 80,
        height: 40,
        channels: 4,
        background: { r: 200, g: 200, b: 200, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const flatRes = await searchPatchInWindow(
      dupScene,
      flatPatch,
      { width: 480, height: 320 },
      0.88
    );
    expect(flatRes.matched).toBe(false);
    expect(flatRes.reason).toBe("flat_patch_rejected");
  });
});

describe("renderHtmlReport", () => {
  it("renders a self-contained HTML report with deduped images, WCAG/ARIA attributes, responsive wrappers, path containment, and zero inline style or thick left borders", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskqa-html-"));
    try {
      const runDir = path.join(tmpDir, ".qa-runs", "run-1");
      fs.mkdirSync(path.join(runDir, "screenshots"), { recursive: true });
      const shot = await renderButtonScene(320, 200, {
        x: 40,
        y: 40,
        w: 120,
        h: 44,
        label: "Open",
      });
      fs.writeFileSync(
        path.join(runDir, "screenshots", "step-01-open-before.png"),
        shot
      );
      fs.writeFileSync(
        path.join(runDir, "screenshots", "step-01-open-after.png"),
        shot
      );
      // Outside-runDir secret file must NOT be embedded via traversal
      const outsidePng = path.join(tmpDir, "outside.png");
      fs.writeFileSync(outsidePng, await renderButtonScene(120, 80, { x: 10, y: 10, w: 60, h: 30, label: "SECRET" }));

      const html = renderHtmlReport({
        summary: {
          run_id: "run-1",
          suite: "demo",
          mode: "replay_strict",
          status: "passed",
          exit_code: 0,
          duration_ms: 412,
          llm_calls: 0,
          vlm_base_url: null,
          vlm_model: null,
          tiers_used: ["visual_anchor"],
          steps: [{ id: "open", tier: "visual_anchor", ok: true }],
          assertions: [
            { id: "alive", type: "process_alive", ok: true, detail: "running" },
          ],
          visual_bug: null,
          patch_path: null,
          report_path: ".qa-runs/run-1/report.html",
        },
        timeline: {
          version: 2,
          run_id: "run-1",
          suite: "demo",
          mode: "replay_strict",
          steps: [
            {
              step_id: "open",
              action: "click",
              prompt: "Open button",
              tier: "visual_anchor",
              ok: true,
              duration_ms: 120,
              match_score: 0.99,
              clicked_norm_x: 0.31,
              clicked_norm_y: 0.31,
              target_box: [0.125, 0.2, 0.5, 0.42],
              before_screenshot: "screenshots/step-01-open-before.png",
              after_screenshot: "screenshots/step-01-open-after.png",
              annotated_screenshot: "../../outside.png",
              reasoning: "Matched cached visual anchor.",
            },
          ],
        },
        patch: null,
        stderrTail: "no warnings\n",
        runDir,
      });

      expect(html).toContain("data:image/png;base64,");
      expect(html).toContain("prefers-color-scheme: dark");
      expect(html).toContain('role="group"');
      expect(html).toContain('scope="col"');
      expect(html).toContain("max-width: 72ch;");
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('class="table-scroll"');
      expect(html).toContain('decoding="async"');
      expect(html).toContain("::-webkit-details-marker");
      expect(html).toContain('role="region"');
      expect(html).toContain('forced-colors: active');
      expect(html).toContain('min-width: 560px;');
      expect(html).toContain('box-sizing: content-box;');
      expect(html).not.toContain("border-inline-start: 4px");
      expect(html).not.toContain('style="');

      // Extract embedded DATA JSON and verify deduplication (1 unique image) + traversal rejection
      const dataMatch = html.match(/const DATA = (\{[\s\S]*?\})\s*\n\s*\.replace/);
      const rawJsonMatch = html.match(/const DATA = (\{[\s\S]*?\});\s*\n/);
      expect(dataMatch === null).toBe(true);
      expect(rawJsonMatch).not.toBeNull();
      const embeddedData = JSON.parse(rawJsonMatch![1]!) as {
        images: Record<string, { uri: string; width: number; height: number }>;
        steps: Array<{ beforeKey: string; afterKey: string; annotatedKey: string | null }>;
      };
      expect(Object.keys(embeddedData.images)).toHaveLength(1);
      expect(embeddedData.steps[0]?.beforeKey).toBe(embeddedData.steps[0]?.afterKey);
      expect(embeddedData.steps[0]?.annotatedKey).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
