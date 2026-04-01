// Local dataset analysis, ported from AUTOFLOW/app/avatar_dataset_quality.py

import { buildItem, scoreTotal } from "./autoflowChecklist.js";

const ALLOWED_EXT = new Set([".jpg", ".jpeg", ".png"]);

function getExt(name) {
  const raw = String(name || "");
  const i = raw.lastIndexOf(".");
  return i >= 0 ? raw.slice(i).toLowerCase() : "";
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function dataUrlToBytes(dataUrl) {
  const s = String(dataUrl || "");
  const comma = s.indexOf(",");
  if (comma < 0) return new Uint8Array();
  const b64 = s.slice(comma + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
  const hash = await crypto.subtle.digest("SHA-256", buf);
  const arr = Array.from(new Uint8Array(hash));
  return arr.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hamming64(a, b) {
  let x = (a ^ b) & ((1n << 64n) - 1n);
  let c = 0;
  while (x) {
    x &= x - 1n;
    c++;
  }
  return c;
}

async function decodeToImageBitmap(dataUrl) {
  // Use original bytes → Blob to avoid any data: fetch quirks and ensure original dimensions are read.
  const s = String(dataUrl || "");
  const m = s.match(/^data:([^;]+);base64,/i);
  const mime = (m?.[1] || "application/octet-stream").toLowerCase();
  const bytes = dataUrlToBytes(s);
  if (!bytes.length) throw new Error("empty image bytes");
  const blob = new Blob([bytes], { type: mime });
  return await createImageBitmap(blob);
}

function computeDhash64(imgBitmap) {
  // Match AUTOFLOW: grayscale resize to 9x8, compare adjacent pixels => 64-bit dhash
  const canvas = document.createElement("canvas");
  canvas.width = 9;
  canvas.height = 8;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(imgBitmap, 0, 0, 9, 8);
  const { data } = ctx.getImageData(0, 0, 9, 8);

  const gray = new Float32Array(9 * 8);
  for (let i = 0; i < 9 * 8; i++) {
    const r = data[i * 4 + 0];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    gray[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  let bits = 0n;
  for (let row = 0; row < 8; row++) {
    const off = row * 9;
    for (let col = 0; col < 8; col++) {
      const left = gray[off + col];
      const right = gray[off + col + 1];
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits;
}

function variance(values) {
  const n = values.length || 0;
  if (n <= 0) return 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += values[i];
  mean /= n;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    v += d * d;
  }
  return v / n;
}

function blurVarianceApprox(imgBitmap) {
  // AUTOFLOW uses PIL FIND_EDGES then variance.
  // Here we approximate using a Laplacian response on grayscale (scaled down for speed).
  const maxDim = 256;
  const scale = Math.min(1, maxDim / Math.max(imgBitmap.width, imgBitmap.height));
  const w = Math.max(1, Math.round(imgBitmap.width * scale));
  const h = Math.max(1, Math.round(imgBitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(imgBitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4 + 0];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    gray[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // 4-neighbor Laplacian: |4c - n - s - e - w|
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const c = gray[i];
      const v = Math.abs(4 * c - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w]);
      out[i] = v;
    }
  }

  // Match PIL var scale roughly by clamping extremes a bit
  const v = variance(out);
  return Number.isFinite(v) ? v : 0;
}

export async function analyzeLocal(images, opts = {}) {
  const minSidePx = Math.max(64, Number(opts.minSidePx ?? 512));
  const blurVarianceMin = Math.max(0, Number(opts.blurVarianceMin ?? 18.0));

  const total = (images || []).length;
  let unsupported = 0;
  const unsupportedNames = [];
  const belowRes = [];
  const decodeErrors = [];
  const exactHashes = new Map(); // sha256 -> names[]
  const dhashes = []; // [name, dhashBigInt]
  const blurBad = [];
  const perImage = [];

  for (const img of images || []) {
    const name = String(img?.name || "").trim() || "unknown";
    const ext = getExt(name);
    if (ext && !ALLOWED_EXT.has(ext)) {
      unsupported += 1;
      unsupportedNames.push(name);
    }

    let width = 0;
    let height = 0;
    let dh = 0n;
    let blurVar = 0;
    let digest = "";
    try {
      const bytes = dataUrlToBytes(img?.dataUrl);
      if (bytes.length) {
        digest = await sha256Hex(bytes);
        const list = exactHashes.get(digest) || [];
        list.push(name);
        exactHashes.set(digest, list);
      }
      const bitmap = await decodeToImageBitmap(img?.dataUrl);
      width = bitmap.width;
      height = bitmap.height;
      dh = computeDhash64(bitmap);
      blurVar = blurVarianceApprox(bitmap);
      bitmap.close?.();
    } catch {
      // Important: decode errors are not "low resolution".
      decodeErrors.push(name);
    }

    const minSide = Math.min(Number(width || 0), Number(height || 0));
    if (minSide && minSide < minSidePx) belowRes.push(name);
    if (blurVar && blurVar < blurVarianceMin) blurBad.push(name);
    dhashes.push([name, dh]);

    perImage.push({
      name,
      ext,
      width: Number(width || 0),
      height: Number(height || 0),
      sha256: digest,
      dhash: dh.toString(),
      blur_var: blurVar
    });
  }

  // Count
  let countItem;
  if (total < 15) countItem = buildItem({ key: "image_count", weight: 20, status: "fail", detail: `${total} image(s) détectée(s) (minimum 15)` });
  else if (total <= 30) countItem = buildItem({ key: "image_count", weight: 20, status: "pass", detail: `${total} image(s) détectée(s)` });
  else countItem = buildItem({ key: "image_count", weight: 20, status: "warn", detail: `${total} image(s) détectée(s) (au-delà de 30)` });

  const formatsItem =
    unsupported === 0
      ? buildItem({ key: "formats", weight: 10, status: "pass", detail: "Tous les fichiers sont en JPG/JPEG/PNG", affected: [] })
      : buildItem({ key: "formats", weight: 10, status: "fail", detail: `${unsupported} fichier(s) non pris en charge`, affected: unsupportedNames.slice(0, 40) });

  // Resolution
  const below = belowRes.length;
  let resItem;
  if (total <= 0) resItem = buildItem({ key: "resolution", weight: 15, status: "fail", detail: "Aucune image" });
  else if (below === 0 && decodeErrors.length === 0) {
    resItem = buildItem({ key: "resolution", weight: 15, status: "pass", detail: `Toutes les images >= ${minSidePx}px sur le plus petit côté` });
  }
  else {
    const affected = [...belowRes, ...decodeErrors].slice(0, 60);
    const ratio = affected.length / Math.max(1, total);
    const status = ratio <= 0.2 ? "warn" : "fail";
    const parts = [];
    if (below > 0) parts.push(`${below} image(s) en basse résolution`);
    if (decodeErrors.length > 0) parts.push(`${decodeErrors.length} image(s) illisible(s)`);
    resItem = buildItem({ key: "resolution", weight: 15, status, detail: parts.join(" • "), affected });
  }

  // Duplicates: exact + near dupes (dhash)
  const exactDupeNames = [];
  let exactDupes = 0;
  for (const names of exactHashes.values()) {
    if (names.length > 1) {
      exactDupes += names.length - 1;
      exactDupeNames.push(...names);
    }
  }
  exactDupeNames.sort();

  const nearDupes = [];
  for (let i = 0; i < dhashes.length; i++) {
    for (let j = i + 1; j < dhashes.length; j++) {
      const d = hamming64(dhashes[i][1], dhashes[j][1]);
      if (d <= 6) nearDupes.push(dhashes[j][0]);
    }
  }
  const dedupAffected = [];
  const seen = new Set();
  for (const n of [...exactDupeNames, ...nearDupes]) {
    const k = String(n || "").trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    dedupAffected.push(k);
    if (dedupAffected.length >= 80) break;
  }

  const dupCount = dedupAffected.length;
  let dupItem;
  if (total <= 0) dupItem = buildItem({ key: "duplicates", weight: 15, status: "fail", detail: "Aucune image" });
  else if (dupCount === 0) dupItem = buildItem({ key: "duplicates", weight: 15, status: "pass", detail: "Aucun doublon / quasi-doublon détecté", affected: [] });
  else {
    const ratio = dupCount / Math.max(1, total);
    const status = ratio <= 0.15 ? "warn" : "fail";
    dupItem = buildItem({ key: "duplicates", weight: 15, status, detail: `${dupCount} doublon(s) / quasi-doublon(s)`, affected: dedupAffected });
  }

  // Blur
  const blurry = blurBad.length;
  let blurItem;
  if (total <= 0) blurItem = buildItem({ key: "blur", weight: 10, status: "fail", detail: "Aucune image" });
  else if (blurry === 0) blurItem = buildItem({ key: "blur", weight: 10, status: "pass", detail: `Aucune image floue (seuil ${Math.round(blurVarianceMin)})`, affected: [] });
  else {
    const ratio = blurry / Math.max(1, total);
    const status = ratio <= 0.15 ? "warn" : "fail";
    blurItem = buildItem({ key: "blur", weight: 10, status, detail: `${blurry} image(s) floue(s) détectée(s)`, affected: blurBad.slice(0, 60) });
  }

  // Vision checks: mirror AUTOFLOW behavior when disabled
  const visionReason = "Vision désactivée ou clé API OpenAI manquante";
  const onePersonItem = buildItem({ key: "one_person", weight: 20, status: "warn", detail: visionReason, affected: [] });
  const anglesItem = buildItem({ key: "angles", weight: 10, status: "warn", detail: visionReason, affected: [] });

  const items = [countItem, formatsItem, resItem, onePersonItem, dupItem, anglesItem, blurItem];
  const meta = {
    min_side_px: minSidePx,
    blur_variance_min: blurVarianceMin,
    vision_enabled: false,
    openai_model: null,
    counts: {
      total,
      unsupported,
      below_resolution: below,
      exact_dupes: exactDupes
    }
  };

  return {
    ok: true,
    analysis: {
      score_total: scoreTotal(items),
      items,
      meta,
      per_image: perImage
    }
  };
}

