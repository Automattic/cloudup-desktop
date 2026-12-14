jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));

const { execFileSync } = require('node:child_process');
const afterSign = require('./after-sign').default;

const context = (platform) => ({
	electronPlatformName: platform,
	appOutDir: '/release/mac-arm64',
	packager: { appInfo: { productFilename: 'Cloudup' } },
});

describe('afterSign', () => {
	const originalNotarize = process.env.CLOUDUP_NOTARIZE;

	beforeEach(() => {
		jest.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(() => {
		if (originalNotarize === undefined) {
			delete process.env.CLOUDUP_NOTARIZE;
		} else {
			process.env.CLOUDUP_NOTARIZE = originalNotarize;
		}
		jest.restoreAllMocks();
	});

	it('notarizes the signed app through fastlane when CLOUDUP_NOTARIZE is 1', async () => {
		process.env.CLOUDUP_NOTARIZE = '1';

		await afterSign(context('darwin'));

		expect(execFileSync).toHaveBeenCalledWith(
			'bundle',
			['exec', 'fastlane', 'notarize_binary', 'app_path:/release/mac-arm64/Cloudup.app'],
			{ stdio: 'inherit' },
		);
	});

	it.each([undefined, '', '0', 'true'])('skips notarization when CLOUDUP_NOTARIZE is %p', async (value) => {
		if (value === undefined) {
			delete process.env.CLOUDUP_NOTARIZE;
		} else {
			process.env.CLOUDUP_NOTARIZE = value;
		}

		await afterSign(context('darwin'));

		expect(execFileSync).not.toHaveBeenCalled();
	});

	it.each(['win32', 'linux'])('skips notarization on %s', async (platform) => {
		process.env.CLOUDUP_NOTARIZE = '1';

		await afterSign(context(platform));

		expect(execFileSync).not.toHaveBeenCalled();
	});

	it('fails the build when notarization fails', async () => {
		process.env.CLOUDUP_NOTARIZE = '1';
		execFileSync.mockImplementationOnce(() => {
			throw new Error('fastlane exited with 1');
		});

		await expect(afterSign(context('darwin'))).rejects.toThrow('fastlane exited with 1');
	});
});
