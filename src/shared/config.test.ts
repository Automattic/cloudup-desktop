import {
	isTrustedDomain,
	isAppUrl,
	isAllowedNavigationUrl,
	isAllowedUploadUrl,
	isExternalBrowserUrl,
	resolveEnv,
	AUTO_UPDATE_ENABLED,
	CONFIG,
	ENV,
	ENVIRONMENTS,
} from './config';

describe('ENV and CONFIG', () => {
	it('resolves to development in test environment', () => {
		expect(ENV).toBe('development');
		expect(CONFIG.webAppUrl).toBe('https://cloudup.test');
		expect(CONFIG.apiUrl).toBe('https://api.cloudup.test');
	});

	it('has trusted domains in development', () => {
		expect(CONFIG.trustedDomains.length).toBeGreaterThan(0);
	});

	it('has fallback upload limit', () => {
		expect(CONFIG.fallbackUploadLimit).toBe(200_000_000);
	});
});

describe('AUTO_UPDATE_ENABLED', () => {
	it('is off until a distribution channel is decided', () => {
		expect(AUTO_UPDATE_ENABLED).toBe(false);
	});
});

describe('resolveEnv', () => {
	it('defaults to production when nothing is set', () => {
		expect(resolveEnv(undefined, undefined)).toBe('production');
	});

	it('uses the baked-in build env when no runtime override is set', () => {
		expect(resolveEnv(undefined, 'staging')).toBe('staging');
	});

	it('lets a runtime CLOUDUP_ENV override the baked-in build env', () => {
		expect(resolveEnv('staging', 'production')).toBe('staging');
		expect(resolveEnv('development', 'production')).toBe('development');
		expect(resolveEnv('production', 'staging')).toBe('production');
	});

	it('ignores invalid runtime values and falls back to the baked-in env', () => {
		expect(resolveEnv('stage', 'staging')).toBe('staging');
		expect(resolveEnv('', 'staging')).toBe('staging');
		expect(resolveEnv('toString', 'staging')).toBe('staging');
	});

	it('ignores an invalid baked-in env', () => {
		expect(resolveEnv(undefined, 'bogus')).toBe('production');
		expect(resolveEnv('staging', 'bogus')).toBe('staging');
	});
});

describe('isTrustedDomain', () => {
	it('matches exact domain', () => {
		expect(isTrustedDomain('cloudup.test')).toBe(true);
	});

	it('matches subdomain via wildcard entry', () => {
		expect(isTrustedDomain('api.cloudup.test')).toBe(true);
	});

	it('matches deeply nested subdomain', () => {
		expect(isTrustedDomain('x.api.cloudup.test')).toBe(true);
	});

	it('matches other trusted domains', () => {
		expect(isTrustedDomain('cldup.test')).toBe(true);
		expect(isTrustedDomain('minio.test')).toBe(true);
	});

	it('rejects untrusted domains', () => {
		expect(isTrustedDomain('example.com')).toBe(false);
		expect(isTrustedDomain('cloudup.com')).toBe(false);
		expect(isTrustedDomain('evil-cloudup.test')).toBe(false);
	});

	it('rejects empty string', () => {
		expect(isTrustedDomain('')).toBe(false);
	});

	it('rejects domain with trailing dot (not in list)', () => {
		expect(isTrustedDomain('cloudup.test.')).toBe(false);
	});
});

describe('isAppUrl', () => {
	it('matches the web app origin', () => {
		expect(isAppUrl('https://cloudup.test')).toBe(true);
	});

	it('matches web app with path', () => {
		expect(isAppUrl('https://cloudup.test/login')).toBe(true);
		expect(isAppUrl('https://cloudup.test/streams/abc')).toBe(true);
	});

	it('rejects different subdomain', () => {
		expect(isAppUrl('https://api.cloudup.test')).toBe(false);
	});

	it('rejects different protocol', () => {
		expect(isAppUrl('http://cloudup.test')).toBe(false);
	});

	it('rejects non-http protocols', () => {
		expect(isAppUrl('file:///offline.html')).toBe(false);
		expect(isAppUrl('ftp://cloudup.test')).toBe(false);
	});

	it('returns false for invalid URLs', () => {
		expect(isAppUrl('not-a-url')).toBe(false);
		expect(isAppUrl('')).toBe(false);
	});
});

describe('isAllowedNavigationUrl', () => {
	it('allows the web app and auth origins', () => {
		expect(isAllowedNavigationUrl('https://cloudup.test/')).toBe(true);
		expect(isAllowedNavigationUrl('https://cloudup.test/login?next=%2F')).toBe(true);
		expect(isAllowedNavigationUrl(`${CONFIG.authUrl}/payments`)).toBe(true);
	});

	it('rejects other origins, including similar names and other subdomains', () => {
		expect(isAllowedNavigationUrl('https://example.com/')).toBe(false);
		expect(isAllowedNavigationUrl('https://cloudup.test.example.com/')).toBe(false);
		expect(isAllowedNavigationUrl('https://notcloudup.test/')).toBe(false);
		expect(isAllowedNavigationUrl('https://api.cloudup.test/')).toBe(false);
		expect(isAllowedNavigationUrl('https://cloudup.test:8443/')).toBe(false);
	});

	it('rejects non-https schemes on the app host', () => {
		expect(isAllowedNavigationUrl('http://cloudup.test/')).toBe(false);
		expect(isAllowedNavigationUrl('file:///tmp/page.html')).toBe(false);
		expect(isAllowedNavigationUrl('javascript:alert(1)')).toBe(false);
	});

	it('rejects unparseable URLs', () => {
		expect(isAllowedNavigationUrl('')).toBe(false);
		expect(isAllowedNavigationUrl('not a url')).toBe(false);
	});
});

describe('isAllowedUploadUrl', () => {
	it('allows https URLs on the configured upload hosts', () => {
		expect(isAllowedUploadUrl('https://cldup.minio.test:9000/key?X-Amz-Signature=abc')).toBe(true);
		expect(isAllowedUploadUrl('https://minio.test:9000/cldup/key')).toBe(true);
	});

	it('rejects hosts outside the allowlist', () => {
		expect(isAllowedUploadUrl('https://other.example/key')).toBe(false);
		expect(isAllowedUploadUrl('https://minio.test.other.example/key')).toBe(false);
		expect(isAllowedUploadUrl('https://notminio.test/key')).toBe(false);
		expect(isAllowedUploadUrl('https://cloudup.test/key')).toBe(false);
	});

	it('rejects non-https upload URLs even on an allowed host', () => {
		expect(isAllowedUploadUrl('http://cldup.minio.test:9000/key')).toBe(false);
	});

	it('rejects unparseable URLs', () => {
		expect(isAllowedUploadUrl('')).toBe(false);
		expect(isAllowedUploadUrl('cldup.minio.test/key')).toBe(false);
	});

	it('limits staging and production to S3 in the bucket region, auth to auth.*', () => {
		for (const env of ['staging', 'production'] as const) {
			expect(ENVIRONMENTS[env].uploadHosts).toEqual(['.s3.us-west-1.amazonaws.com']);
			expect(new URL(ENVIRONMENTS[env].authUrl).host).toBe(`auth.${new URL(ENVIRONMENTS[env].webAppUrl).host}`);
		}
	});
});

describe('isExternalBrowserUrl', () => {
	it('allows http and https', () => {
		expect(isExternalBrowserUrl('https://example.com/')).toBe(true);
		expect(isExternalBrowserUrl('http://example.com/')).toBe(true);
	});

	it('rejects other schemes and invalid URLs', () => {
		expect(isExternalBrowserUrl('file:///tmp/file.txt')).toBe(false);
		expect(isExternalBrowserUrl('smb://host/share')).toBe(false);
		expect(isExternalBrowserUrl('javascript:alert(1)')).toBe(false);
		expect(isExternalBrowserUrl('not a url')).toBe(false);
	});
});
