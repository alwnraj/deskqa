import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  annotateScreenshot,
  buildAnnotationSvg,
  computePillWidth,
  pickReadableTextColor,
} from "../evidence/annotator.js";

interface PillRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function extractPillRects(svg: string): PillRect[] {
  const withoutDefs = svg.replace(/<defs>[\s\S]*?<\/defs>/g, "");
  const rects: PillRect[] = [];
  const rectRegex = /<rect\s+([^>]+?)\/>/g;
  for (const match of withoutDefs.matchAll(rectRegex)) {
    const attrs = match[1] ?? "";
    if (attrs.includes("stroke=")) {
      continue;
    }
    const getNum = (name: string): number => {
      const m = attrs.match(new RegExp(`${name}="([0-9.-]+)"`));
      return m ? Number(m[1]) : NaN;
    };
    rects.push({
      x: getNum("x"),
      y: getNum("y"),
      width: getNum("width"),
      height: getNum("height"),
    });
  }
  return rects;
}

function rectsOverlap(a: PillRect, b: PillRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function assertNoPillOverlaps(rects: PillRect[]): void {
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      expect(rectsOverlap(rects[i]!, rects[j]!)).toBe(false);
    }
  }
}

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
        color: "#b91c1c",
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

  it("picks WCAG-readable foreground ink for light and dark badge fills", () => {
    expect(pickReadableTextColor("#b91c1c")).toBe("#fcfbf8");
    expect(pickReadableTextColor("#b45309")).toBe("#fcfbf8");
    expect(pickReadableTextColor("#047857")).toBe("#fcfbf8");
    expect(pickReadableTextColor("#f59e0b")).toBe("#1c1a17");
    expect(pickReadableTextColor("#facc15")).toBe("#1c1a17");
    expect(pickReadableTextColor("#111")).toBe("#fcfbf8");
    expect(pickReadableTextColor("invalid")).toBe("#fcfbf8");
  });

  it("computes wider pill widths for CJK/emoji labels and clamps on tiny canvases", () => {
    const cjkLabel = "エラー: 保存できません";
    const asciiSameCodePoints = "Error: saved";
    expect(Array.from(cjkLabel).length).toBe(Array.from(asciiSameCodePoints).length);

    const cjkWidth = computePillWidth(cjkLabel, 600);
    const asciiWidth = computePillWidth(asciiSameCodePoints, 600);
    expect(cjkWidth).toBeGreaterThan(asciiWidth);
    // 9 wide CJK chars (2 units each) + 3 narrow chars = 21 display units
    expect(cjkWidth).toBeGreaterThanOrEqual(Math.ceil(21 * 7.3 + 20));

    const astralEmojiLabel = "🚨 Failed step";
    const bmpEmojiLabel = "⚠ Failed step";
    const asciiEmojiLen = "! Failed step";
    expect(Array.from(astralEmojiLabel).length).toBe(Array.from(asciiEmojiLen).length);
    expect(Array.from(bmpEmojiLabel).length).toBe(Array.from(asciiEmojiLen).length);

    const asciiEmojiWidth = computePillWidth(asciiEmojiLen, 600);
    expect(computePillWidth(astralEmojiLabel, 600)).toBeGreaterThan(asciiEmojiWidth);
    expect(computePillWidth(bmpEmojiLabel, 600)).toBeGreaterThan(asciiEmojiWidth);
    // Variation-selector emoji (U+26A0 U+FE0F) preserves full 2x width for U+26A0
    expect(computePillWidth("⚠️ Failed step", 600)).toBe(
      computePillWidth("⚠ Failed step", 600)
    );

    // Tiny-canvas maxWidth clamping
    expect(
      computePillWidth("Very long annotation label that exceeds canvas", 56)
    ).toBe(56);
    const tinySvg = buildAnnotationSvg(64, 48, [
      {
        box: [0.1, 0.1, 0.8, 0.8],
        label: "Very long annotation label that exceeds canvas",
        color: "#ef4444",
      },
    ]);
    const tinyPills = extractPillRects(tinySvg);
    expect(tinyPills).toHaveLength(1);
    expect(tinyPills[0]!.width).toBeLessThanOrEqual(56);
    expect(tinyPills[0]!.x + tinyPills[0]!.width).toBeLessThanOrEqual(64);
  });

  it("avoids pill collisions between banners and top-edge boxes in both orders and stacked boxes", async () => {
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

    const topEdgeBox = {
      box: [0.02, 0.01, 0.4, 0.2] as [number, number, number, number],
      label: "Top-edge box (y1 < 30)",
      color: "#ef4444",
    };
    const topBanner = {
      box: null,
      label: "ASSERTION FAILED: top-left banner",
      color: "#b91c1c",
    };

    const svgBoxThenBanner = buildAnnotationSvg(640, 480, [
      topEdgeBox,
      topBanner,
    ]);
    const pillsBoxThenBanner = extractPillRects(svgBoxThenBanner);
    expect(pillsBoxThenBanner).toHaveLength(2);
    assertNoPillOverlaps(pillsBoxThenBanner);

    const svgBannerThenBox = buildAnnotationSvg(640, 480, [
      topBanner,
      topEdgeBox,
    ]);
    const pillsBannerThenBox = extractPillRects(svgBannerThenBox);
    expect(pillsBannerThenBox).toHaveLength(2);
    assertNoPillOverlaps(pillsBannerThenBox);

    const stackedTopBoxes = [
      {
        box: [0.02, 0.01, 0.4, 0.2] as [number, number, number, number],
        label: "First top-left box",
        color: "#ef4444",
      },
      {
        box: [0.03, 0.02, 0.42, 0.22] as [number, number, number, number],
        label: "Second top-left box",
        color: "#f59e0b",
      },
    ];
    const svgStacked = buildAnnotationSvg(640, 480, stackedTopBoxes);
    const pillsStacked = extractPillRects(svgStacked);
    expect(pillsStacked).toHaveLength(2);
    assertNoPillOverlaps(pillsStacked);

    for (const annotations of [
      [topEdgeBox, topBanner],
      [topBanner, topEdgeBox],
      stackedTopBoxes,
    ]) {
      const png = await annotateScreenshot(basePng, annotations);
      expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const meta = await sharp(png).metadata();
      expect(meta.width).toBe(640);
      expect(meta.height).toBe(480);
    }
  });

  it("clips pill text, renders opaque banners, sanitizes non-hex colors, adjusts mid-luminance fills for AA, and scales font on HiDPI", () => {
    const svg = buildAnnotationSvg(2560, 1440, [
      { box: null, label: "Banner warning", color: "#b45309" },
      { box: [0.1, 0.1, 0.3, 0.3], label: "Mid gray", color: "#808080" },
      { box: [0.4, 0.1, 0.6, 0.3], label: "Unsafe color", color: 'red" onclick="x' },
    ]);
    expect(svg).toContain("<clipPath");
    expect(svg).toContain('clip-path="url(#deskqa-pill-clip-0)"');
    expect(svg).toContain('fill-opacity="1"');
    expect(svg).toContain('font-size="24"');
    expect(svg).not.toContain('onclick=');
    // Mid-luminance #808080 must be shifted on the solid label pill AND box stroke/tint
    expect(svg).not.toContain('fill="#808080"');
    expect(svg).not.toContain('stroke="#808080"');
    // Double-halo (#1c1a17 + #fcfbf8) guarantees >= 4.10:1 against any RGB pixel
    expect(svg).toContain('fill="none" stroke="#1c1a17"');
    expect(svg).toContain('fill="none" stroke="#fcfbf8"');
  });

  it("strips ANSI CSI, control chars, and lone surrogates, normalizes/clamps boxes, layers pills above boxes, and evicts colliding overflow pills", () => {
    const svg = buildAnnotationSvg(640, 480, [
      {
        box: [0.8, 0.7, 0.2, 0.1],
        label: "ANSI \u001b[31m\u001b[?25l\u001b]0;title\u0007\u009b32m\u009d0;osc\u0007\u001b]8;;https://evil.example\u009cerr\u0000\u007F\u0085\uD800ok",
        color: "#a91d22",
      },
    ]);
    expect(svg).not.toContain("\u001b");
    expect(svg).not.toContain("[31m");
    expect(svg).not.toContain("?25l");
    expect(svg).not.toContain("title");
    expect(svg).not.toContain("32m");
    expect(svg).not.toContain("osc");
    expect(svg).not.toContain("https://evil.example");
    expect(svg).not.toContain("\u0000");
    expect(svg).not.toContain("\u007F");
    expect(svg).not.toContain("\u0085");
    expect(svg).not.toContain("\uD800");
    expect(svg).toContain("ANSI errok");
    // Inverted [0.8,0.7,0.2,0.1] normalized to x=128, y=48, width=384, height=288
    expect(svg).toContain('x="128" y="48" width="384" height="288"');

    // Degenerate [1,1,1,1] box must stay within viewBox bounds
    const cornerSvg = buildAnnotationSvg(400, 300, [
      { box: [1, 1, 1, 1], label: "Corner", color: "#a91d22" },
    ]);
    const cornerBox = cornerSvg.match(/<rect x="([0-9.]+)" y="([0-9.]+)" width="([0-9.]+)" height="([0-9.]+)" fill="none" stroke="#1c1a17"/);
    expect(cornerBox).not.toBeNull();
    expect(Number(cornerBox![1]) + Number(cornerBox![3])).toBeLessThanOrEqual(400);
    expect(Number(cornerBox![2]) + Number(cornerBox![4])).toBeLessThanOrEqual(300);

    // Ultra-narrow canvas omits unreadable text pills while keeping box stroke
    const tiny = buildAnnotationSvg(20, 16, [
      { box: [0, 0, 1, 1], label: "Tiny", color: "#a91d22" },
    ]);
    expect(tiny).toContain("<svg");
    expect(extractPillRects(tiny)).toHaveLength(0);

    // Aligned findSlot column packing on 400x100 packs next column tightly (no ~76px gap)
    const packed = buildAnnotationSvg(
      400,
      100,
      Array.from({ length: 6 }, (_, idx) => ({
        box: null,
        label: `B${idx}`,
        color: "#a91d22",
      }))
    );
    const packedPills = extractPillRects(packed);
    const colXs = Array.from(new Set(packedPills.map((p) => p.x))).sort((a, b) => a - b);
    expect(colXs.length).toBeGreaterThanOrEqual(2);
    expect(colXs[1]! - colXs[0]!).toBeLessThanOrEqual(90);

    // Saturated 400x100 (20 banners) and 200x150 (10 clustered boxes):
    // zero pill overlaps INCLUDING "+N more" badge, and pills render strictly after boxes
    const saturatedBanners = buildAnnotationSvg(
      400,
      100,
      Array.from({ length: 20 }, (_, idx) => ({
        box: null,
        label: `B${idx}`,
        color: "#a91d22",
      }))
    );
    expect(saturatedBanners).toContain("more</text>");
    assertNoPillOverlaps(extractPillRects(saturatedBanners));

    const saturatedBoxes = buildAnnotationSvg(
      200,
      150,
      Array.from({ length: 10 }, (_, idx) => ({
        box: [0.05 + idx * 0.03, 0.05 + idx * 0.03, 0.55 + idx * 0.03, 0.45 + idx * 0.03] as [number, number, number, number],
        label: `pill-${idx}-label`,
        color: idx % 2 === 0 ? "#808080" : "#184e77",
      }))
    );
    expect(saturatedBoxes).toContain("more</text>");
    assertNoPillOverlaps(extractPillRects(saturatedBoxes));
    const lastBoxIdx = saturatedBoxes.lastIndexOf('fill-opacity="0.14"');
    const firstTextIdx = saturatedBoxes.indexOf("<text ");
    expect(firstTextIdx).toBeGreaterThan(lastBoxIdx);
  });
});
