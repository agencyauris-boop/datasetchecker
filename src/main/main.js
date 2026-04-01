const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const { getOpenAIConfig, setApiKey, clearApiKey, settingsPath } = require("./settingsStore");
const { openaiVisionAnalyze } = require("./openaiVision");
const { exportDataset } = require("./avatarDatasetExport");
const { generateCaptionViaOpenAI } = require("./openaiCaption");

const LOG_FILE_NAME = "datachecker.log";

async function logLine(source, message, extra = undefined) {
  try {
    const base = app.getPath("userData");
    const filePath = path.join(base, LOG_FILE_NAME);
    const ts = new Date().toISOString();
    const payload = extra ? ` ${JSON.stringify(extra)}` : "";
    await fs.appendFile(filePath, `[${ts}] [${source}] ${String(message || "")}${payload}\n`, "utf-8");
  } catch {
    // ignore logging errors
  }
}

function isAllowedImagePath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return ext === ".jpg" || ext === ".jpeg" || ext === ".png";
}

function mimeFromPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "application/octet-stream";
}

async function readFileAsDataUrl(filePath) {
  if (!isAllowedImagePath(filePath)) {
    throw new Error("Type de fichier non pris en charge. Autorisés : jpg, jpeg, png.");
  }
  const buf = await fs.readFile(filePath);
  const mime = mimeFromPath(filePath);
  return `data:${mime};base64,${buf.toString("base64")}`;
}

function createMainWindow() {
  const preloadPath = path.join(app.getAppPath(), "src", "main", "preload.js");
  logLine("main", "createMainWindow", { preloadPath, appPath: app.getAppPath() });
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: "#0b0c0f",
    title: "Data Checker",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      // Required so preload can `require("electron")` and expose contextBridge APIs reliably in packaged builds.
      sandbox: false
    }
  });

  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  return win;
}

app.whenReady().then(() => {
  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("images:openDialog", async () => {
  await logLine("main", "images:openDialog");
  const res = await dialog.showOpenDialog({
    title: "Sélectionner des images du dataset",
    properties: ["openFile", "multiSelections"],
    filters: [
      { name: "Images", extensions: ["jpg", "jpeg", "png"] }
    ]
  });

  if (res.canceled) return [];
  return (res.filePaths || []).filter(isAllowedImagePath);
});

ipcMain.on("log:write", async (_evt, payload) => {
  const src = String(payload?.source || "renderer").slice(0, 32);
  const msg = String(payload?.message || "").slice(0, 4000);
  const extra = payload?.extra;
  await logLine(src, msg, extra);
});

ipcMain.handle("images:readAsDataUrl", async (_evt, filePath) => {
  if (typeof filePath !== "string") throw new Error("Invalid filePath");
  return await readFileAsDataUrl(filePath);
});

ipcMain.handle("settings:getVisionStatus", async () => {
  const cfg = await getOpenAIConfig();
  const hasKey = Boolean(String(cfg.apiKey || "").trim());
  const enabled = hasKey;
  const reason = enabled ? "Vision activée" : "Vision désactivée ou clé API OpenAI manquante";
  return {
    enabled,
    reason,
    model: cfg.model,
    encryptionAvailable: cfg.encryptionAvailable,
    settingsPath: settingsPath()
  };
});

ipcMain.handle("settings:setOpenAIApiKey", async (_evt, apiKey) => {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("La clé API est obligatoire");
  await setApiKey(key);
  return { ok: true };
});

ipcMain.handle("settings:clearOpenAIApiKey", async () => {
  await clearApiKey();
  return { ok: true };
});

ipcMain.handle("vision:analyze", async (_evt, payload) => {
  const cfg = await getOpenAIConfig();
  const images = Array.isArray(payload?.images) ? payload.images : [];
  const model = String(payload?.model || cfg.model || "gpt-4.1-mini");
  // Keep key strictly in main process.
  await logLine("main", "vision:analyze start", { count: images.length, model });
  const out = await openaiVisionAnalyze({ apiKey: cfg.apiKey, model, images });
  await logLine("main", "vision:analyze done", { ok: Boolean(out?.ok), reason: String(out?.reason || "") });
  return out;
});

ipcMain.handle("export:chooseFolder", async () => {
  const res = await dialog.showOpenDialog({
    title: "Choisir le dossier d’export",
    properties: ["openDirectory", "createDirectory"]
  });
  if (res.canceled) return { ok: false, canceled: true };
  const dir = (res.filePaths || [])[0];
  return dir ? { ok: true, dir } : { ok: false, canceled: true };
});

ipcMain.handle("export:run", async (_evt, payload) => {
  const cfg = await getOpenAIConfig();
  const outDir = String(payload?.outDir || "").trim();
  const images = Array.isArray(payload?.images) ? payload.images : [];
  const datasetBaseName = String(payload?.datasetBaseName || "").trim();
  const triggerWord = String(payload?.triggerWord || "").trim();
  const captionPrefix = String(payload?.captionPrefix || "").trim();

  const model = String(payload?.model || cfg.model || "gpt-4.1-mini");

  const useCaptions = Boolean(payload?.useCaptions ?? true);
  const useOpenAI = Boolean(payload?.useOpenAI ?? true);

  const captionGenerator = useCaptions
    ? async ({ imageBytes }) => {
        if (!useOpenAI) return "";
        if (!cfg.apiKey) throw new Error("OpenAI API key is not configured.");
        // Use the original dataURL directly for better compatibility (PNG/JPEG).
        // We reconstruct from bytes is not possible without mime; renderer passes dataUrl anyway.
        // This generator is overridden below if imageDataUrl is provided.
        return "";
      }
    : null;

  // Prefer caption generation using imageDataUrl passed from renderer for correctness.
  const imageDataUrlByName = new Map();
  for (const row of images) {
    const n = String(row?.name || "").trim();
    const u = String(row?.dataUrl || "").trim();
    const cu = String(row?.captionDataUrl || "").trim();
    // Use smaller captionDataUrl when provided (faster), fallback to original dataUrl.
    if (n && (cu || u)) imageDataUrlByName.set(n, cu || u);
  }

  const captionGenerator2 = useCaptions
    ? async ({ originalName }) => {
        if (!useOpenAI) return "";
        if (!cfg.apiKey) throw new Error("OpenAI API key is not configured.");
        const dataUrl = imageDataUrlByName.get(String(originalName || "").trim());
        const imageDataUrl = dataUrl || "";
        return await generateCaptionViaOpenAI({ apiKey: cfg.apiKey, model, imageDataUrl });
      }
    : null;

  await logLine("main", "export:start", { outDir, count: images.length, model });
  const result = await exportDataset({
    outDir,
    images,
    datasetBaseName,
    triggerWord,
    captionPrefix,
    captionGenerator: captionGenerator2 || captionGenerator
  });
  await logLine("main", "export:done", {
    ok: Boolean(result?.ok),
    imagesWritten: result?.imagesWritten,
    captionsWritten: result?.captionsWritten,
    captionsOpenAI: result?.captionsOpenAI,
    captionsFallback: result?.captionsFallback,
    failed: result?.failed
  });
  if (Array.isArray(result?.failures) && result.failures.length) {
    await logLine("main", "export:failures", { sample: result.failures.slice(0, 5) });
  }
  return result;
});

