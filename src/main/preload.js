const { contextBridge, ipcRenderer } = require("electron");
const path = require("path");

function isAllowedExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return ext === ".jpg" || ext === ".jpeg" || ext === ".png";
}

try {
  ipcRenderer.send("log:write", { source: "preload", message: "preload chargé" });
} catch {
  // ignore
}

contextBridge.exposeInMainWorld("dataChecker", {
  __log: (message, extra) => {
    try {
      ipcRenderer.send("log:write", { source: "renderer", message: String(message || ""), extra });
    } catch {
      // ignore
    }
  },
  selectImages: async () => {
    try {
      ipcRenderer.send("log:write", { source: "preload", message: "selectImages() appelé" });
    } catch {}
    const paths = await ipcRenderer.invoke("images:openDialog");
    try {
      ipcRenderer.send("log:write", { source: "preload", message: "images:openDialog retourné", extra: { count: (paths || []).length } });
    } catch {}
    return (paths || []).filter((p) => typeof p === "string" && isAllowedExt(p));
  },
  readImageAsDataUrl: async (filePath) => {
    if (typeof filePath !== "string" || !isAllowedExt(filePath)) {
      throw new Error("Type de fichier non pris en charge. Autorisés : jpg, jpeg, png.");
    }
    return await ipcRenderer.invoke("images:readAsDataUrl", filePath);
  },
  getVisionStatus: async () => {
    return await ipcRenderer.invoke("settings:getVisionStatus");
  },
  setOpenAIApiKey: async (apiKey) => {
    return await ipcRenderer.invoke("settings:setOpenAIApiKey", apiKey);
  },
  clearOpenAIApiKey: async () => {
    return await ipcRenderer.invoke("settings:clearOpenAIApiKey");
  },
  visionAnalyze: async ({ images, model } = {}) => {
    return await ipcRenderer.invoke("vision:analyze", { images, model });
  },
  chooseExportFolder: async () => {
    return await ipcRenderer.invoke("export:chooseFolder");
  },
  runExport: async ({ outDir, images, datasetBaseName, triggerWord, captionPrefix, model } = {}) => {
    return await ipcRenderer.invoke("export:run", {
      outDir,
      images,
      datasetBaseName,
      triggerWord,
      captionPrefix,
      model,
      useCaptions: true,
      useOpenAI: true
    });
  }
});

