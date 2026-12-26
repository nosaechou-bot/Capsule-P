/**
 * GitHub Releases auto-update helper.
 * Queries ONLY the official public repository's GitHub Releases API —
 * zero extra or custom update servers are referenced or contacted.
 */

export const GITHUB_REPO_SLUG = "nosaechou-bot/Capsule-P";
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO_SLUG}/releases/latest`;
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO_SLUG}/releases`;
export const GITHUB_DOWNLOAD_PREFIX = `https://github.com/${GITHUB_REPO_SLUG}/releases/download/`;

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  downloadUrl: string | null;
  assetName: string | null;
}

export function parseSemver(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/i, "").split("-")[0];
  const parts = cleaned.split(".");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return [nums[0], nums[1], nums[2] ?? 0];
}

/**
 * Returns >0 if `a > b`, <0 if `a < b`, 0 if equal or unparseable.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

interface GitHubAssetLike {
  name?: unknown;
  browser_download_url?: unknown;
}

interface GitHubReleaseLike {
  tag_name?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

export function parseGitHubReleasePayload(
  currentVersion: string,
  payload: unknown,
): UpdateCheckResult {
  const rec = (payload && typeof payload === "object" ? payload : {}) as GitHubReleaseLike;
  const tagName = typeof rec.tag_name === "string" ? rec.tag_name.trim() : "";
  const latestVersion = tagName.replace(/^v/i, "") || currentVersion;
  const htmlUrl =
    typeof rec.html_url === "string" && rec.html_url.startsWith(GITHUB_RELEASES_URL)
      ? rec.html_url
      : GITHUB_RELEASES_URL;

  const assets: GitHubAssetLike[] = Array.isArray(rec.assets) ? rec.assets : [];
  const validAssets = assets
    .map((a) => ({
      name: typeof a?.name === "string" ? a.name : "",
      url: typeof a?.browser_download_url === "string" ? a.browser_download_url : "",
    }))
    .filter(
      (a) =>
        a.name.endsWith(".exe") &&
        a.url.startsWith(GITHUB_DOWNLOAD_PREFIX) &&
        !/[\s"'`<>|&;]/.test(a.url),
    );

  // Prefer NSIS x64 setup installer, fall back to portable .exe
  const preferred =
    validAssets.find((a) => /-setup\.exe$/i.test(a.name)) ?? validAssets[0] ?? null;

  return {
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    currentVersion: currentVersion.replace(/^v/i, ""),
    latestVersion,
    releaseUrl: htmlUrl,
    downloadUrl: preferred?.url ?? null,
    assetName: preferred?.name ?? null,
  };
}

export async function checkForGitHubUpdate(
  currentVersion: string,
  fetcher: typeof fetch = fetch,
): Promise<UpdateCheckResult> {
  const res = await fetcher(GITHUB_RELEASES_API, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}`);
  }
  const data = await res.json();
  return parseGitHubReleasePayload(currentVersion, data);
}
