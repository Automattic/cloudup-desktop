const mockConfig: { ENV: string; AUTO_UPDATE_ENABLED: boolean; UPDATE_FEED_URL: string | null } = {
	ENV: 'production',
	AUTO_UPDATE_ENABLED: true,
	UPDATE_FEED_URL: 'https://updates.example.com/cloudup/updates',
};
jest.mock('../shared/config', () => mockConfig);
jest.mock('./notifications', () => ({ showNotification: jest.fn() }));

import { app, autoUpdater } from 'electron';
import log from 'electron-log';
import { showNotification } from './notifications';
import { buildUpdateFeedUrl, initAutoUpdater, stopAutoUpdater } from './updater';

const mockApp = app as unknown as { isPackaged: boolean; getVersion: jest.Mock };
const realPlatform = process.platform;

function setPlatform(platform: string): void {
	Object.defineProperty(process, 'platform', { value: platform });
}

/** The handler initAutoUpdater registered for an autoUpdater event. */
function handlerFor(event: string): (...args: unknown[]) => void {
	const call = (autoUpdater.on as jest.Mock).mock.calls.find(([name]) => name === event);
	if (!call) throw new Error(`no handler registered for ${event}`);
	return call[1];
}

function resetEnvironment(): void {
	mockConfig.ENV = 'production';
	mockConfig.AUTO_UPDATE_ENABLED = true;
	mockConfig.UPDATE_FEED_URL = 'https://updates.example.com/cloudup/updates';
	mockApp.isPackaged = true;
	mockApp.getVersion.mockReturnValue('1.2.3');
	setPlatform('darwin');
}

describe('buildUpdateFeedUrl', () => {
	it('adds platform, arch and version to the endpoint', () => {
		expect(buildUpdateFeedUrl('https://example.com/updates', 'darwin', 'arm64', '1.2.3')).toBe(
			'https://example.com/updates?platform=darwin&arch=arm64&version=1.2.3',
		);
	});

	it('keeps query parameters already on the endpoint', () => {
		expect(buildUpdateFeedUrl('https://example.com/updates?channel=beta', 'darwin', 'x64', '2.0.0')).toBe(
			'https://example.com/updates?channel=beta&platform=darwin&arch=x64&version=2.0.0',
		);
	});
});

describe('initAutoUpdater', () => {
	beforeEach(() => {
		jest.useFakeTimers();
		resetEnvironment();
	});

	afterEach(() => {
		stopAutoUpdater();
		jest.useRealTimers();
		resetEnvironment();
		setPlatform(realPlatform);
	});

	it('points the updater at the feed for this build and checks on startup', () => {
		initAutoUpdater();

		expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({
			url: `https://updates.example.com/cloudup/updates?platform=darwin&arch=${process.arch}&version=1.2.3`,
		});
		expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
		expect(jest.getTimerCount()).toBe(1);
	});

	it('checks again every 4 hours', () => {
		initAutoUpdater();

		jest.advanceTimersByTime(4 * 60 * 60 * 1000 - 1);
		expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);

		jest.advanceTimersByTime(1);
		expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
	});

	it.each([
		['auto-updates are not enabled', () => (mockConfig.AUTO_UPDATE_ENABLED = false), 'Auto-updater disabled: no distribution channel configured'],
		['there is no feed URL', () => (mockConfig.UPDATE_FEED_URL = null), 'Auto-updater disabled: no distribution channel configured'],
		['outside production', () => (mockConfig.ENV = 'staging'), 'Auto-updater disabled in non-production environment'],
		['on Windows (NSIS builds)', () => setPlatform('win32'), 'Auto-updater disabled: only macOS builds are updated'],
		['when the app is not packaged', () => (mockApp.isPackaged = false), 'Auto-updater disabled: app is not packaged'],
	])('does nothing when %s', (_label, arrange, message) => {
		arrange();

		initAutoUpdater();

		expect(log.info).toHaveBeenCalledWith(message);
		expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
		expect(autoUpdater.on).not.toHaveBeenCalled();
		expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
		expect(jest.getTimerCount()).toBe(0);
	});

	it('registers its event handlers before the first check', () => {
		initAutoUpdater();

		const firstOn = (autoUpdater.on as jest.Mock).mock.invocationCallOrder[0];
		const firstCheck = (autoUpdater.checkForUpdates as jest.Mock).mock.invocationCallOrder[0];
		expect(firstOn).toBeLessThan(firstCheck);
	});

	it('logs progress events', () => {
		initAutoUpdater();

		handlerFor('checking-for-update')();
		handlerFor('update-available')();
		handlerFor('update-not-available')();

		expect(log.info).toHaveBeenCalledWith('Checking for update...');
		expect(log.info).toHaveBeenCalledWith('Update available, downloading');
		expect(log.info).toHaveBeenCalledWith('No update available');
	});

	it('notifies with the version when an update is downloaded', () => {
		initAutoUpdater();

		handlerFor('update-downloaded')({}, 'notes', '1.3.0');

		expect(log.info).toHaveBeenCalledWith('Update downloaded', { version: '1.3.0' });
		expect(showNotification).toHaveBeenCalledWith({
			title: 'Cloudup Update Ready',
			body: 'Version 1.3.0 is ready. Restart to install.',
		});
	});

	it('notifies without a version when the feed gives no release name', () => {
		initAutoUpdater();

		handlerFor('update-downloaded')({}, '', '');

		expect(showNotification).toHaveBeenCalledWith({
			title: 'Cloudup Update Ready',
			body: 'A new version is ready. Restart to install.',
		});
	});

	it('logs updater errors', () => {
		initAutoUpdater();

		handlerFor('error')(new Error('feed unreachable'));

		expect(log.error).toHaveBeenCalledWith('Auto-updater error', { error: 'feed unreachable' });
	});
});

describe('stopAutoUpdater', () => {
	let clearIntervalSpy: jest.SpyInstance;

	beforeEach(() => {
		jest.useFakeTimers();
		resetEnvironment();
		clearIntervalSpy = jest.spyOn(global, 'clearInterval');
	});

	afterEach(() => {
		// Leave interval state clean for the next test regardless of outcome.
		stopAutoUpdater();
		jest.useRealTimers();
		clearIntervalSpy.mockRestore();
		setPlatform(realPlatform);
	});

	it('clears the periodic update-check interval started by initAutoUpdater', () => {
		initAutoUpdater();
		expect(jest.getTimerCount()).toBeGreaterThan(0);

		stopAutoUpdater();

		expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
		expect(jest.getTimerCount()).toBe(0);
	});

	it('does not call clearInterval when there is no active interval (never started)', () => {
		stopAutoUpdater();

		expect(clearIntervalSpy).not.toHaveBeenCalled();
	});

	it('is a no-op the second time it is called (already stopped)', () => {
		initAutoUpdater();
		stopAutoUpdater();
		clearIntervalSpy.mockClear();

		stopAutoUpdater();

		expect(clearIntervalSpy).not.toHaveBeenCalled();
	});
});
