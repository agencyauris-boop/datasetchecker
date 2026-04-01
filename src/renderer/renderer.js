import { createDatasetStore } from "./datasetStore.js";
import { analyzeLocal } from "./analysis/localAnalysis.js";
import { applyVisionResult, recomputeScore, setVisionPending, setVisionUnavailable } from "./analysis/visionMerge.js";

const ALLOWED_MIME = new Set(["image/jpeg", "image/png"]);

function el(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element: ${id}`);
  return node;
}

function formatCount(n) {
  return `${n} image${n === 1 ? "" : "s"} sélectionnée${n === 1 ? "" : "s"}`;
}

function isAllowedFile(file) {
  if (!file) return false;
  if (ALLOWED_MIME.has(file.type)) return true;
  const name = (file.name || "").toLowerCase();
  return name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".png");
}

async function fileToDataUrl(file) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(file);
  });
}

async function ingestFilesFromDrop(fileList) {
  const files = Array.from(fileList || []).filter(isAllowedFile);
  if (files.length === 0) return [];

  const items = [];
  for (const f of files) {
    const dataUrl = await fileToDataUrl(f);
    items.push({ name: f.name || "image", dataUrl });
  }
  return items;
}

async function ingestPathsFromDialog(paths) {
  const p = Array.from(paths || []).filter((x) => typeof x === "string");
  if (p.length === 0) return [];

  const items = [];
  for (const filePath of p) {
    const name = filePath.split(/[\\/]/).pop() || "image";
    const dataUrl = await window.dataChecker.readImageAsDataUrl(filePath);
    items.push({ name, dataUrl });
  }
  return items;
}

function renderGrid(images) {
  const grid = el("avatarPreviewGrid");
  grid.querySelectorAll(".avatar-preview-item").forEach((n) => n.remove());

  const tpl = /** @type {HTMLTemplateElement} */ (document.getElementById("imageTileTemplate"));
  for (const img of images) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    const imgEl = node.querySelector("img");
    const nameEl = node.querySelector(".avatar-preview-name");
    const btn = node.querySelector(".avatar-preview-remove");

    imgEl.src = img.dataUrl;
    imgEl.alt = img.name;

    nameEl.textContent = img.name;
    nameEl.title = img.name;

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      store.removeImage(img.id);
    });

    grid.appendChild(node);
  }
}

function setCount(n) {
  el("avatarImageCountText").textContent = formatCount(n);
  el("avatarUploadCountHint").textContent = `${n} file${n === 1 ? "" : "s"} selected`;
  const empty = document.getElementById("avatarPreviewEmpty");
  if (empty) empty.classList.toggle("hidden", n > 0);
  const exportBtn = document.getElementById("exportBtn");
  if (exportBtn) exportBtn.disabled = n <= 0;
}

function setScore(value) {
  const num = Number(value);
  el("avatarDatasetQualityScoreText").textContent = Number.isFinite(num) ? `${Math.round(num)} / 100` : "-- / 100";
  const labelEl = document.getElementById("avatarDatasetQualityScoreLabel");
  if (labelEl) {
    labelEl.classList.remove("is-excellent", "is-good", "is-fair", "is-poor");
    if (!Number.isFinite(num)) {
      labelEl.textContent = "—";
      return;
    }
    if (num >= 90) {
      labelEl.textContent = "Excellent";
      labelEl.classList.add("is-excellent");
    } else if (num >= 75) {
      labelEl.textContent = "Bon";
      labelEl.classList.add("is-good");
    } else if (num >= 50) {
      labelEl.textContent = "Moyen";
      labelEl.classList.add("is-fair");
    } else {
      labelEl.textContent = "Faible";
      labelEl.classList.add("is-poor");
    }
  }
}

function dotClass(status) {
  const s = String(status || "").toLowerCase();
  if (s === "pass") return "is-pass";
  if (s === "warn" || s === "warning") return "is-warn";
  if (s === "fail" || s === "error" || s === "problem") return "is-fail";
  if (s === "pending") return "is-pending";
  return "";
}

const expandedChecks = new Set();
let lastAnalysis = null;

function isRowExpandable(status) {
  const s = String(status || "").toLowerCase();
  return s === "fail" || s === "warn" || s === "warning";
}

function showDuplicatesModal() {
  const modal = document.getElementById("duplicatesModal");
  const list = document.getElementById("duplicatesModalList");
  const hint = document.getElementById("duplicatesModalHint");
  if (!modal || !list || !hint) return;

  const analysis = lastAnalysis && typeof lastAnalysis === "object" ? lastAnalysis : {};
  const items = Array.isArray(analysis.items) ? analysis.items : [];
  const dupItem = items.find((x) => String(x?.key || "") === "duplicates") || null;
  const affectedNames = Array.isArray(dupItem?.affected) ? dupItem.affected.map((x) => String(x || "").trim()).filter(Boolean) : [];

  const { images } = store.getState();
  const affected = affectedNames
    .map((name) => images.find((img) => String(img?.name || "") === name))
    .filter(Boolean);

  hint.textContent = affected.length
    ? `${affected.length} image(s) marquée(s) comme doublon / quasi-doublon.`
    : "Aucun doublon exploitable à afficher.";

  list.innerHTML = "";
  for (const img of affected) {
    const row = document.createElement("div");
    row.className = "dc-dup-item";

    const thumb = document.createElement("div");
    thumb.className = "dc-dup-thumb";
    const im = document.createElement("img");
    im.alt = "";
    im.src = img.dataUrl;
    thumb.appendChild(im);

    const nameBox = document.createElement("div");
    nameBox.className = "dc-dup-name";
    const strong = document.createElement("strong");
    strong.textContent = String(img.name || "image");
    strong.title = String(img.name || "");
    const sub = document.createElement("span");
    sub.textContent = "Cliquez sur “Supprimer” pour retirer cette image du dataset.";
    nameBox.appendChild(strong);
    nameBox.appendChild(sub);

    const btn = document.createElement("button");
    btn.className = "scraped-btn scraped-btn-danger";
    btn.type = "button";
    btn.textContent = "Supprimer";
    btn.addEventListener("click", () => {
      store.removeImage(img.id);
    });

    row.appendChild(thumb);
    row.appendChild(nameBox);
    row.appendChild(btn);
    list.appendChild(row);
  }

  modal.classList.remove("hidden");
}

function hideDuplicatesModal() {
  const modal = document.getElementById("duplicatesModal");
  if (!modal) return;
  modal.classList.add("hidden");
}

function renderChecklist(analysis) {
  const a = analysis && typeof analysis === "object" ? analysis : {};
  const items = Array.isArray(a.items) ? a.items : [];
  lastAnalysis = a;
  setScore(a.score_total);

  const checklist = el("avatarDatasetQualityChecklist");
  for (const row of checklist.querySelectorAll("[data-check-key]")) {
    const key = String(row.getAttribute("data-check-key") || "").trim();
    const item = items.find((x) => String(x?.key || "") === key) || null;
    const dot = row.querySelector(".avatar-quality-dot");
    const detailEl = row.querySelector(".avatar-quality-detail");
    const status = String(item?.status || "").toLowerCase();
    const canExpand = isRowExpandable(status);
    row.classList.toggle("is-expandable", canExpand);
    row.classList.toggle("is-expanded", canExpand && expandedChecks.has(key));
    row.setAttribute("role", canExpand ? "button" : "group");
    if (canExpand) {
      row.setAttribute("tabindex", "0");
      row.setAttribute("aria-expanded", expandedChecks.has(key) ? "true" : "false");
    } else {
      row.removeAttribute("tabindex");
      row.removeAttribute("aria-expanded");
    }
    if (detailEl) {
      const msg = String(item?.detail || "").trim();
      detailEl.textContent = msg || (status === "pending" ? "Analyse en cours…" : "—");
    }
    if (dot) {
      dot.classList.remove("is-pass", "is-warn", "is-fail", "is-muted");
      dot.classList.add(dotClass(item?.status) || "is-muted");
    }

    // Expanded details (only for warn/fail rows)
    let more = row.querySelector(".avatar-quality-more");
    if (!more) {
      more = document.createElement("div");
      more.className = "avatar-quality-more";
      row.appendChild(more);
    }
    if (!canExpand || !expandedChecks.has(key)) {
      more.textContent = "";
      continue;
    }

    const parts = [];
    const detail = String(item?.detail || "").trim();
    if (detail) parts.push(detail);
    const affected = Array.isArray(item?.affected) ? item.affected.map((x) => String(x || "").trim()).filter(Boolean) : [];
    if (affected.length) {
      parts.push(`Images concernées : ${affected.join(", ")}`);
    } else {
      parts.push("Images concernées : (non spécifié)");
    }
    more.textContent = parts.join("\n");
  }
}

// Click / keyboard expand for warn/fail checklist rows
(() => {
  const checklist = document.getElementById("avatarDatasetQualityChecklist");
  if (!checklist) return;
  checklist.addEventListener("click", (e) => {
    const row = e.target?.closest?.("[data-check-key]");
    if (!row) return;
    if (!row.classList.contains("is-expandable")) return;
    const key = String(row.getAttribute("data-check-key") || "").trim();
    if (!key) return;

    // For duplicates, open a dedicated modal with delete actions.
    if (key === "duplicates") {
      showDuplicatesModal();
      return;
    }

    if (expandedChecks.has(key)) expandedChecks.delete(key);
    else expandedChecks.add(key);
    // Re-render from last known analysis via DOM (we only need toggles); simplest is to force a store event:
    const { images } = store.getState();
    scheduleAnalyze(images);
  });
  checklist.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const row = e.target?.closest?.("[data-check-key]");
    if (!row) return;
    if (!row.classList.contains("is-expandable")) return;
    e.preventDefault();
    row.click();
  });
})();

// Duplicates modal wiring
(() => {
  const closeBtn = document.getElementById("duplicatesModalClose");
  const backdrop = document.getElementById("duplicatesModalBackdrop");
  closeBtn?.addEventListener("click", hideDuplicatesModal);
  backdrop?.addEventListener("click", hideDuplicatesModal);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideDuplicatesModal();
  });
})();

function setVisionStatusText(text) {
  el("visionStatusText").textContent = String(text || "").trim() || "—";
}

function setVisionError(text) {
  const msg = String(text || "").trim();
  const box = el("visionKeyError");
  box.textContent = msg;
  box.classList.toggle("hidden", !msg);
}

function setStorageHint(text) {
  el("visionStorageHint").textContent = String(text || "").trim() || "Stockée localement.";
}

function showVisionModal() {
  el("visionModal").classList.remove("hidden");
  setVisionError("");
  el("openaiKeyInput").value = "";
  el("openaiKeyInput").focus();
}

function hideVisionModal() {
  el("visionModal").classList.add("hidden");
  setVisionError("");
}

async function jpegPreviewDataUrl(sourceDataUrl, maxDim = 640, quality = 0.65) {
  const bitmap = await (async () => {
    // Avoid fetch(data:) quirks in packaged builds: decode data URL bytes directly.
    const s = String(sourceDataUrl || "");
    const m = s.match(/^data:([^;]+);base64,/i);
    const mime = (m?.[1] || "application/octet-stream").toLowerCase();
    const comma = s.indexOf(",");
    if (comma < 0) throw new Error("dataUrl invalide");
    const b64 = s.slice(comma + 1);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });
    return await createImageBitmap(blob);
  })();
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return canvas.toDataURL("image/jpeg", Math.min(1, Math.max(0.1, quality)));
}

const store = createDatasetStore();

let analyzeToken = 0;
let analyzeTimer = 0;
const ANALYZE_DEBOUNCE_MS = 250;

async function getVisionStatusCached() {
  try {
    return await window.dataChecker.getVisionStatus();
  } catch {
    return { enabled: false, reason: "Vision indisponible" };
  }
}

function logClient(message, extra = undefined) {
  try {
    window.dataChecker?.__log?.(message, extra);
  } catch {
    // ignore
  }
}

function scheduleAnalyze(images) {
  const token = ++analyzeToken;
  if (analyzeTimer) window.clearTimeout(analyzeTimer);
  analyzeTimer = window.setTimeout(async () => {
    try {
      const res = await analyzeLocal(images, { minSidePx: 512, blurVarianceMin: 18.0 });
      if (token !== analyzeToken) return;
      if (!res?.ok) return;

      const vision = await getVisionStatusCached();
      setVisionStatusText(vision?.enabled ? "Activée" : String(vision?.reason || "Désactivée"));
      if (vision?.encryptionAvailable === false) {
        setStorageHint("Stockée localement (non chiffrée — chiffrement OS indisponible).");
      } else {
        setStorageHint("Stockée localement (chiffrée par Windows).");
      }

      let analysis = res.analysis;
      if (vision?.enabled) {
        analysis = { ...analysis, items: setVisionPending(analysis.items) };
        analysis = recomputeScore(analysis);
      } else {
        analysis = { ...analysis, items: setVisionUnavailable(analysis.items, vision?.reason) };
        analysis = recomputeScore(analysis);
      }

      renderChecklist(analysis);

      // Run vision if enabled
      if (vision?.enabled) {
        try {
          // Keep vision fast and reliable: analyze a representative subset.
          const subset = images.slice(0, 16);
          const visionImages = [];
          for (const img of subset) {
            const dataUrl = await jpegPreviewDataUrl(img.dataUrl, 512, 0.6);
            visionImages.push({ name: img.name, dataUrl });
          }

          if (subset.length > 0 && visionImages.length === 0) {
            throw new Error("Vision : impossible de préparer les images");
          }

          const visionTimeoutMs = 90000;
          const visionRes = await Promise.race([
            window.dataChecker.visionAnalyze({ images: visionImages, model: vision?.model }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Vision : délai dépassé")), visionTimeoutMs))
          ]);

          if (token !== analyzeToken) return;
          const mergedItems = applyVisionResult(analysis.items, analysis.per_image, visionRes);
          const merged = recomputeScore({ ...analysis, items: mergedItems });
          renderChecklist(merged);
        } catch (visionErr) {
          if (token !== analyzeToken) return;
          const reason = String(visionErr?.message || "Vision indisponible").trim() || "Vision indisponible";
          const mergedItems = setVisionUnavailable(analysis.items, reason);
          const merged = recomputeScore({ ...analysis, items: mergedItems });
          renderChecklist(merged);
        }
      }
    } catch {
      if (token !== analyzeToken) return;
      setScore(NaN);
    }
  }, ANALYZE_DEBOUNCE_MS);
}

store.subscribe(() => {
  const { images } = store.getState();
  setCount(images.length);
  renderGrid(images);
  scheduleAnalyze(images);
});

// Initial render
setCount(0);
renderGrid([]);
setScore(NaN);
setVisionStatusText("Vision désactivée ou clé API OpenAI manquante");

const dropzone = el("avatarUploadDropzone");
const chooseBtn = el("avatarChooseImagesBtn");
const exportBtn = el("exportBtn");

function setExportStatus(text) {
  const node = document.getElementById("exportStatusText");
  if (node) node.textContent = String(text || "").trim() || "—";
}

// Vision settings modal
el("visionSettingsBtn").addEventListener("click", async () => {
  try {
    const v = await window.dataChecker.getVisionStatus();
    setStorageHint(v?.encryptionAvailable === false ? "Stored locally (unencrypted — OS encryption unavailable)." : "Stored locally (encrypted by Windows).");
  } catch {
    setStorageHint("Stored locally.");
  }
  showVisionModal();
});
el("visionModalClose").addEventListener("click", hideVisionModal);
el("visionModalBackdrop").addEventListener("click", hideVisionModal);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideVisionModal();
});
el("saveKeyBtn").addEventListener("click", async () => {
  setVisionError("");
  const key = String(el("openaiKeyInput").value || "").trim();
  if (!key) return setVisionError("La clé API est obligatoire.");
  try {
    await window.dataChecker.setOpenAIApiKey(key);
    hideVisionModal();
    // Force re-analyze with vision.
    const { images } = store.getState();
    scheduleAnalyze(images);
  } catch (e) {
    setVisionError(String(e?.message || "Impossible d’enregistrer la clé"));
  }
});
el("clearKeyBtn").addEventListener("click", async () => {
  setVisionError("");
  try {
    await window.dataChecker.clearOpenAIApiKey();
    hideVisionModal();
    const { images } = store.getState();
    scheduleAnalyze(images);
  } catch (e) {
    setVisionError(String(e?.message || "Impossible d’effacer la clé"));
  }
});

dropzone.addEventListener("click", async () => {
  logClient("clic dropzone");
  if (!window.dataChecker?.selectImages) {
    const err = "Erreur : l’API de l’application n’est pas disponible (preload non chargé).";
    const box = document.getElementById("avatarUploadError");
    if (box) {
      box.textContent = err;
      box.classList.remove("hidden");
    }
    return;
  }
  try {
    const paths = await window.dataChecker.selectImages();
    const items = await ingestPathsFromDialog(paths);
    store.addImages(items);
  } catch (e) {
    const msg = String(e?.message || "Impossible d’ouvrir le sélecteur de fichiers.");
    const box = document.getElementById("avatarUploadError");
    if (box) {
      box.textContent = msg;
      box.classList.remove("hidden");
    }
  }
});

chooseBtn.addEventListener("click", async (e) => {
  e.preventDefault();
  e.stopPropagation();
  logClient("clic bouton choisir des images");
  if (!window.dataChecker?.selectImages) {
    const err = "Erreur : l’API de l’application n’est pas disponible (preload non chargé).";
    const box = document.getElementById("avatarUploadError");
    if (box) {
      box.textContent = err;
      box.classList.remove("hidden");
    }
    return;
  }
  try {
    const paths = await window.dataChecker.selectImages();
    const items = await ingestPathsFromDialog(paths);
    store.addImages(items);
  } catch (e2) {
    const msg = String(e2?.message || "Impossible d’ouvrir le sélecteur de fichiers.");
    const box = document.getElementById("avatarUploadError");
    if (box) {
      box.textContent = msg;
      box.classList.remove("hidden");
    }
  }
});

dropzone.addEventListener("keydown", async (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    const paths = await window.dataChecker.selectImages();
    const items = await ingestPathsFromDialog(paths);
    store.addImages(items);
  }
});

dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("is-dragover");
});

dropzone.addEventListener("dragleave", () => {
  dropzone.classList.remove("is-dragover");
});

dropzone.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropzone.classList.remove("is-dragover");

  const items = await ingestFilesFromDrop(e.dataTransfer?.files);
  store.addImages(items);
});

exportBtn.addEventListener("click", async (e) => {
  e.preventDefault();
  setExportStatus("Choix du dossier…");
  const { images } = store.getState();
  if (!images.length) return setExportStatus("Aucune image à exporter.");

  const folder = await window.dataChecker.chooseExportFolder();
  if (!folder?.ok) return setExportStatus("Export annulé.");

  const datasetBaseName = String(document.getElementById("exportBaseName")?.value || "").trim() || "subject";
  const triggerWord = String(document.getElementById("exportTriggerWord")?.value || "").trim();
  const captionPrefix = String(document.getElementById("exportCaptionPrefix")?.value || "").trim();

  setExportStatus("Préparation des images (captions)…");
  try {
    // Build smaller JPEG previews for caption generation (faster OpenAI calls).
    const toExport = [];
    for (let i = 0; i < images.length; i++) {
      const x = images[i];
      let captionDataUrl = "";
      try {
        captionDataUrl = await jpegPreviewDataUrl(x.dataUrl, 1024, 0.7);
      } catch {
        captionDataUrl = "";
      }
      toExport.push({ name: x.name, dataUrl: x.dataUrl, captionDataUrl });
    }

    setExportStatus("Export en cours…");
    const res = await window.dataChecker.runExport({
      outDir: folder.dir,
      images: toExport,
      datasetBaseName,
      triggerWord,
      captionPrefix
    });
    if (res?.ok) {
      const okCount = Number(res.count || 0);
      const imgW = Number(res.imagesWritten || 0);
      const txtW = Number(res.captionsWritten || 0);
      const aiW = Number(res.captionsOpenAI || 0);
      const fbW = Number(res.captionsFallback || 0);
      const failed = Number(res.failed || 0);
      const base = `Export terminé : ${okCount} image(s) dans ${res.outDir}`;
      const extra = ` (images: ${imgW}, .txt: ${txtW}, GPT: ${aiW}, défaut: ${fbW}, échecs: ${failed})`;
      setExportStatus(base + extra);
    }
    else setExportStatus("Échec de l’export.");
  } catch (err) {
    setExportStatus(String(err?.message || "Échec de l’export."));
  }
});

