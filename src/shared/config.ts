export interface EnvironmentConfig {
  webAppUrl: string;
  apiUrl: string;
  allowInsecure: boolean;
  trustedDomains: string[];
  /** Default upload limit in bytes when webview bridge is unavailable (matches backend free-user limit). */
  fallbackUploadLimit: number;
}

const ENVIRONMENTS: Record<string, EnvironmentConfig> = {
	development: {
		webAppUrl: 'https://cloudup.test',
		apiUrl: 'https://api.cloudup.test',
		allowInsecure: true,
		trustedDomains: [
			'.cloudup.test',
			'.cldup.test',
			'.minio.test',
		],
		fallbackUploadLimit: 200 * 1000 * 1000, // 200MB (decimal, matches backend)
	},
	staging: {
		webAppUrl: 'https://stage-cloudup.com',
		apiUrl: 'https://api.stage-cloudup.com',
		allowInsecure: false,
		trustedDomains: [],
		fallbackUploadLimit: 200 * 1000 * 1000, // 200MB
	},
	production: {
		webAppUrl: 'https://cloudup.com',
		apiUrl: 'https://api.cloudup.com',
		allowInsecure: false,
		trustedDomains: [],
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
 * Update feed for Electron's built-in autoUpdater (Squirrel.Mac): GET with
 * platform, arch and version; it answers 200 {"url": "<zip>"} when there is a
 * newer build and 204 when the app is current. Builds are served from the Apps
 * CDN, following WordPress Studio (wpcom/v2/studio-app/updates). Cloudup's
 * endpoint doesn't exist yet (see AGENTS.md), so this stays null until it does.
 */
export const UPDATE_FEED_URL: string | null = null;

/**
 * Auto-updates stay off until UPDATE_FEED_URL points at a tested endpoint.
 */
export const AUTO_UPDATE_ENABLED = false;

export const ENV: Environment = resolveEnv(process.env.CLOUDUP_ENV, readBakedEnv());
export const CONFIG: EnvironmentConfig = ENVIRONMENTS[ENV];

/**
 * Returns true if hostname matches any entry in CONFIG.trustedDomains.
 * Used for certificate verification and S3 requests in development.
 */
export function isTrustedDomain(hostname: string): boolean {
	return CONFIG.trustedDomains.some((domain) => {
		// Stryker disable next-line ConditionalExpression,StringLiteral: all current entries are dot-prefixed so condition is always true
		if (domain.startsWith('.')) {
			return hostname.endsWith(domain) || hostname === domain.slice(1);
		}
		return hostname === domain || hostname.endsWith(`.${domain}`);
	});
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
