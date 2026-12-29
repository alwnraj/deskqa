import sharp from "sharp";

export interface ScreenshotAnnotation {
  box?: [number, number, number, number] | null;
  label: string;
  color?: string;
}

function escapeXml(str: string): string {
  return str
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

function relativeLuminance(hexColor: string): number | null {
  const cleaned = hexColor.trim().replace(/^#/, "");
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
  const r = parseInt(expanded.slice(0, 2), 16) / 255;
  const g = parseInt(expanded.slice(2, 4), 16) / 255;
  const b = parseInt(expanded.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(lumA: number, lumB: number): number {
  const light = Math.max(lumA, lumB);
  const dark = Math.min(lumA, lumB);
  return (light + 0.05) / (dark + 0.05);
}

export function pickReadableTextColor(bgHex: string): string {
  const bgLum = relativeLuminance(bgHex);
  if (bgLum === null) {
    return "#ffffff";
  }
  const whiteLum = 1.0;
  const darkLum = relativeLuminance("#111827") ?? 0.008;
  return contrastRatio(bgLum, darkLum) > contrastRatio(bgLum, whiteLum)
    ? "#111827"
    : "#ffffff";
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

export function computePillWidth(label: string, maxWidth: number): number {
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
  return Math.min(bound, Math.max(72, Math.ceil(units * 7.3 + 20)));
}

export function buildAnnotationSvg(
  width: number,
  height: number,
  annotations: ScreenshotAnnotation[]
): string {
  const svgParts: string[] = [];
  const placedRects: PlacedRect[] = [];
  const pillHeight = 24;
  const maxWidth = width >= 96 ? width - 24 : Math.max(24, width - 8);
  const maxY = Math.max(4, height - pillHeight - 4);
  let bannerY = 12;

  for (const ann of annotations) {
    const color = ann.color ?? "#b91c1c";
    const textColor = pickReadableTextColor(color);
    const rawLabel = Array.from(ann.label).slice(0, 96).join("");
    const safeLabel = escapeXml(rawLabel);
    const pillWidth = computePillWidth(rawLabel, maxWidth);
    const maxX = Math.max(4, width - pillWidth - 4);

    if (ann.box && ann.box.length === 4) {
      const [nx1, ny1, nx2, ny2] = ann.box;
      const x1 = Math.round(clamp01(nx1) * width);
      const y1 = Math.round(clamp01(ny1) * height);
      const x2 = Math.round(clamp01(nx2) * width);
      const y2 = Math.round(clamp01(ny2) * height);
      const bw = Math.max(4, x2 - x1);
      const bh = Math.max(4, y2 - y1);

      const labelX = Math.min(Math.max(4, x1), maxX);
      let labelY = Math.min(
        maxY,
        Math.max(4, y1 >= pillHeight + 6 ? y1 - pillHeight - 4 : y1 + 4)
      );

      while (true) {
        const candidate: PlacedRect = {
          x: labelX,
          y: labelY,
          width: pillWidth,
          height: pillHeight,
        };
        const colliding = placedRects.filter((r) => overlaps(candidate, r));
        if (colliding.length === 0) {
          break;
        }
        const nextY = Math.max(...colliding.map((r) => r.y + r.height + 4));
        if (nextY <= maxY) {
          labelY = nextY;
          continue;
        }
        const aboveY = Math.min(...colliding.map((r) => r.y)) - pillHeight - 4;
        if (
          aboveY >= 4 &&
          !placedRects.some((r) =>
            overlaps(
              { x: labelX, y: aboveY, width: pillWidth, height: pillHeight },
              r
            )
          )
        ) {
          labelY = aboveY;
        } else {
          labelY = maxY;
        }
        break;
      }

      placedRects.push({
        x: labelX,
        y: labelY,
        width: pillWidth,
        height: pillHeight,
      });

      svgParts.push(
        `<rect x="${x1}" y="${y1}" width="${bw}" height="${bh}" fill="${color}" fill-opacity="0.14" stroke="${color}" stroke-width="3" rx="4" />`,
        `<rect x="${labelX}" y="${labelY}" width="${pillWidth}" height="${pillHeight}" fill="${color}" rx="4" />`,
        `<text x="${labelX + 10}" y="${labelY + 16}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12" font-weight="700" fill="${textColor}">${safeLabel}</text>`
      );
    } else {
      const bx = Math.min(12, maxX);
      let by = Math.min(bannerY, maxY);

      while (true) {
        const candidate: PlacedRect = {
          x: bx,
          y: by,
          width: pillWidth,
          height: pillHeight,
        };
        const colliding = placedRects.filter((r) => overlaps(candidate, r));
        if (colliding.length === 0) {
          break;
        }
        const nextY = Math.max(...colliding.map((r) => r.y + r.height + 4));
        if (nextY <= maxY) {
          by = nextY;
          continue;
        }
        by = maxY;
        break;
      }

      placedRects.push({
        x: bx,
        y: by,
        width: pillWidth,
        height: pillHeight,
      });

      svgParts.push(
        `<rect x="${bx}" y="${by}" width="${pillWidth}" height="${pillHeight}" fill="${color}" fill-opacity="0.94" rx="4" />`,
        `<text x="${bx + 10}" y="${by + 16}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12" font-weight="700" fill="${textColor}">${safeLabel}</text>`
      );
      bannerY = Math.max(bannerY, by) + pillHeight + 8;
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svgParts.join("")}</svg>`;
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
