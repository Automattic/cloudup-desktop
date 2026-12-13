import { app, autoUpdater } from 'electron';
import log from 'electron-log';
import { AUTO_UPDATE_ENABLED, ENV, UPDATE_FEED_URL } from '../shared/config';
import { showNotification } from './notifications';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

let updateCheckInterval: ReturnType<typeof setInterval> | null = null;

/**
 * The feed URL the updater polls: the configured endpoint plus the running
 * app's platform, arch and version, so the server can pick the right build.
 */
export function buildUpdateFeedUrl(base: string, platform: string, arch: string, version: string): string {
	const url = new URL(base);
	url.searchParams.set('platform', platform);
	url.searchParams.set('arch', arch);
	url.searchParams.set('version', version);
	return url.toString();
}

export function initAutoUpdater(): void {
	if (!AUTO_UPDATE_ENABLED || !UPDATE_FEED_URL) {
		log.info('Auto-updater disabled: no distribution channel configured');
		return;
	}
	if (ENV !== 'production') {
		log.info('Auto-updater disabled in non-production environment');
		return;
	}
	// Electron's built-in updater uses Squirrel.Mac on macOS; on Windows it only
	// updates Squirrel.Windows installs, and our Windows build is NSIS.
	if (process.platform !== 'darwin') {
		log.info('Auto-updater disabled: only macOS builds are updated');
		return;
	}
	// Squirrel.Mac needs a signed, packaged app.
	if (!app.isPackaged) {
		log.info('Auto-updater disabled: app is not packaged');
		return;
	}

	autoUpdater.on('checking-for-update', () => {
		log.info('Checking for update...');
	});

	autoUpdater.on('update-available', () => {
		log.info('Update available, downloading');
	});

	autoUpdater.on('update-not-available', () => {
		log.info('No update available');
	});

	// Squirrel.Mac installs a downloaded update when the app next quits.
	autoUpdater.on('update-downloaded', (_event, _releaseNotes, releaseName) => {
		log.info('Update downloaded', { version: releaseName });

		showNotification({
			title: 'Cloudup Update Ready',
			body: releaseName
				? `Version ${releaseName} is ready. Restart to install.`
				: 'A new version is ready. Restart to install.',
		});
	});

	autoUpdater.on('error', (err) => {
		log.error('Auto-updater error', { error: err.message });
	});

	autoUpdater.setFeedURL({
		url: buildUpdateFeedUrl(UPDATE_FEED_URL, process.platform, process.arch, app.getVersion()),
	});

	// Check for updates on startup, then every 4 hours. Failures arrive as 'error' events.
	autoUpdater.checkForUpdates();
	updateCheckInterval = setInterval(() => {
		autoUpdater.checkForUpdates();
	}, CHECK_INTERVAL_MS);
}

/**
 * Clear the periodic update-check interval started by {@link initAutoUpdater}.
 * Safe to call even if the updater was never started.
 */
export function stopAutoUpdater(): void {
	if (updateCheckInterval) {
		clearInterval(updateCheckInterval);
		updateCheckInterval = null;
	}
}
