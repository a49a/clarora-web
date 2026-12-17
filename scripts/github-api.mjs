// Shared headers for build-time GitHub API requests. The token is optional for
// local builds, but CI workflows pass CLARORA_GITHUB_TOKEN to avoid anonymous
// rate limits and to authenticate release metadata fetches.
export function githubHeaders(extra = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "clarora-web-build",
    ...extra,
  };
  const token = process.env.CLARORA_GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}
