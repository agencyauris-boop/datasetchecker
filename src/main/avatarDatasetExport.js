// Export pipeline aligned with AUTOFLOW/app/avatar_dataset_prep.py

const fs = require("fs/promises");
const path = require("path");

const ALLOWED_EXT = new Set([".jpg", ".jpeg", ".png"]);
const AVATAR_CAPTION_FALLBACK = "[trigger], person, photo";
const SLUG_SANITIZE_RE = /[^a-z0-9]+/g;

function normalizeAvatarDatasetSlug(name) {
  const raw = String(name || "").trim().toLowerCase();
  const slug = raw.replace(SLUG_SANITIZE_RE, "_").replace(/^_+|_+$/g, "");
  return (slug.slice(0, 80) || "avatar");
}

function normalizeAvatarImageExtension(extOrName) {
  let ext = String(extOrName || "").trim().toLowerCase();
  if (!ext) ext = "";
  if (!ext.startsWith(".")) ext = ext ? `.${ext}` : "";
  if (ALLOWED_EXT.has(ext)) return ext;
  throw new Error("Unsupported file extension. Allowed: jpg, jpeg, png.");
}

function extFromDataUrl(dataUrl, fallbackName = "") {
  const s = String(dataUrl || "");
  const m = s.match(/^data:([^;]+);base64,/i);
  const mime = (m?.[1] || "").toLowerCase();
  if (mime === "image/png") return ".png";
  if (mime === "image/jpeg") return ".jpg";
  const n = String(fallbackName || "");
  const i = n.lastIndexOf(".");
  if (i >= 0) return normalizeAvatarImageExtension(n.slice(i));
  return ".jpg";
}

function buildAvatarDatasetImageName(avatarName, index, totalCount, extension) {
  const safeExt = normalizeAvatarImageExtension(extension);
  const slug = normalizeAvatarDatasetSlug(avatarName);
  const safeIndex = Math.max(1, Number(index || 1));
  // Expected output format: trigger_0001.jpg (minimum 4 digits)
  const digits = Math.max(4, String(Math.max(1, Number(totalCount || 1))).length);
  return `${slug}_${String(safeIndex).padStart(digits, "0")}${safeExt}`;
}

function dataUrlToBuffer(dataUrl) {
  const s = String(dataUrl || "");
  const comma = s.indexOf(",");
  if (comma < 0) throw new Error("Invalid data URL");
  const b64 = s.slice(comma + 1);
  return Buffer.from(b64, "base64");
}

function cleanCaptionLine(value) {
  let text = String(value || "").replace(/\r/g, " ").replace(/\n/g, " ");
  text = text.replace(/\s+/g, " ").trim().replace(/^["'`]+|["'`]+$/g, "");
  if (text.startsWith("{") && text.endsWith("}")) {
    try {
      const payload = JSON.parse(text);
      text = String(payload?.caption || "").trim();
    } catch {
      // ignore
    }
  }
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (!text.toLowerCase().startsWith("[trigger]")) text = `[trigger], ${text.replace(/^,?\s*/, "")}`;
  if (text.length > 220) text = text.slice(0, 220).replace(/[ ,.\s]+$/g, "");
  return text;
}

function applyTriggerAndPrefix(caption, { triggerWord, captionPrefix }) {
  const trigger = String(triggerWord || "").trim();
  const prefix = String(captionPrefix || "").trim();
  let out = String(caption || "").trim();
  if (!out) out = AVATAR_CAPTION_FALLBACK;

  if (trigger) out = out.replace(/^\[trigger\]/i, trigger);
  // If no trigger provided keep [trigger] as-is.

  if (prefix) {
    // Ensure prefix is present near the start after trigger token.
    const parts = out.split(",").map((x) => x.trim()).filter(Boolean);
    if (parts.length > 0) {
      const head = parts[0];
      const rest = parts.slice(1);
      const prefixParts = prefix.split(",").map((x) => x.trim()).filter(Boolean);
      out = [head, ...prefixParts, ...rest].join(", ");
    } else {
      out = prefix;
    }
  }
  return out;
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function exportDataset({
  outDir,
  images,
  datasetBaseName,
  triggerWord,
  captionPrefix,
  captionGenerator
}) {
  const targetDir = String(outDir || "").trim();
  if (!targetDir) throw new Error("Le dossier de sortie est obligatoire.");
  await ensureDir(targetDir);

  const list = Array.isArray(images) ? images : [];
  if (list.length <= 0) throw new Error("Aucune image à exporter.");

  // Naming: prioritize trigger word for filenames to match expected format:
  // trigger_0001.jpg, trigger_0001.txt, ...
  const base =
    String(triggerWord || "").trim() ||
    String(datasetBaseName || "").trim() ||
    "trigger";
  const total = list.length;

  const results = [];
  const failures = [];
  let imagesWritten = 0;
  let captionsWritten = 0;
  let captionsOpenAI = 0;
  let captionsFallback = 0;
  const captionIssues = [];
  for (let i = 0; i < list.length; i++) {
    const img = list[i] || {};
    const originalName = String(img.name || "").trim() || `image_${i + 1}`;
    const dataUrl = String(img.dataUrl || "").trim();
    try {
      if (!dataUrl.startsWith("data:")) throw new Error("dataUrl invalide");

      const ext = extFromDataUrl(dataUrl, originalName);
      const fileName = buildAvatarDatasetImageName(base, i + 1, total, ext);
      const imagePath = path.join(targetDir, fileName);
      const captionPath = path.join(targetDir, fileName.replace(/\.[^.]+$/, ".txt"));

      const bytes = dataUrlToBuffer(dataUrl);
      await fs.writeFile(imagePath, bytes);
      imagesWritten += 1;

      let captionRaw = "";
      try {
        captionRaw = captionGenerator ? await captionGenerator({ imageBytes: bytes, originalName }) : "";
      } catch {
        captionRaw = "";
      }
      const cleanedFromAi = cleanCaptionLine(captionRaw);
      const cleaned = cleanedFromAi || cleanCaptionLine(AVATAR_CAPTION_FALLBACK);
      const finalCaption = applyTriggerAndPrefix(cleaned, { triggerWord, captionPrefix });
      await fs.writeFile(captionPath, finalCaption + "\n", "utf-8");
      captionsWritten += 1;
      if (cleanedFromAi) captionsOpenAI += 1;
      else {
        captionsFallback += 1;
        captionIssues.push({ originalName, reason: "fallback" });
      }

      results.push({ fileName, imagePath, captionPath });
    } catch (err) {
      failures.push({
        index: i + 1,
        originalName,
        reason: String(err?.message || err || "Erreur inconnue")
      });
      continue;
    }
  }

  return {
    ok: true,
    outDir: targetDir,
    count: results.length,
    imagesWritten,
    captionsWritten,
    captionsOpenAI,
    captionsFallback,
    failed: failures.length,
    captionIssues,
    failures,
    files: results
  };
}

module.exports = {
  exportDataset,
  normalizeAvatarDatasetSlug,
  buildAvatarDatasetImageName,
  cleanCaptionLine,
  applyTriggerAndPrefix,
  AVATAR_CAPTION_FALLBACK
};

