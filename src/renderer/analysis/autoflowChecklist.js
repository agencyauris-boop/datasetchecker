// Ported from AUTOFLOW/app/avatar_dataset_quality.py

export const AUTOFLOW_CHECKS = [
  // Weights tuned for stricter penalties on repetition/pose similarity.
  // Total must stay at 100.
  { key: "image_count", weight: 15, title: "Image count" },
  // Formats is a hard requirement (ON/OFF), not a score contributor.
  { key: "formats", weight: 0, title: "Formats" },
  { key: "resolution", weight: 15, title: "Resolution" },
  { key: "one_person", weight: 15, title: "One person" },
  { key: "duplicates", weight: 30, title: "Duplicates" },
  { key: "angles", weight: 15, title: "Angle variety" },
  { key: "blur", weight: 10, title: "Blur" }
];

export function statusPoints(weight, status) {
  const s = String(status || "").trim().toLowerCase();
  if (s === "pass") return Number(weight);
  if (s === "warn") return Number(weight) * 0.6;
  if (s === "pending") return 0;
  return 0;
}

export function buildItem({ key, weight, status, detail, affected = [] }) {
  const safeKey = String(key || "").trim();
  const safeWeight = Number.isFinite(Number(weight)) ? Number(weight) : 0;
  const safeStatus = String(status || "").trim().toLowerCase() || "fail";
  const safeDetail = String(detail || "").trim() || "—";
  const safeAffected = Array.from(affected || []).map((x) => String(x || "").trim()).filter(Boolean);
  return {
    key: safeKey,
    weight: safeWeight,
    status: safeStatus,
    points: Number(statusPoints(safeWeight, safeStatus).toFixed(2)),
    detail: safeDetail,
    affected: safeAffected
  };
}

export function scoreTotal(items) {
  const sum = (items || []).reduce((acc, it) => acc + Number(it?.points || 0), 0);
  return Number(sum.toFixed(2));
}

