import sharp from "sharp";
import type { NormalizedBox } from "../schema/grounding.js";

const DHASH_W = 16;
const DHASH_H = 16;
const MAD_W = 160;
const MAD_H = 100;

export async function computeFrameDHash(pngBuffer: Buffer): Promise<string> {
  const { data } = await sharp(pngBuffer)
    .greyscale()
    .resize(DHASH_W + 1, DHASH_H, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const bits: string[] = [];
  for (let y = 0; y < DHASH_H; y += 1) {
    const rowOffset = y * (DHASH_W + 1);
    for (let x = 0; x < DHASH_W; x += 1) {
      bits.push(data[rowOffset + x]! > data[rowOffset + x + 1]! ? "1" : "0");
    }
  }

  let hex = "";
  for (let i = 0; i < bits.length; i += 4) {
    const nibble = bits.slice(i, i + 4).join("");
    hex += parseInt(nibble, 2).toString(16);
  }
  return hex;
}

export async function computeFrameMad(pngA: Buffer, pngB: Buffer): Promise<number> {
  const [rawA, rawB] = await Promise.all([
    sharp(pngA)
      .greyscale()
      .resize(MAD_W, MAD_H, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true }),
    sharp(pngB)
      .greyscale()
      .resize(MAD_W, MAD_H, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);

  const len = Math.min(rawA.data.length, rawB.data.length);
  if (len === 0) {
    return 0;
  }

  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs(rawA.data[i]! - rawB.data[i]!);
  }
  return sum / len;
}

export async function computeRegionMad(
  pngA: Buffer,
  pngB: Buffer,
  normBox: NormalizedBox
): Promise<number> {
  const [metaA, metaB] = await Promise.all([
    sharp(pngA).metadata(),
    sharp(pngB).metadata(),
  ]);

  const wA = metaA.width ?? 0;
  const hA = metaA.height ?? 0;
  const wB = metaB.width ?? 0;
  const hB = metaB.height ?? 0;
  if (wA <= 0 || hA <= 0 || wB <= 0 || hB <= 0) {
    return computeFrameMad(pngA, pngB);
  }

  const leftA = Math.max(0, Math.min(wA - 1, Math.floor(normBox[0] * wA)));
  const topA = Math.max(0, Math.min(hA - 1, Math.floor(normBox[1] * hA)));
  const widthA = Math.max(1, Math.min(wA - leftA, Math.ceil((normBox[2] - normBox[0]) * wA)));
  const heightA = Math.max(1, Math.min(hA - topA, Math.ceil((normBox[3] - normBox[1]) * hA)));

  const leftB = Math.max(0, Math.min(wB - 1, Math.floor(normBox[0] * wB)));
  const topB = Math.max(0, Math.min(hB - 1, Math.floor(normBox[1] * hB)));
  const widthB = Math.max(1, Math.min(wB - leftB, Math.ceil((normBox[2] - normBox[0]) * wB)));
  const heightB = Math.max(1, Math.min(hB - topB, Math.ceil((normBox[3] - normBox[1]) * hB)));

  const targetW = Math.min(128, Math.max(8, Math.min(widthA, widthB)));
  const targetH = Math.min(128, Math.max(8, Math.min(heightA, heightB)));

  const [rawA, rawB] = await Promise.all([
    sharp(pngA)
      .extract({ left: leftA, top: topA, width: widthA, height: heightA })
      .greyscale()
      .resize(targetW, targetH, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true }),
    sharp(pngB)
      .extract({ left: leftB, top: topB, width: widthB, height: heightB })
      .greyscale()
      .resize(targetW, targetH, { fit: "fill" })
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);

  const len = Math.min(rawA.data.length, rawB.data.length);
  if (len === 0) {
    return 0;
  }

  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs(rawA.data[i]! - rawB.data[i]!);
  }
  return sum / len;
}
