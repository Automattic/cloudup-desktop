const mockConfig = { ENV: 'production', AUTO_UPDATE_ENABLED: true };
jest.mock('../shared/config', () => mockConfig);

jest.mock('electron-updater', () => ({
	autoUpdater: {
		logger: undefined,
		autoDownload: false,
		autoInstallOnAppQuit: false,
		checkForUpdates: jest.fn().mockResolvedValue(undefined),
		on: jest.fn(),
	},
}));

import { autoUpdater } from 'electron-updater';
import log from 'electron-log';
import { initAutoUpdater, stopAutoUpdater } from './updater';

describe('initAutoUpdater', () => {
	beforeEach(() => {
		jest.useFakeTimers();
		(autoUpdater.checkForUpdates as jest.Mock).mockClear();
		mockConfig.ENV = 'production';
		mockConfig.AUTO_UPDATE_ENABLED = true;
	});

	afterEach(() => {
		stopAutoUpdater();
		jest.useRealTimers();
		mockConfig.ENV = 'production';
		mockConfig.AUTO_UPDATE_ENABLED = true;
	});

	it('checks for updates when enabled in production', () => {
		initAutoUpdater();

		expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
		expect(jest.getTimerCount()).toBe(1);
	});

	it('does nothing when auto-updates are not enabled', () => {
		mockConfig.AUTO_UPDATE_ENABLED = false;

		initAutoUpdater();

		expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
		expect(jest.getTimerCount()).toBe(0);
		expect(log.info).toHaveBeenCalledWith('Auto-updater disabled: no distribution channel configured');
	});

	it('does nothing outside production even when enabled', () => {
		mockConfig.ENV = 'staging';

		initAutoUpdater();

		expect(log.info).toHaveBeenCalledWith('Auto-updater disabled in non-production environment');
		expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
		expect(jest.getTimerCount()).toBe(0);
	});
});

describe('stopAutoUpdater', () => {
	let clearIntervalSpy: jest.SpyInstance;

	beforeEach(() => {
		jest.useFakeTimers();
		clearIntervalSpy = jest.spyOn(global, 'clearInterval');
	});

	afterEach(() => {
		// Leave interval state clean for the next test regardless of outcome.
		stopAutoUpdater();
		jest.useRealTimers();
		clearIntervalSpy.mockRestore();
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
