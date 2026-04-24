const idCounters = new Map();
const BASE_WORDS_PER_MINUTE = 185;

export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function compareText(left, right) {
  return String(left).localeCompare(String(right), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

export function countWords(text) {
  const normalized = String(text ?? "").trim();

  if (!normalized) {
    return 0;
  }

  try {
    return normalized.match(/\b[\p{L}\p{N}'’-]+\b/gu)?.length ?? 0;
  } catch {
    return normalized.match(/[A-Za-z0-9']+/g)?.length ?? 0;
  }
}

export function createId(prefix = "id") {
  const nextValue = (idCounters.get(prefix) ?? 0) + 1;
  idCounters.set(prefix, nextValue);
  return `${prefix}-${nextValue}`;
}

export function escapeAttribute(value) {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function estimateDurationMsFromWords(wordCount, rate = 1) {
  const safeRate = clamp(Number(rate) || 1, 0.6, 2.4);
  const words = Math.max(1, Number(wordCount) || 0);
  const minutes = words / (BASE_WORDS_PER_MINUTE * safeRate);
  return Math.max(1200, Math.round(minutes * 60_000));
}

export function formatDuration(milliseconds) {
  const safeMilliseconds = Math.max(0, Math.round(milliseconds));
  const totalSeconds = Math.round(safeMilliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }

  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }

  return `${seconds}s`;
}

export function getSystemTheme() {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function normalizeWhitespace(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripExtension(fileName) {
  return String(fileName ?? "").replace(/\.[^.]+$/, "");
}
