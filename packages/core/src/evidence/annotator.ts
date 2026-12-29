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
    const color = ann.color ?? "#ef4444";
    const safeLabel = escapeXml(ann.label.slice(0, 96));
    const pillWidth = Math.min(
      width - 24,
      Math.max(120, safeLabel.length * 8 + 20)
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
        `<text x="${labelX + 10}" y="${labelY + 16}" font-family="sans-serif" font-size="13" font-weight="bold" fill="#ffffff">${safeLabel}</text>`
      );
    } else {
      const bx = 12;
      const by = Math.min(bannerY, Math.max(4, height - pillHeight - 4));
      svgParts.push(
        `<rect x="${bx}" y="${by}" width="${pillWidth}" height="${pillHeight}" fill="${color}" fill-opacity="0.92" rx="4" />`,
        `<text x="${bx + 10}" y="${by + 16}" font-family="sans-serif" font-size="13" font-weight="bold" fill="#ffffff">${safeLabel}</text>`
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
