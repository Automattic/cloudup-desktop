import { app, autoUpdater } from 'electron';
import log from 'electron-log';
import { AUTO_UPDATE_ENABLED, ENV, UPDATE_FEED_URL } from '../shared/config';
import { showNotification } from './notifications';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

// NSURLErrorDomain codes for a network that's down or flaky: timed out, host not
// found, can't connect, connection lost, offline. Matches WordPress Studio.
const MAC_NETWORK_ERROR_CODES = [-1001, -1003, -1004, -1005, -1009];

let nextCheck: ReturnType<typeof setTimeout> | undefined;
let listeners: Array<[string, (...args: never[]) => void]> = [];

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

	if (listeners.length > 0) {
		log.warn('Auto-updater already started');
		return;
	}

	listeners = [
		['checking-for-update', () => log.info('Checking for update...')],
		['update-available', () => log.info('Update available, downloading')],
		[
			'update-not-available',
			() => {
				log.info('No update available');
				queueUpdateCheck();
			},
		],
		// Squirrel.Mac installs a downloaded update when the app next quits. Polling
		// stops here: each further check would download the same update again.
		[
			'update-downloaded',
			(_event: unknown, _releaseNotes: string, releaseName: string) => {
				log.info('Update downloaded', { version: releaseName });
				showNotification({
					title: 'Cloudup Update Ready',
					body: releaseName
						? `Version ${releaseName} is ready. Restart to install.`
						: 'A new version is ready. Restart to install.',
				});
			},
		],
		[
			'error',
			(err: Error & { code?: unknown }) => {
				log.error('Auto-updater error', { error: err.message });
				// Retry after network failures; anything else (a bad feed, signature or
				// download) would likely fail the same way, so wait for the next launch.
				if (MAC_NETWORK_ERROR_CODES.includes(err.code as number)) {
					queueUpdateCheck();
				}
			},
		],
	];
	for (const [event, handler] of listeners) {
		autoUpdater.on(event as 'error', handler as () => void);
	}

	autoUpdater.setFeedURL({
		url: buildUpdateFeedUrl(UPDATE_FEED_URL, process.platform, process.arch, app.getVersion()),
	});

	// Check on startup. Each check that finds nothing, or fails on the network,
	// queues the next one; a single timer means checks never overlap.
	autoUpdater.checkForUpdates();
}

function queueUpdateCheck(): void {
	clearTimeout(nextCheck);
	nextCheck = setTimeout(() => autoUpdater.checkForUpdates(), CHECK_INTERVAL_MS);
}

/**
 * Stop the updater started by {@link initAutoUpdater}: cancel the next check and
 * remove its event handlers. Safe to call even if the updater was never started.
 */
export function stopAutoUpdater(): void {
	clearTimeout(nextCheck);
	nextCheck = undefined;
	for (const [event, handler] of listeners) {
		autoUpdater.off(event as 'error', handler as () => void);
	}
	listeners = [];
}
