// OpenAI Vision call ported from AUTOFLOW/app/avatar_dataset_quality.py (_openai_vision_analyze)

const OPENAI_URL = "https://api.openai.com/v1/responses";

function parseOutputText(data) {
  const direct = String(data?.output_text || "").trim();
  if (direct) return direct;
  const output = data?.output;
  if (Array.isArray(output)) {
    for (const item of output) {
      const content = item?.content;
      if (!Array.isArray(content)) continue;
      for (const chunk of content) {
        const t = String(chunk?.type || "").trim().toLowerCase();
        if (t === "output_text" || t === "text") {
          const text = String(chunk?.text || "").trim();
          if (text) return text;
        }
      }
    }
  }
  return "";
}

const STRICT_JSON_RE = /\{[\s\S]*\}/;

function extractJson(text) {
  const raw = String(text || "").trim();
  if (!raw) return {};
  const m = raw.match(STRICT_JSON_RE);
  if (!m) return {};
  try {
    const data = JSON.parse(m[0]);
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

async function openaiVisionAnalyze({ apiKey, model, images }) {
  if (!apiKey) return { ok: false, skipped: true, reason: "Vision désactivée ou clé API OpenAI manquante" };

  const subset = Array.isArray(images) ? images.slice(0, 24) : [];
  const content = [
    {
      type: "input_text",
      text:
        'For each image, detect (1) number of people visible: 0,1,2+; (2) dominant face angle: front, three_quarter, side, unknown. Return STRICT JSON: {"images":[{"name":"...","people":"0|1|2+","angle":"front|three_quarter|side|unknown"}]}.'
    }
  ];

  for (const row of subset) {
    const name = String(row?.name || "").trim();
    const dataUrl = String(row?.dataUrl || "").trim();
    if (!name || !dataUrl) continue;
    content.push({ type: "input_image", image_url: dataUrl });
    content.push({ type: "input_text", text: `name: ${name}` });
  }

  const payload = {
    model: String(model || "gpt-4.1-mini"),
    temperature: 0.0,
    max_output_tokens: 800,
    input: [{ role: "user", content }]
  };

  try {
    const controller = new AbortController();
    // AUTOFLOW server uses ~75s; local desktop may be slower depending on network/proxy.
    const timeoutMs = 75000;
    const t = setTimeout(() => controller.abort(), timeoutMs);

    const res = await fetch(OPENAI_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(t);

    if (res.status === 401) return { ok: false, skipped: true, reason: "OpenAI 401 (non autorisé)" };
    if (!res.ok) {
      let more = "";
      try {
        const txt = await res.text();
        more = txt ? ` — ${txt.slice(0, 400)}` : "";
      } catch {}
      return { ok: false, skipped: true, reason: `OpenAI HTTP ${res.status}${more}` };
    }

    let data;
    try {
      data = await res.json();
    } catch (jsonErr) {
      return { ok: false, skipped: true, reason: "Réponse OpenAI illisible (JSON invalide)" };
    }
    const text = parseOutputText(data);
    const extracted = extractJson(text);
    if (!extracted || typeof extracted !== "object" || !Array.isArray(extracted.images)) {
      return { ok: false, skipped: true, reason: "Réponse OpenAI inattendue (format JSON manquant)" };
    }
    return { ok: true, data: extracted };
  } catch (e) {
    const name = String(e?.name || "Error");
    const msg = String(e?.message || "").trim();
    if (name === "AbortError") return { ok: false, skipped: true, reason: "Vision : délai dépassé" };
    // Typical network failure in Node/Electron: TypeError: fetch failed (surface a better hint)
    if (name === "TypeError" && /fetch failed|failed to fetch/i.test(msg)) {
      return { ok: false, skipped: true, reason: "Vision : échec réseau (fetch). Vérifiez Internet / pare-feu / proxy." };
    }
    return { ok: false, skipped: true, reason: msg ? `Vision : ${msg}` : `Vision : erreur (${name})` };
  }
}

module.exports = {
  openaiVisionAnalyze
};

