const { app, safeStorage } = require("electron");
const fs = require("fs/promises");
const path = require("path");

function settingsPath() {
  return path.join(app.getPath("userData"), "settings.json");
}

async function readJson(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    const data = JSON.parse(raw);
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

async function writeJson(filePath, data) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
}

function encryptIfPossible(plaintext) {
  const text = String(plaintext || "");
  if (!text) return { kind: "empty", value: "" };
  if (safeStorage?.isEncryptionAvailable?.()) {
    const buf = safeStorage.encryptString(text);
    return { kind: "encrypted", value: buf.toString("base64") };
  }
  return { kind: "plaintext", value: text };
}

function decryptIfPossible(record) {
  const kind = String(record?.kind || "").trim();
  const value = String(record?.value || "");
  if (!value) return "";
  if (kind === "encrypted") {
    try {
      const buf = Buffer.from(value, "base64");
      return safeStorage.decryptString(buf);
    } catch {
      return "";
    }
  }
  if (kind === "plaintext") return value;
  return "";
}

async function loadSettings() {
  return await readJson(settingsPath());
}

async function saveSettings(next) {
  await writeJson(settingsPath(), next);
}

async function setApiKey(apiKey) {
  const current = await loadSettings();
  const stored = encryptIfPossible(apiKey);
  const next = {
    ...current,
    openai: {
      ...(current.openai || {}),
      apiKey: stored,
      // Keep defaults aligned with AUTOFLOW's _openai_vision_model fallback.
      model: String(current?.openai?.model || "gpt-4.1-mini")
    }
  };
  await saveSettings(next);
  return true;
}

async function clearApiKey() {
  const current = await loadSettings();
  const next = {
    ...current,
    openai: {
      ...(current.openai || {}),
      apiKey: { kind: "empty", value: "" },
      model: String(current?.openai?.model || "gpt-4.1-mini")
    }
  };
  await saveSettings(next);
  return true;
}

async function getOpenAIConfig() {
  const current = await loadSettings();
  const apiKey = decryptIfPossible(current?.openai?.apiKey);
  const model = String(current?.openai?.model || "gpt-4.1-mini").trim() || "gpt-4.1-mini";
  const storageKind = String(current?.openai?.apiKey?.kind || "empty");
  return {
    apiKey,
    model,
    storageKind,
    encryptionAvailable: Boolean(safeStorage?.isEncryptionAvailable?.())
  };
}

module.exports = {
  settingsPath,
  getOpenAIConfig,
  setApiKey,
  clearApiKey
};

