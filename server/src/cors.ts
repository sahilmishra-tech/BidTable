export function getCorsOptions() {
  const origins = (process.env.ALLOWED_ORIGINS ?? "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.includes("*") && origins.length > 1) {
    throw new Error('ALLOWED_ORIGINS must be "*" by itself or a comma-separated list of exact origins.');
  }

  if (origins.includes("*")) {
    console.warn("CORS is open to every origin because ALLOWED_ORIGINS=*.");
    return { origin: true as const, credentials: true as const };
  }

  return { origin: origins, credentials: true as const };
}
