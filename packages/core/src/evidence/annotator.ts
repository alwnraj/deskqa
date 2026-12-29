import sharp from "sharp";
import { WARM_INK_DARK, WARM_PARCHMENT_LIGHT } from "./theme-tokens.js";

export interface ScreenshotAnnotation {
  box?: [number, number, number, number] | null;
  label: string;
  color?: string;
}

const DEFAULT_BADGE_BG = "#a91d22";

function sanitizeLabelText(str: string): string {
  return str
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g, "")
    .replace(/(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/g, "")
    .replace(
      /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g,
      ""
    );
}

function escapeXml(str: string): string {
  return sanitizeLabelText(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) {
    return 0;
  }
  return Math.min(1, Math.max(0, n));
}

function normalizeHexColor(rawColor: string | undefined): string | null {
  if (!rawColor) {
    return null;
  }
  const cleaned = rawColor.trim().replace(/^#/, "");
  const expanded =
    cleaned.length === 3
      ? cleaned
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : cleaned;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    return null;
  }
  return `#${expanded.toLowerCase()}`;
}

function hexToRgb(hexColor: string): [number, number, number] | null {
  const norm = normalizeHexColor(hexColor);
  if (!norm) {
    return null;
  }
  return [
    parseInt(norm.slice(1, 3), 16),
    parseInt(norm.slice(3, 5), 16),
    parseInt(norm.slice(5, 7), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.min(255, Math.max(0, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function relativeLuminance(hexColor: string): number | null {
  const rgb = hexToRgb(hexColor);
  if (!rgb) {
    return null;
  }
  const toLinear = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * toLinear(rgb[0]) +
    0.7152 * toLinear(rgb[1]) +
    0.0722 * toLinear(rgb[2])
  );
}

function contrastRatio(lumA: number, lumB: number): number {
  const light = Math.max(lumA, lumB);
  const dark = Math.min(lumA, lumB);
  return (light + 0.05) / (dark + 0.05);
}

export function pickReadableTextColor(bgHex: string): string {
  const bgLum = relativeLuminance(bgHex);
  if (bgLum === null) {
    return WARM_PARCHMENT_LIGHT;
  }
  const lightLum = relativeLuminance(WARM_PARCHMENT_LIGHT) ?? 0.96;
  const darkLum = relativeLuminance(WARM_INK_DARK) ?? 0.01;
  return contrastRatio(bgLum, darkLum) > contrastRatio(bgLum, lightLum)
    ? WARM_INK_DARK
    : WARM_PARCHMENT_LIGHT;
}

/**
 * Ensures any valid hex badge fill achieves >= 4.5:1 WCAG AA contrast against
 * the chosen Warm Ink or Warm Parchment text ink by nudging mid-luminance
 * colors slightly darker or lighter when needed.
 */
function ensureAaPillColor(bgHex: string, textColor: string): string {
  const textLum = relativeLuminance(textColor) ?? 0.96;
  let current = normalizeHexColor(bgHex) ?? DEFAULT_BADGE_BG;
  let bgLum = relativeLuminance(current);
  if (bgLum === null) {
    return DEFAULT_BADGE_BG;
  }
  if (contrastRatio(bgLum, textLum) >= 4.5) {
    return current;
  }
  const rgb = hexToRgb(current)!;
  const darken = textColor === WARM_PARCHMENT_LIGHT;
  for (let step = 1; step <= 10; step += 1) {
    const t = step * 0.06;
    const candidate = darken
      ? rgbToHex(rgb[0] * (1 - t), rgb[1] * (1 - t), rgb[2] * (1 - t))
      : rgbToHex(
          rgb[0] + (252 - rgb[0]) * t,
          rgb[1] + (251 - rgb[1]) * t,
          rgb[2] + (248 - rgb[2]) * t
        );
    bgLum = relativeLuminance(candidate) ?? 0;
    if (contrastRatio(bgLum, textLum) >= 4.5) {
      return candidate;
    }
    current = candidate;
  }
  return current;
}

interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(a: PlacedRect, b: PlacedRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function isWideCodePoint(cp: number): boolean {
  if (cp > 0xffff) {
    return true;
  }
  if (
    (cp >= 0x2300 && cp <= 0x23ff) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x2b50 && cp <= 0x2b55)
  ) {
    return true;
  }
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6)
  );
}

export function computePillWidth(
  label: string,
  maxWidth: number,
  fontScale = 1
): number {
  const truncated = Array.from(label).slice(0, 96);
  let units = 0;
  for (const ch of truncated) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) {
      continue;
    }
    units += isWideCodePoint(cp) ? 2 : 1;
  }
  const bound = Math.max(0, maxWidth);
  return Math.min(
    bound,
    Math.max(Math.round(72 * fontScale), Math.ceil(units * 7.7 * fontScale + 22 * fontScale))
  );
}

interface PlacedPill {
  rect: PlacedRect;
  defXml: string;
  svgXml: string;
}

export function buildAnnotationSvg(
  width: number,
  height: number,
  annotations: ScreenshotAnnotation[]
): string {
  const boxParts: string[] = [];
  const placedPills: PlacedPill[] = [];
  const fontScale = Math.max(1, Math.min(3, width / 1280));
  const fontSize = Math.round(12 * fontScale);
  const pillHeight = Math.round(24 * fontScale);
  const padX = Math.round(10 * fontScale);
  const edgePad = Math.round(4 * fontScale);
  const pillGap = Math.round(4 * fontScale);
  const bannerGap = Math.round(8 * fontScale);
  const textBaselineOffset = Math.round(16 * fontScale);
  const boxStroke = Math.max(2, Math.round(3 * fontScale));
  const boxMidHalo = boxStroke + Math.round(2 * fontScale);
  const boxOuterHalo = boxStroke + Math.round(4 * fontScale);
  const pillRadius = Math.round(4 * fontScale);
  const maxWidth =
    width >= Math.round(96 * fontScale)
      ? width - Math.round(24 * fontScale)
      : Math.max(0, width - edgePad * 2);
  const minTextWidth = Math.round(32 * fontScale);
  const maxY = Math.max(edgePad, height - pillHeight - edgePad);
  let bannerY = Math.round(12 * fontScale);
  let overflowCount = 0;

  const overlapsPlaced = (candidate: PlacedRect): boolean =>
    placedPills.some((p) => overlaps(candidate, p.rect));

  const findSlot = (
    preferredX: number,
    preferredY: number,
    pillWidth: number,
    maxX: number,
    preferAboveOnCollide: boolean
  ): { x: number; y: number } | null => {
    const stepX = Math.max(pillWidth + Math.round(6 * fontScale), Math.round(40 * fontScale));
    const colCandidates: number[] = [preferredX];
    for (let x = preferredX + stepX; x <= maxX; x += stepX) {
      colCandidates.push(x);
    }
    for (let x = preferredX - stepX; x >= edgePad; x -= stepX) {
      colCandidates.push(x);
    }
    if (maxX > edgePad && !colCandidates.some((cx) => Math.abs(cx - maxX) <= 4)) {
      colCandidates.push(maxX);
    }
    if (!colCandidates.some((cx) => Math.abs(cx - edgePad) <= 4)) {
      colCandidates.push(edgePad);
    }

    for (let ci = 0; ci < colCandidates.length; ci += 1) {
      const cx = Math.min(maxX, Math.max(edgePad, colCandidates[ci]!));
      let cy = ci === 0 ? Math.min(maxY, Math.max(edgePad, preferredY)) : edgePad;
      let guard = 0;
      while (guard < 256) {
        guard += 1;
        const candidate: PlacedRect = {
          x: cx,
          y: cy,
          width: pillWidth,
          height: pillHeight,
        };
        const colliding = placedPills
          .filter((p) => overlaps(candidate, p.rect))
          .map((p) => p.rect);
        if (colliding.length === 0) {
          return { x: cx, y: cy };
        }
        const nextY = Math.max(...colliding.map((r) => r.y + r.height + pillGap));
        if (nextY <= maxY) {
          cy = nextY;
          continue;
        }
        if (preferAboveOnCollide && ci === 0) {
          const aboveY = Math.min(...colliding.map((r) => r.y)) - pillHeight - pillGap;
          if (
            aboveY >= edgePad &&
            !overlapsPlaced({ x: cx, y: aboveY, width: pillWidth, height: pillHeight })
          ) {
            return { x: cx, y: aboveY };
          }
        }
        break;
      }
    }
    return null;
  };

  for (let i = 0; i < annotations.length; i += 1) {
    const ann = annotations[i]!;
    const rawSafeColor = normalizeHexColor(ann.color) ?? DEFAULT_BADGE_BG;
    const textColor = pickReadableTextColor(rawSafeColor);
    const pillFill = ensureAaPillColor(rawSafeColor, textColor);
    const cleanLabel = Array.from(sanitizeLabelText(ann.label)).slice(0, 96).join("");
    const safeLabel = escapeXml(cleanLabel);
    const pillWidth = computePillWidth(cleanLabel, maxWidth, fontScale);
    const maxX = Math.max(edgePad, width - pillWidth - edgePad);
    const clipId = `deskqa-pill-clip-${i}`;
    const canDrawPill =
      maxWidth >= minTextWidth && pillWidth >= 8 && height >= pillHeight + edgePad * 2;

    if (ann.box && ann.box.length === 4) {
      const [rawX1, rawY1, rawX2, rawY2] = ann.box;
      const nx1 = Math.min(clamp01(rawX1), clamp01(rawX2));
      const nx2 = Math.max(clamp01(rawX1), clamp01(rawX2));
      const ny1 = Math.min(clamp01(rawY1), clamp01(rawY2));
      const ny2 = Math.max(clamp01(rawY1), clamp01(rawY2));
      const inset = boxOuterHalo / 2;
      const maxXStart = Math.max(inset, width - inset - 4);
      const maxYStart = Math.max(inset, height - inset - 4);
      const x1 = Math.round(Math.min(Math.max(inset, nx1 * width), maxXStart));
      const y1 = Math.round(Math.min(Math.max(inset, ny1 * height), maxYStart));
      const x2 = Math.round(Math.min(Math.max(inset, nx2 * width), Math.max(inset, width - inset)));
      const y2 = Math.round(Math.min(Math.max(inset, ny2 * height), Math.max(inset, height - inset)));
      const maxBw = Math.max(0, width - x1 - inset);
      const maxBh = Math.max(0, height - y1 - inset);
      const bw = Math.min(maxBw, Math.max(Math.min(4, maxBw), x2 - x1));
      const bh = Math.min(maxBh, Math.max(Math.min(4, maxBh), y2 - y1));

      // Double-halo (#1c1a17 + #fcfbf8, 16.78:1) guarantees >= 4.10:1 against ANY RGB pixel
      boxParts.push(
        `<rect x="${x1}" y="${y1}" width="${bw}" height="${bh}" fill="none" stroke="${WARM_INK_DARK}" stroke-width="${boxOuterHalo}" rx="${pillRadius}" />`,
        `<rect x="${x1}" y="${y1}" width="${bw}" height="${bh}" fill="none" stroke="${WARM_PARCHMENT_LIGHT}" stroke-width="${boxMidHalo}" rx="${pillRadius}" />`,
        `<rect x="${x1}" y="${y1}" width="${bw}" height="${bh}" fill="${pillFill}" fill-opacity="0.14" stroke="${pillFill}" stroke-width="${boxStroke}" rx="${pillRadius}" />`
      );

      if (canDrawPill) {
        const labelX = Math.min(Math.max(edgePad, x1), maxX);
        const preferredY = Math.min(
          maxY,
          Math.max(edgePad, y1 >= pillHeight + pillGap + 2 ? y1 - pillHeight - pillGap : y1 + pillGap)
        );
        const slot = findSlot(labelX, preferredY, pillWidth, maxX, true);
        if (!slot) {
          overflowCount += 1;
          continue;
        }
        const clipW = Math.max(0, pillWidth - padX);
        placedPills.push({
          rect: { x: slot.x, y: slot.y, width: pillWidth, height: pillHeight },
          defXml: `<clipPath id="${clipId}"><rect x="${slot.x}" y="${slot.y}" width="${clipW}" height="${pillHeight}" /></clipPath>`,
          svgXml: `<rect x="${slot.x}" y="${slot.y}" width="${pillWidth}" height="${pillHeight}" fill="${pillFill}" rx="${pillRadius}" /><text x="${slot.x + padX}" y="${slot.y + textBaselineOffset}" clip-path="url(#${clipId})" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="${fontSize}" font-weight="700" fill="${textColor}">${safeLabel}</text>`,
        });
      }
    } else if (canDrawPill) {
      const bx = Math.min(Math.round(12 * fontScale), maxX);
      const preferredY = Math.min(bannerY, maxY);
      const slot = findSlot(bx, preferredY, pillWidth, maxX, false);
      if (!slot) {
        overflowCount += 1;
        continue;
      }
      const clipW = Math.max(0, pillWidth - padX);
      placedPills.push({
        rect: { x: slot.x, y: slot.y, width: pillWidth, height: pillHeight },
        defXml: `<clipPath id="${clipId}"><rect x="${slot.x}" y="${slot.y}" width="${clipW}" height="${pillHeight}" /></clipPath>`,
        svgXml: `<rect x="${slot.x}" y="${slot.y}" width="${pillWidth}" height="${pillHeight}" fill="${pillFill}" fill-opacity="1" rx="${pillRadius}" /><text x="${slot.x + padX}" y="${slot.y + textBaselineOffset}" clip-path="url(#${clipId})" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="${fontSize}" font-weight="700" fill="${textColor}">${safeLabel}</text>`,
      });
      bannerY = Math.max(bannerY, slot.y) + pillHeight + bannerGap;
    }
  }

  let overflowDefXml = "";
  let overflowSvgXml = "";
  if (overflowCount > 0 && maxWidth >= minTextWidth && height >= pillHeight + edgePad * 2) {
    let moreLabel = "";
    let moreWidth = 0;
    let moreX = edgePad;
    const moreY = maxY;
    // Evict any placed pills colliding with the bottom-right "+N more" badge until stable
    for (let pass = 0; pass < 32; pass += 1) {
      moreLabel = `+${overflowCount} more`;
      moreWidth = computePillWidth(moreLabel, maxWidth, fontScale);
      moreX = Math.max(edgePad, width - moreWidth - edgePad);
      const moreRect: PlacedRect = {
        x: moreX,
        y: moreY,
        width: moreWidth,
        height: pillHeight,
      };
      let evicted = 0;
      for (let i = placedPills.length - 1; i >= 0; i -= 1) {
        if (overlaps(moreRect, placedPills[i]!.rect)) {
          placedPills.splice(i, 1);
          evicted += 1;
        }
      }
      overflowCount += evicted;
      if (evicted === 0) break;
    }
    const moreFill = ensureAaPillColor(DEFAULT_BADGE_BG, WARM_PARCHMENT_LIGHT);
    const moreClipId = "deskqa-pill-clip-overflow";
    overflowDefXml = `<clipPath id="${moreClipId}"><rect x="${moreX}" y="${moreY}" width="${Math.max(0, moreWidth - padX)}" height="${pillHeight}" /></clipPath>`;
    overflowSvgXml = `<rect x="${moreX}" y="${moreY}" width="${moreWidth}" height="${pillHeight}" fill="${moreFill}" fill-opacity="1" rx="${pillRadius}" /><text x="${moreX + padX}" y="${moreY + textBaselineOffset}" clip-path="url(#${moreClipId})" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="${fontSize}" font-weight="700" fill="${WARM_PARCHMENT_LIGHT}">${escapeXml(moreLabel)}</text>`;
  }

  const allDefs = placedPills.map((p) => p.defXml);
  if (overflowDefXml) allDefs.push(overflowDefXml);
  const pillParts = placedPills.map((p) => p.svgXml);
  if (overflowSvgXml) pillParts.push(overflowSvgXml);
  const defsBlock = allDefs.length > 0 ? `<defs>${allDefs.join("")}</defs>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${defsBlock}${boxParts.join("")}${pillParts.join("")}</svg>`;
}

export async function annotateScreenshot(
  pngBuffer: Buffer,
  annotations: ScreenshotAnnotation[]
): Promise<Buffer> {
  const image = sharp(pngBuffer);
  const meta = await image.metadata();
  const width = meta.width && meta.width > 0 ? meta.width : 1280;
  const height = meta.height && meta.height > 0 ? meta.height : 800;

  if (annotations.length === 0) {
    return image.png().toBuffer();
  }

  const svgOverlay = buildAnnotationSvg(width, height, annotations);

  return sharp(pngBuffer)
    .composite([{ input: Buffer.from(svgOverlay, "utf8"), top: 0, left: 0 }])
    .png()
    .toBuffer();
}
