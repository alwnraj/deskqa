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

  const svgParts: string[] = [];
  let bannerY = 12;

  for (const ann of annotations) {
    const color = ann.color ?? "#b91c1c";
    const textColor = pickReadableTextColor(color);
    const rawLabel = ann.label.slice(0, 96);
    const safeLabel = escapeXml(rawLabel);
    const pillWidth = Math.min(
      width - 24,
      Math.max(72, Math.ceil(rawLabel.length * 7.3 + 20))
    );
    const pillHeight = 24;

    if (ann.box && ann.box.length === 4) {
      const [nx1, ny1, nx2, ny2] = ann.box;
      const x1 = Math.round(clamp01(nx1) * width);
      const y1 = Math.round(clamp01(ny1) * height);
      const x2 = Math.round(clamp01(nx2) * width);
      const y2 = Math.round(clamp01(ny2) * height);
      const bw = Math.max(4, x2 - x1);
      const bh = Math.max(4, y2 - y1);

      const labelY = y1 >= pillHeight + 6 ? y1 - pillHeight - 4 : y1 + 4;
      const labelX = Math.min(Math.max(4, x1), Math.max(4, width - pillWidth - 4));

      svgParts.push(
        `<rect x="${x1}" y="${y1}" width="${bw}" height="${bh}" fill="${color}" fill-opacity="0.14" stroke="${color}" stroke-width="3" rx="4" />`,
        `<rect x="${labelX}" y="${labelY}" width="${pillWidth}" height="${pillHeight}" fill="${color}" rx="4" />`,
        `<text x="${labelX + 10}" y="${labelY + 16}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12" font-weight="700" fill="${textColor}">${safeLabel}</text>`
      );
    } else {
      const bx = 12;
      const by = Math.min(bannerY, Math.max(4, height - pillHeight - 4));
      svgParts.push(
        `<rect x="${bx}" y="${by}" width="${pillWidth}" height="${pillHeight}" fill="${color}" fill-opacity="0.94" rx="4" />`,
        `<text x="${bx + 10}" y="${by + 16}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12" font-weight="700" fill="${textColor}">${safeLabel}</text>`
      );
      bannerY += pillHeight + 8;
    }
  }

  const svgOverlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svgParts.join("")}</svg>`;

  return sharp(pngBuffer)
    .composite([{ input: Buffer.from(svgOverlay, "utf8"), top: 0, left: 0 }])
    .png()
    .toBuffer();
}
