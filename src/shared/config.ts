export interface EnvironmentConfig {
  webAppUrl: string;
  apiUrl: string;
  /** auth.* origin; the web app links there in-window (payments, close account). */
  authUrl: string;
  allowInsecure: boolean;
  trustedDomains: string[];
  /**
   * Storage hosts the main process uploads files to (the s3_url in each upload
   * plan item): S3 in the bucket region, or Minio in development. Same matching
   * rules as trustedDomains.
   */
  uploadHosts: string[];
  /** Default upload limit in bytes when webview bridge is unavailable (matches backend free-user limit). */
  fallbackUploadLimit: number;
}

export const ENVIRONMENTS: Readonly<Record<string, EnvironmentConfig>> = {
	development: {
		webAppUrl: 'https://cloudup.test',
		apiUrl: 'https://api.cloudup.test',
		authUrl: 'https://auth.cloudup.test',
		allowInsecure: true,
		trustedDomains: [
			'.cloudup.test',
			'.cldup.test',
			'.minio.test',
		],
		uploadHosts: ['.minio.test'],
		fallbackUploadLimit: 200 * 1000 * 1000, // 200MB (decimal, matches backend)
	},
	staging: {
		webAppUrl: 'https://stage-cloudup.com',
		apiUrl: 'https://api.stage-cloudup.com',
		authUrl: 'https://auth.stage-cloudup.com',
		allowInsecure: false,
		trustedDomains: [],
		uploadHosts: ['.s3.us-west-1.amazonaws.com'],
		fallbackUploadLimit: 200 * 1000 * 1000, // 200MB
	},
	production: {
		webAppUrl: 'https://cloudup.com',
		apiUrl: 'https://api.cloudup.com',
		authUrl: 'https://auth.cloudup.com',
		allowInsecure: false,
		trustedDomains: [],
		uploadHosts: ['.s3.us-west-1.amazonaws.com'],
		fallbackUploadLimit: 200 * 1000 * 1000, // 200MB
	},
};

export type Environment = 'development' | 'staging' | 'production';

function isEnvironment(value: unknown): value is Environment {
	return Object.prototype.hasOwnProperty.call(ENVIRONMENTS, value as string);
}

function readBakedEnv(): string | undefined {
	try {
		const path = require('path');
		const fs = require('fs');
		const buildEnvPath = path.join(__dirname, 'build-env.json');
		if (fs.existsSync(buildEnvPath)) {
			return JSON.parse(fs.readFileSync(buildEnvPath, 'utf8')).env;
		}
	} catch {
		// ignore
	}
	return undefined;
}

/**
 * Picks the backend environment. A valid CLOUDUP_ENV at runtime wins, so any
 * build (including a packaged production one) can be pointed at staging or
 * cloudup.test without a UI; otherwise the value baked into build-env.json at
 * build time is used; otherwise production.
 */
export function resolveEnv(runtimeEnv: string | undefined, bakedEnv: string | undefined): Environment {
	if (isEnvironment(runtimeEnv)) return runtimeEnv;
	if (isEnvironment(bakedEnv)) return bakedEnv;
	return 'production';
}

/**
 * Auto-updates are off until a distribution channel is decided (see AGENTS.md).
 * Enabling this also needs a deliberate `publish` target in electron-builder.yml:
 * with `publish: null` the app has no update feed. Without one, electron-builder
 * infers GitHub Releases on this (public) repo, so any release there would be
 * auto-installed by every copy of the app.
 */
export const AUTO_UPDATE_ENABLED = false;

export const ENV: Environment = resolveEnv(process.env.CLOUDUP_ENV, readBakedEnv());
export const CONFIG: EnvironmentConfig = ENVIRONMENTS[ENV];

/**
 * Returns true if hostname matches any entry in domains. An entry with a
 * leading dot matches that domain and any subdomain; otherwise it matches the
 * domain exactly or any subdomain of it.
 */
function matchesDomainList(hostname: string, domains: string[]): boolean {
	return domains.some((domain) => {
		// Stryker disable next-line ConditionalExpression,StringLiteral: all current entries are dot-prefixed so condition is always true
		if (domain.startsWith('.')) {
			return hostname.endsWith(domain) || hostname === domain.slice(1);
		}
		return hostname === domain || hostname.endsWith(`.${domain}`);
	});
}

/**
 * Returns true if hostname matches any entry in CONFIG.trustedDomains.
 * Used for certificate verification and S3 requests in development.
 */
export function isTrustedDomain(hostname: string): boolean {
	return matchesDomainList(hostname, CONFIG.trustedDomains);
}

function parseHttpsUrl(url: string): URL | null {
	if (!URL.canParse(url)) return null;
	const parsed = new URL(url);
	return parsed.protocol === 'https:' ? parsed : null;
}

/**
 * Returns true if the main window may navigate to url: the web app or auth
 * origin over HTTPS. Anything else is opened in the system browser instead.
 */
export function isAllowedNavigationUrl(url: string): boolean {
	const target = parseHttpsUrl(url);
	if (!target) return false;
	return [CONFIG.webAppUrl, CONFIG.authUrl].some((allowed) => new URL(allowed).origin === target.origin);
}

/** Returns true if url is an HTTPS URL on one of the configured upload hosts. */
export function isAllowedUploadUrl(url: string): boolean {
	const target = parseHttpsUrl(url);
	if (!target) return false;
	return matchesDomainList(target.hostname, CONFIG.uploadHosts);
}

/** Returns true if url is safe to hand to the system browser (http or https only). */
export function isExternalBrowserUrl(url: string): boolean {
	try {
		const { protocol } = new URL(url);
		return protocol === 'https:' || protocol === 'http:';
	} catch {
		return false;
	}
}

/**
 * Returns true if the URL is the app origin (e.g. https://cloudup.test).
 * For "should we run auth logic?" use isAppReadyForAuth from main/offline-state
 * so the offline fallback page is excluded via explicit state.
 */
export function isAppUrl(url: string): boolean {
	try {
		const targetUrl = new URL(url);
		// Stryker disable next-line ConditionalExpression,BlockStatement: origin check already rejects non-https
		if (targetUrl.protocol !== 'https:') {
			return false;
		}
		const appUrl = new URL(CONFIG.webAppUrl);
		return targetUrl.origin === appUrl.origin;
	} catch {
		return false;
	}
}
