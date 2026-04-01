import { buildItem, scoreTotal } from "./autoflowChecklist.js";

function setItem(items, key, status, detail, affected = undefined) {
  return (items || []).map((it) => {
    if (String(it?.key || "") !== String(key)) return it;
    return buildItem({
      key,
      weight: it.weight,
      status,
      detail,
      affected: affected !== undefined ? affected : it.affected
    });
  });
}

export function setVisionPending(items) {
  let out = items;
  out = setItem(out, "one_person", "pending", "Analyse en cours…", []);
  out = setItem(out, "angles", "pending", "Analyse en cours…", []);
  return out;
}

export function setVisionUnavailable(items, reason) {
  const msg = String(reason || "Vision désactivée").trim() || "Vision désactivée";
  let out = items;
  out = setItem(out, "one_person", "warn", msg, []);
  out = setItem(out, "angles", "warn", msg, []);
  return out;
}

export function applyVisionResult(items, perImage, visionPayload) {
  const result = visionPayload && typeof visionPayload === "object" ? visionPayload : {};
  if (!result.ok) return setVisionUnavailable(items, result.reason);

  const data = result.data && typeof result.data === "object" ? result.data : {};
  const rows = Array.isArray(data.images) ? data.images : [];

  const byName = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const name = String(row.name || "").trim();
    if (!name) continue;
    byName.set(name, {
      people: String(row.people || "").trim(),
      angle: String(row.angle || "").trim()
    });
  }

  const affectedOnePerson = [];
  const angles = { front: 0, three_quarter: 0, side: 0, unknown: 0 };

  const subset = (perImage || []).slice(0, 24);
  for (const img of subset) {
    const name = String(img?.name || "").trim();
    const meta = byName.get(name) || {};
    const people = String(meta.people || "").trim();
    const angle = String(meta.angle || "").trim();
    if (people === "0" || people === "2+") affectedOnePerson.push(name);
    if (Object.prototype.hasOwnProperty.call(angles, angle)) angles[angle] += 1;
    else angles.unknown += 1;
  }

  const total = Math.max(1, Math.min(24, subset.length));
  const badPeople = affectedOnePerson.length;
  let out = items;

  if (badPeople === 0) {
    out = setItem(out, "one_person", "pass", "Toutes les images semblent contenir une seule personne", []);
  } else {
    const ratio = badPeople / Math.max(1, total);
    const status = ratio <= 0.15 ? "warn" : "fail";
    out = setItem(out, "one_person", status, `${badPeople} image(s) peuvent contenir 0 ou plusieurs personnes`, affectedOnePerson.slice(0, 60));
  }

  // Angle variety (more strict):
  // - Not enough to have categories present once; we require real distribution (avoid 90% "front").
  // - Penalize high "unknown" share as it usually correlates with repetitive selfies / poor framing.
  const front = angles.front || 0;
  const threeQuarter = angles.three_quarter || 0;
  const side = angles.side || 0;
  const unknown = angles.unknown || 0;

  const totalAngles = Math.max(1, Math.min(24, subset.length));
  const knownTotal = front + threeQuarter + side;
  const unknownShare = unknown / totalAngles;
  const dominantKnown = Math.max(front, threeQuarter, side);
  const dominantShare = knownTotal > 0 ? dominantKnown / knownTotal : 1;

  const diversity = ["front", "three_quarter", "side"].reduce((acc, k) => acc + (angles[k] > 0 ? 1 : 0), 0);
  const minSideForPass = Math.max(2, Math.ceil(totalAngles * 0.12));
  const minThreeQuarterForPass = Math.max(1, Math.ceil(totalAngles * 0.08));

  // PASS: all 3 angles present, meaningful amounts of side + 3/4, and no single angle dominates.
  const pass =
    diversity === 3 &&
    side >= minSideForPass &&
    threeQuarter >= minThreeQuarterForPass &&
    dominantShare <= 0.65 &&
    unknownShare <= 0.25;

  // WARN: some diversity but still too concentrated or missing one angle in meaningful quantity.
  const warn =
    (diversity === 3 && dominantShare <= 0.8 && unknownShare <= 0.4 && side >= 1) ||
    (diversity === 2 && dominantShare <= 0.7 && unknownShare <= 0.35);

  const breakdown = `face: ${front}, 3/4: ${threeQuarter}, profil: ${side}, inconnu: ${unknown}`;

  if (pass) {
    out = setItem(out, "angles", "pass", `Bonne diversité d’angles (répartition équilibrée) — ${breakdown}`, []);
  } else if (warn) {
    out = setItem(
      out,
      "angles",
      "warn",
      `Diversité d’angles limitée (trop concentré sur un angle). Ajoutez de vrais profils et 3/4 — ${breakdown}`,
      []
    );
  } else {
    out = setItem(
      out,
      "angles",
      "fail",
      `Faible diversité d’angles : la plupart des images semblent prises sous un angle trop similaire — ${breakdown}`,
      []
    );
  }

  return out;
}

export function recomputeScore(analysis) {
  const a = analysis && typeof analysis === "object" ? analysis : {};
  const items = Array.isArray(a.items) ? a.items : [];
  return { ...a, score_total: scoreTotal(items) };
}

