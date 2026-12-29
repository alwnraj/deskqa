import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { VisualAnchor, WindowSize } from "../schema/cache.js";
import type { NormalizedBox } from "../schema/grounding.js";

const DEFAULT_PATCH_W = 160;
const DEFAULT_PATCH_H = 48;
const MAX_MATCH_EDGE = 640;
const DEFAULT_THRESHOLD = 0.88;
const DEFAULT_MIN_MARGIN = 0.08;
const LOCAL_JITTER_PX = 8;
const NMS_RADIUS_PX = 16;

export interface CropPatchResult {
  target_box: NormalizedBox;
  width: number;
  height: number;
  buffer: Buffer;
}

export interface VisualMatchResult {
  matched: boolean;
  score: number;
  runner_up_score: number;
  margin: number;
  norm_x: number;
  norm_y: number;
  target_box: NormalizedBox;
  reason: string;
}

interface GrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

interface PatchStats {
  data: Float64Array;
  width: number;
  height: number;
  mean: number;
  norm: number;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) {
    return 0;
  }
  return Math.min(1, Math.max(0, n));
}

export function normalizeBoxAroundPoint(
  normX: number,
  normY: number,
  winW: number,
  winH: number,
  box?: NormalizedBox | null
): NormalizedBox {
  const safeW = Math.max(1, winW);
  const safeH = Math.max(1, winH);

  if (box && box[0] < box[2] && box[1] < box[3]) {
    let x1 = clamp01(box[0]);
    let y1 = clamp01(box[1]);
    let x2 = clamp01(box[2]);
    let y2 = clamp01(box[3]);
    if (x2 - x1 < 4 / safeW) {
      x2 = Math.min(1, x1 + 4 / safeW);
      if (x2 - x1 < 4 / safeW) x1 = Math.max(0, x2 - 4 / safeW);
    }
    if (y2 - y1 < 4 / safeH) {
      y2 = Math.min(1, y1 + 4 / safeH);
      if (y2 - y1 < 4 / safeH) y1 = Math.max(0, y2 - 4 / safeH);
    }
    return [
      Number(x1.toFixed(4)),
      Number(y1.toFixed(4)),
      Number(x2.toFixed(4)),
      Number(y2.toFixed(4)),
    ];
  }

  const halfW = Math.min(DEFAULT_PATCH_W / 2, safeW / 2) / safeW;
  const halfH = Math.min(DEFAULT_PATCH_H / 2, safeH / 2) / safeH;
  const cx = clamp01(normX);
  const cy = clamp01(normY);

  let x1 = Math.max(0, cx - halfW);
  let x2 = Math.min(1, cx + halfW);
  let y1 = Math.max(0, cy - halfH);
  let y2 = Math.min(1, cy + halfH);

  if (x2 <= x1) {
    x1 = Math.max(0, Math.min(0.99, cx));
    x2 = Math.min(1, x1 + Math.max(0.01, 4 / safeW));
  }
  if (y2 <= y1) {
    y1 = Math.max(0, Math.min(0.99, cy));
    y2 = Math.min(1, y1 + Math.max(0.01, 4 / safeH));
  }

  return [
    Number(x1.toFixed(4)),
    Number(y1.toFixed(4)),
    Number(x2.toFixed(4)),
    Number(y2.toFixed(4)),
  ];
}

export async function cropVisualPatch(
  screenshotBuf: Buffer,
  boxOrPoint: { normX: number; normY: number; box?: NormalizedBox | null },
  outPath?: string
): Promise<CropPatchResult> {
  const image = sharp(screenshotBuf);
  const meta = await image.metadata();
  const winW = meta.width && meta.width > 0 ? meta.width : 1280;
  const winH = meta.height && meta.height > 0 ? meta.height : 800;

  const targetBox = normalizeBoxAroundPoint(
    boxOrPoint.normX,
    boxOrPoint.normY,
    winW,
    winH,
    boxOrPoint.box
  );

  const left = Math.max(0, Math.min(winW - 1, Math.floor(targetBox[0] * winW)));
  const top = Math.max(0, Math.min(winH - 1, Math.floor(targetBox[1] * winH)));
  const width = Math.max(
    1,
    Math.min(winW - left, Math.ceil((targetBox[2] - targetBox[0]) * winW))
  );
  const height = Math.max(
    1,
    Math.min(winH - top, Math.ceil((targetBox[3] - targetBox[1]) * winH))
  );

  const buffer = await image
    .extract({ left, top, width, height })
    .png()
    .toBuffer();

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buffer);
  }

  return {
    target_box: targetBox,
    width,
    height,
    buffer,
  };
}

async function decodeGrayNative(pngBuffer: Buffer): Promise<GrayImage> {
  const { data, info } = await sharp(pngBuffer)
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    width: info.width,
    height: info.height,
  };
}

async function decodeGrayRoiNative(
  pngBuffer: Buffer,
  left: number,
  top: number,
  width: number,
  height: number
): Promise<GrayImage> {
  const { data, info } = await sharp(pngBuffer)
    .extract({ left, top, width, height })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    width: info.width,
    height: info.height,
  };
}

async function decodeGrayScaled(
  pngBuffer: Buffer,
  targetW: number,
  targetH: number
): Promise<GrayImage> {
  const safeW = Math.max(1, Math.round(targetW));
  const safeH = Math.max(1, Math.round(targetH));
  const { data, info } = await sharp(pngBuffer)
    .greyscale()
    .resize(safeW, safeH, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    width: info.width,
    height: info.height,
  };
}

function computeScaledDims(width: number, height: number): { w: number; h: number; scale: number } {
  const maxEdge = Math.max(width, height);
  if (maxEdge <= MAX_MATCH_EDGE) {
    return { w: width, h: height, scale: 1 };
  }
  const scale = MAX_MATCH_EDGE / maxEdge;
  return {
    w: Math.max(8, Math.round(width * scale)),
    h: Math.max(8, Math.round(height * scale)),
    scale,
  };
}

function buildPatchStats(patch: GrayImage): PatchStats {
  const n = patch.width * patch.height;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += patch.data[i]!;
  }
  const mean = n > 0 ? sum / n : 0;

  const centered = new Float64Array(n);
  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const diff = patch.data[i]! - mean;
    centered[i] = diff;
    sumSq += diff * diff;
  }

  return {
    data: centered,
    width: patch.width,
    height: patch.height,
    mean,
    norm: Math.sqrt(sumSq),
  };
}

function computeZnccAt(
  frame: GrayImage,
  patch: PatchStats,
  ox: number,
  oy: number
): number {
  if (
    ox < 0 ||
    oy < 0 ||
    ox + patch.width > frame.width ||
    oy + patch.height > frame.height
  ) {
    return 0;
  }
  if (patch.norm < 1e-6) {
    // Guard against completely flat / solid-color patches returning false 1.0 matches.
    return 0;
  }

  const n = patch.width * patch.height;
  let sum = 0;
  for (let py = 0; py < patch.height; py += 1) {
    const fRow = (oy + py) * frame.width + ox;
    for (let px = 0; px < patch.width; px += 1) {
      sum += frame.data[fRow + px]!;
    }
  }
  const mean = sum / n;

  let dot = 0;
  let fSumSq = 0;
  for (let py = 0; py < patch.height; py += 1) {
    const fRow = (oy + py) * frame.width + ox;
    const pRow = py * patch.width;
    for (let px = 0; px < patch.width; px += 1) {
      const fDiff = frame.data[fRow + px]! - mean;
      const pDiff = patch.data[pRow + px]!;
      dot += fDiff * pDiff;
      fSumSq += fDiff * fDiff;
    }
  }

  const fNorm = Math.sqrt(fSumSq);
  if (fNorm < 1e-6) {
    return 0;
  }

  const score = dot / (patch.norm * fNorm);
  return Math.max(-1, Math.min(1, score));
}

function buildResultBox(
  ox: number,
  oy: number,
  pw: number,
  ph: number,
  fw: number,
  fh: number
): NormalizedBox {
  const x1 = clamp01(ox / fw);
  const y1 = clamp01(oy / fh);
  const x2 = clamp01((ox + pw) / fw);
  const y2 = clamp01((oy + ph) / fh);
  return [
    Number(x1.toFixed(4)),
    Number(y1.toFixed(4)),
    Number(Math.max(x1 + 0.001, x2).toFixed(4)),
    Number(Math.max(y1 + 0.001, y2).toFixed(4)),
  ];
}

export async function matchPatchAtAnchor(
  screenshotBuf: Buffer,
  patchBuf: Buffer,
  anchor: VisualAnchor,
  windowSize?: WindowSize
): Promise<VisualMatchResult> {
  const [shotMeta, patchMeta] = await Promise.all([
    sharp(screenshotBuf).metadata(),
    sharp(patchBuf).metadata(),
  ]);
  const fullW = shotMeta.width ?? windowSize?.width ?? 0;
  const fullH = shotMeta.height ?? windowSize?.height ?? 0;
  const rawPatchW = patchMeta.width ?? 0;
  const rawPatchH = patchMeta.height ?? 0;

  if (fullW <= 0 || fullH <= 0 || rawPatchW <= 0 || rawPatchH <= 0) {
    return {
      matched: false,
      score: 0,
      runner_up_score: 0,
      margin: 0,
      norm_x: anchor.norm_x,
      norm_y: anchor.norm_y,
      target_box: anchor.target_box,
      reason: "invalid_image_dimensions",
    };
  }

  const sameSize =
    fullW === anchor.recorded_window_size.width &&
    fullH === anchor.recorded_window_size.height;
  const pW = sameSize
    ? Math.min(fullW, rawPatchW)
    : Math.max(
        4,
        Math.min(
          fullW,
          Math.round((anchor.target_box[2] - anchor.target_box[0]) * fullW)
        )
      );
  const pH = sameSize
    ? Math.min(fullH, rawPatchH)
    : Math.max(
        4,
        Math.min(
          fullH,
          Math.round((anchor.target_box[3] - anchor.target_box[1]) * fullH)
        )
      );

  const baseX = Math.max(
    0,
    Math.min(fullW - pW, Math.floor(anchor.target_box[0] * fullW))
  );
  const baseY = Math.max(
    0,
    Math.min(fullH - pH, Math.floor(anchor.target_box[1] * fullH))
  );

  const roiLeft = Math.max(0, baseX - LOCAL_JITTER_PX);
  const roiTop = Math.max(0, baseY - LOCAL_JITTER_PX);
  const roiRight = Math.min(fullW, baseX + pW + LOCAL_JITTER_PX);
  const roiBottom = Math.min(fullH, baseY + pH + LOCAL_JITTER_PX);
  const roiW = roiRight - roiLeft;
  const roiH = roiBottom - roiTop;

  const [roi, patchGray] = await Promise.all([
    decodeGrayRoiNative(screenshotBuf, roiLeft, roiTop, roiW, roiH),
    sameSize && rawPatchW === pW && rawPatchH === pH
      ? decodeGrayNative(patchBuf)
      : decodeGrayScaled(patchBuf, pW, pH),
  ]);
  const patch = buildPatchStats(patchGray);
  if (patch.norm < 1e-6) {
    return {
      matched: false,
      score: 0,
      runner_up_score: 0,
      margin: 0,
      norm_x: anchor.norm_x,
      norm_y: anchor.norm_y,
      target_box: anchor.target_box,
      reason: "flat_patch_rejected",
    };
  }

  const maxLocalX = Math.max(0, roi.width - patch.width);
  const maxLocalY = Math.max(0, roi.height - patch.height);
  const exactLocalX = Math.max(0, Math.min(maxLocalX, baseX - roiLeft));
  const exactLocalY = Math.max(0, Math.min(maxLocalY, baseY - roiTop));

  let bestX = exactLocalX;
  let bestY = exactLocalY;
  let bestScore = computeZnccAt(roi, patch, exactLocalX, exactLocalY);

  if (bestScore < 0.995) {
    for (let oy = 0; oy <= maxLocalY; oy += 1) {
      for (let ox = 0; ox <= maxLocalX; ox += 1) {
        if (ox === exactLocalX && oy === exactLocalY) {
          continue;
        }
        const score = computeZnccAt(roi, patch, ox, oy);
        if (score > bestScore) {
          bestScore = score;
          bestX = ox;
          bestY = oy;
        }
      }
    }
  }

  const threshold = anchor.match_threshold ?? DEFAULT_THRESHOLD;
  const roundedScore = Number(Math.max(0, bestScore).toFixed(4));
  const box = buildResultBox(
    roiLeft + bestX,
    roiTop + bestY,
    patch.width,
    patch.height,
    fullW,
    fullH
  );
  const normX = Number(((box[0] + box[2]) / 2).toFixed(4));
  const normY = Number(((box[1] + box[3]) / 2).toFixed(4));
  const matched = bestScore >= threshold;

  return {
    matched,
    score: roundedScore,
    runner_up_score: 0,
    margin: roundedScore,
    norm_x: normX,
    norm_y: normY,
    target_box: box,
    reason: matched
      ? "anchor_matched"
      : `below_threshold (${roundedScore} < ${threshold})`,
  };
}

export async function searchPatchInWindow(
  screenshotBuf: Buffer,
  patchBuf: Buffer,
  recordedWindowSize: WindowSize,
  threshold = DEFAULT_THRESHOLD,
  minMargin = DEFAULT_MIN_MARGIN
): Promise<VisualMatchResult> {
  const [shotMeta, patchMeta] = await Promise.all([
    sharp(screenshotBuf).metadata(),
    sharp(patchBuf).metadata(),
  ]);
  const fullW = shotMeta.width ?? 0;
  const fullH = shotMeta.height ?? 0;
  const rawPatchW = patchMeta.width ?? 0;
  const rawPatchH = patchMeta.height ?? 0;

  if (
    fullW <= 0 ||
    fullH <= 0 ||
    rawPatchW <= 0 ||
    rawPatchH <= 0 ||
    recordedWindowSize.width <= 0 ||
    recordedWindowSize.height <= 0
  ) {
    return {
      matched: false,
      score: 0,
      runner_up_score: 0,
      margin: 0,
      norm_x: 0.5,
      norm_y: 0.5,
      target_box: [0.45, 0.45, 0.55, 0.55],
      reason: "invalid_image_dimensions",
    };
  }

  const { w: sW, h: sH, scale } = computeScaledDims(fullW, fullH);
  const ratioX = fullW / recordedWindowSize.width;
  const ratioY = fullH / recordedWindowSize.height;
  const pW = Math.max(4, Math.min(sW, Math.round(rawPatchW * ratioX * scale)));
  const pH = Math.max(4, Math.min(sH, Math.round(rawPatchH * ratioY * scale)));

  const [frame, patchGray] = await Promise.all([
    decodeGrayScaled(screenshotBuf, sW, sH),
    decodeGrayScaled(patchBuf, pW, pH),
  ]);
  const patch = buildPatchStats(patchGray);
  if (patch.norm < 1e-6) {
    return {
      matched: false,
      score: 0,
      runner_up_score: 0,
      margin: 0,
      norm_x: 0.5,
      norm_y: 0.5,
      target_box: [0.45, 0.45, 0.55, 0.55],
      reason: "flat_patch_rejected",
    };
  }

  const maxX = sW - pW;
  const maxY = sH - pH;
  const stride = 4;

  // Coarse pass
  const coarseHits: Array<{ x: number; y: number; score: number }> = [];
  for (let oy = 0; oy <= maxY; oy += stride) {
    for (let ox = 0; ox <= maxX; ox += stride) {
      const score = computeZnccAt(frame, patch, ox, oy);
      if (score >= threshold - 0.18) {
        coarseHits.push({ x: ox, y: oy, score });
      }
    }
  }

  coarseHits.sort((a, b) => b.score - a.score);
  const seeds = coarseHits.slice(0, 24);
  if (seeds.length === 0) {
    return {
      matched: false,
      score: 0,
      runner_up_score: 0,
      margin: 0,
      norm_x: 0.5,
      norm_y: 0.5,
      target_box: [0.45, 0.45, 0.55, 0.55],
      reason: "no_coarse_candidates",
    };
  }

  // Fine pass around top coarse seeds
  const visited = new Set<number>();
  const refined: Array<{ x: number; y: number; score: number }> = [];
  for (const seed of seeds) {
    const rMinX = Math.max(0, seed.x - stride);
    const rMaxX = Math.min(maxX, seed.x + stride);
    const rMinY = Math.max(0, seed.y - stride);
    const rMaxY = Math.min(maxY, seed.y + stride);

    let localBest = { x: seed.x, y: seed.y, score: seed.score };
    for (let oy = rMinY; oy <= rMaxY; oy += 1) {
      for (let ox = rMinX; ox <= rMaxX; ox += 1) {
        const key = oy * (sW + 1) + ox;
        if (visited.has(key)) {
          continue;
        }
        visited.add(key);
        const score = computeZnccAt(frame, patch, ox, oy);
        if (score > localBest.score) {
          localBest = { x: ox, y: oy, score };
        }
      }
    }
    refined.push(localBest);
  }

  refined.sort((a, b) => b.score - a.score);

  // Non-Maximum Suppression to isolate distinct peaks
  const peaks: Array<{ x: number; y: number; score: number }> = [];
  const nmsRadius = Math.max(6, Math.round(NMS_RADIUS_PX * scale));
  for (const cand of refined) {
    const suppressed = peaks.some(
      (p) => Math.hypot(p.x - cand.x, p.y - cand.y) < nmsRadius
    );
    if (!suppressed) {
      peaks.push(cand);
    }
    if (peaks.length >= 2) {
      break;
    }
  }

  let verifiedPeaks = peaks.map((p) => ({
    x: p.x,
    y: p.y,
    w: pW,
    h: pH,
    fw: sW,
    fh: sH,
    score: p.score,
  }));

  if (scale < 1 && peaks.length > 0) {
    const nativePW = Math.max(4, Math.min(fullW, Math.round(rawPatchW * ratioX)));
    const nativePH = Math.max(4, Math.min(fullH, Math.round(rawPatchH * ratioY)));
    const nativePatchGray =
      ratioX === 1 && ratioY === 1 && rawPatchW === nativePW && rawPatchH === nativePH
        ? await decodeGrayNative(patchBuf)
        : await decodeGrayScaled(patchBuf, nativePW, nativePH);
    const nativePatch = buildPatchStats(nativePatchGray);

    if (nativePatch.norm >= 1e-6) {
      const verifyJitter = 4;
      verifiedPeaks = await Promise.all(
        peaks.map(async (peak) => {
          const estX = Math.max(
            0,
            Math.min(fullW - nativePatch.width, Math.round(peak.x / scale))
          );
          const estY = Math.max(
            0,
            Math.min(fullH - nativePatch.height, Math.round(peak.y / scale))
          );
          const roiLeft = Math.max(0, estX - verifyJitter);
          const roiTop = Math.max(0, estY - verifyJitter);
          const roiRight = Math.min(fullW, estX + nativePatch.width + verifyJitter);
          const roiBottom = Math.min(fullH, estY + nativePatch.height + verifyJitter);
          const roi = await decodeGrayRoiNative(
            screenshotBuf,
            roiLeft,
            roiTop,
            roiRight - roiLeft,
            roiBottom - roiTop
          );

          let bestNativeScore = -1;
          let bestNativeX = estX;
          let bestNativeY = estY;
          for (let oy = 0; oy <= roi.height - nativePatch.height; oy += 1) {
            for (let ox = 0; ox <= roi.width - nativePatch.width; ox += 1) {
              const score = computeZnccAt(roi, nativePatch, ox, oy);
              if (score > bestNativeScore) {
                bestNativeScore = score;
                bestNativeX = roiLeft + ox;
                bestNativeY = roiTop + oy;
              }
            }
          }

          if (bestNativeScore >= peak.score) {
            return {
              x: bestNativeX,
              y: bestNativeY,
              w: nativePatch.width,
              h: nativePatch.height,
              fw: fullW,
              fh: fullH,
              score: bestNativeScore,
            };
          }
          return {
            x: peak.x,
            y: peak.y,
            w: pW,
            h: pH,
            fw: sW,
            fh: sH,
            score: peak.score,
          };
        })
      );
      verifiedPeaks.sort((a, b) => b.score - a.score);
    }
  }

  const top = verifiedPeaks[0]!;
  const runnerUpScore = verifiedPeaks.length > 1 ? Math.max(0, verifiedPeaks[1]!.score) : 0;
  const topScore = Math.max(0, top.score);
  const margin = topScore - runnerUpScore;

  const box = buildResultBox(top.x, top.y, top.w, top.h, top.fw, top.fh);
  const normX = Number(((box[0] + box[2]) / 2).toFixed(4));
  const normY = Number(((box[1] + box[3]) / 2).toFixed(4));

  const meetsScore = topScore >= threshold;
  const meetsMargin = verifiedPeaks.length < 2 || margin >= minMargin;
  const matched = meetsScore && meetsMargin;

  let reason = "search_matched";
  if (!meetsScore) {
    reason = `below_threshold (${topScore.toFixed(4)} < ${threshold})`;
  } else if (!meetsMargin) {
    reason = `ambiguous_match (margin ${margin.toFixed(4)} < ${minMargin})`;
  }

  return {
    matched,
    score: Number(topScore.toFixed(4)),
    runner_up_score: Number(runnerUpScore.toFixed(4)),
    margin: Number(margin.toFixed(4)),
    norm_x: normX,
    norm_y: normY,
    target_box: box,
    reason,
  };
}
