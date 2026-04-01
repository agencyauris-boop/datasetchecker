// Caption generation aligned with AUTOFLOW/app/avatar_dataset_prep.py (generate_avatar_caption_via_openai)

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

function imageBytesToJpegDataUrl(imageBytes) {
  // We already have image bytes from a dataURL. To match AUTOFLOW behavior (JPEG resized),
  // we keep original bytes here. The Responses API accepts PNG/JPEG data URLs.
  // Caller should pass a data URL for best control; this helper is unused.
  const b64 = Buffer.from(imageBytes || Buffer.alloc(0)).toString("base64");
  return `data:image/jpeg;base64,${b64}`;
}

async function generateCaptionViaOpenAI({ apiKey, model, imageDataUrl }) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("La clé API OpenAI n’est pas configurée.");

  const prompt =
    "Create one short training caption for a person LoRa dataset from this image. " +
    "Return exactly one plain-text line. " +
    "Start with '[trigger],'. " +
    "Use concise comma-separated visual attributes (person, hair, expression, pose, clothing, setting/light). " +
    "No hashtags, no quotes, no artistic prose, no camera jargon.";

  const payload = {
    model: String(model || "gpt-4.1-mini").trim() || "gpt-4.1-mini",
    temperature: 0.2,
    max_output_tokens: 120,
    input: [
      {
        role: "system",
        content: [{ type: "input_text", text: "You write concise factual training captions. Output one plain-text line only." }]
      },
      {
        role: "user",
        content: [
          { type: "input_text", text: prompt },
          { type: "input_image", image_url: String(imageDataUrl || "").trim() || imageBytesToJpegDataUrl(Buffer.alloc(0)) }
        ]
      }
    ],
    text: {
      format: {
        type: "json_schema",
        name: "avatar_dataset_caption",
        schema: {
          type: "object",
          properties: { caption: { type: "string", minLength: 1 } },
          required: ["caption"],
          additionalProperties: false
        },
        strict: true
      }
    }
  };

  const controller = new AbortController();
  const timeoutMs = 45000;
  const t = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(OPENAI_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (e) {
    const name = String(e?.name || "Error");
    const msg = String(e?.message || "").trim();
    if (name === "AbortError") throw new Error("Caption : délai dépassé");
    if (name === "TypeError" && /fetch failed|failed to fetch/i.test(msg)) {
      throw new Error("Caption : échec réseau (fetch). Vérifiez Internet / pare-feu / proxy.");
    }
    throw new Error(msg ? `Caption : ${msg}` : `Caption : erreur (${name})`);
  } finally {
    clearTimeout(t);
  }

  if (res.status === 401) throw new Error("OpenAI 401 (non autorisé)");
  if (!res.ok) {
    let more = "";
    try {
      const txt = await res.text();
      more = txt ? ` — ${txt.slice(0, 400)}` : "";
    } catch {}
    throw new Error(`OpenAI HTTP ${res.status}${more}`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error("Réponse OpenAI illisible (JSON invalide)");
  }
  return parseOutputText(data);
}

module.exports = {
  generateCaptionViaOpenAI
};

