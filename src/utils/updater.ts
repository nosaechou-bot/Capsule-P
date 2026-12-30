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
  sha256: string | null;
}

export function normalizeSha256(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^sha256:/i, "").trim();
  if (!/^[0-9a-f]{64}$/i.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

export function parseSemver(
  raw: string,
): { major: number; minor: number; patch: number; pre: string } | null {
  const trimmed = raw.trim().replace(/^v/i, "");
  const [core, ...preParts] = trimmed.split("-");
  const parts = core.split(".");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2] ?? 0,
    pre: preParts.join("-"),
  };
}

/**
 * Returns >0 if `a > b`, <0 if `a < b`, 0 if equal or unparseable.
 * Respects SemVer prerelease precedence (`1.0.1` > `1.0.1-rc.1`).
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

interface GitHubAssetLike {
  name?: unknown;
  browser_download_url?: unknown;
  digest?: unknown;
}

interface GitHubReleaseLike {
  tag_name?: unknown;
  html_url?: unknown;
  body?: unknown;
  assets?: unknown;
}

/**
 * Extracts a SHA-256 hex digest for `assetName` from GitHub Release asset `digest`
 * (natively provided by GitHub Releases API as `"sha256:<64-hex>"`) or release notes body.
 */
export function extractSha256FromRelease(
  assetName: string | null,
  assetDigest: unknown,
  releaseBody: unknown,
): string | null {
  const direct = normalizeSha256(assetDigest);
  if (direct) return direct;
  if (!assetName || typeof releaseBody !== "string") return null;

  const escaped = assetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Match either `<64-hex>  <assetName>` or `<assetName>: <64-hex>`
  const lineFirst = new RegExp(`\\b([0-9a-f]{64})\\s+\\*?${escaped}\\b`, "i").exec(
    releaseBody,
  );
  if (lineFirst?.[1]) return lineFirst[1].toLowerCase();

  const nameFirst = new RegExp(
    `${escaped}[^\\n]{0,40}\\b([0-9a-f]{64})\\b`,
    "i",
  ).exec(releaseBody);
  if (nameFirst?.[1]) return nameFirst[1].toLowerCase();

  return null;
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
      digest: a?.digest,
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

  const sha256 = extractSha256FromRelease(
    preferred?.name ?? null,
    preferred?.digest,
    rec.body,
  );

  return {
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    currentVersion: currentVersion.replace(/^v/i, ""),
    latestVersion,
    releaseUrl: htmlUrl,
    downloadUrl: preferred?.url ?? null,
    assetName: preferred?.name ?? null,
    sha256,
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
