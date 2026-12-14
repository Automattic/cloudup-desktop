import { BrowserWindow, session, shell, Tray, WebContents } from 'electron';
import * as path from 'path';
import log from 'electron-log';
import {
	CONFIG,
	ENV,
	isAllowedNavigationUrl,
	isExternalBrowserUrl,
	isTrustedDomain,
} from '../shared/config';
import { isAppReadyForAuth, setShowingOfflinePage } from './offline-state';

// Function to check if app is quitting (set from index.ts)
let isQuittingFn: () => boolean = () => false;

export function setIsQuittingCheck(fn: () => boolean): void {
	isQuittingFn = fn;
}

/**
 * Whether the window's close handler should veto the close and hide the
 * window instead (menu-bar app behavior), rather than letting it proceed.
 * Only a real app quit (isQuitting === true) should allow the close through.
 */
export function shouldHideInsteadOfClose(isQuitting: boolean): boolean {
	return !isQuitting;
}

function openInSystemBrowser(url: string): void {
	if (!isExternalBrowserUrl(url)) {
		// Stryker disable next-line StringLiteral,ObjectLiteral: log-only, no behavior to assert.
		log.warn('Refusing to open non-http(s) URL', { url });
		return;
	}
	shell.openExternal(url).catch((err: Error) => {
		// Stryker disable next-line StringLiteral,ObjectLiteral: log-only, no behavior to assert.
		log.warn('Failed to open URL in browser', { url, error: err.message });
	});
}

/**
 * Keep the main window on the web app. New windows (window.open, target=_blank)
 * never open in Electron: http(s) URLs go to the system browser and anything
 * else is dropped. Navigating the window itself is allowed only to the web app
 * and auth origins; other http(s) destinations open in the system browser.
 */
export function installNavigationGuards(contents: WebContents): void {
	contents.setWindowOpenHandler(({ url }) => {
		openInSystemBrowser(url);
		return { action: 'deny' };
	});

	contents.on('will-navigate', (event) => {
		if (isAllowedNavigationUrl(event.url)) return;
		event.preventDefault();
		// Stryker disable next-line StringLiteral,ObjectLiteral: log-only, no behavior to assert.
		log.info('Blocked navigation away from Cloudup', { url: event.url });
		openInSystemBrowser(event.url);
	});
}

export function createWindow(): BrowserWindow {
	// Get or create the session for this environment
	const ses = session.fromPartition(`persist:cloudup-${ENV}`);

	// In development, trust self-signed certificates for configured domains only
	// For external domains, use default certificate verification
	if (CONFIG.allowInsecure && CONFIG.trustedDomains.length > 0) {
		ses.setCertificateVerifyProc((request, callback) => {
			const hostname = request.hostname;
			const isTrusted = isTrustedDomain(hostname);

			if (isTrusted) {
				// Trust self-signed certificates for local development domains
				callback(0); // 0 = OK
			} else {
				// Use default certificate verification for external domains
				callback(-3); // -3 = Use Chromium's default verification
			}
		});
		log.info('Certificate verification configured for trusted domains', {
			domains: CONFIG.trustedDomains,
		});
	}

	const win = new BrowserWindow({
		width: 420,
		height: 650,
		show: false,
		frame: false,
		// Electron 36+ removed the implicit transparent background when vibrancy is set.
		transparent: true,
		skipTaskbar: true,
		alwaysOnTop: true,
		resizable: false,
		vibrancy: process.platform === 'darwin' ? 'under-window' : undefined,
		backgroundColor: '#00000000',
		webPreferences: {
			preload: path.join(__dirname, '..', 'preload', 'preload.js'),
			session: ses,
			// Security: explicit is better
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			// webSecurity is enabled by default - certificate verification above handles self-signed certs
			webSecurity: true,
		},
	});

	// Make window visible on all macOS spaces to prevent space switching when clicking tray
	if (process.platform === 'darwin') {
		win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}

	installNavigationGuards(win.webContents);

	// Load the web app
	win.loadURL(CONFIG.webAppUrl);

	// Hide window when it loses focus (click outside), but delay so that
	// opening a dialog (e.g. file picker) doesn't hide immediately; if focus
	// returns within the delay, we cancel the hide.
	const BLUR_HIDE_DELAY_MS = 250;
	let blurHideTimeout: ReturnType<typeof setTimeout> | null = null;

	win.on('blur', () => {
		if (blurHideTimeout) clearTimeout(blurHideTimeout);
		blurHideTimeout = setTimeout(() => {
			blurHideTimeout = null;
			win.hide();
		}, BLUR_HIDE_DELAY_MS);
	});

	win.on('focus', () => {
		if (blurHideTimeout) {
			clearTimeout(blurHideTimeout);
			blurHideTimeout = null;
		}
	});

	// Keyboard shortcuts for frameless window
	win.webContents.on('before-input-event', (_event, input) => {
		// Escape to hide
		if (input.key === 'Escape') {
			win.hide();
		}
		// Cmd/Ctrl+R to refresh
		if (input.key === 'r' && (input.meta || input.control)) {
			win.webContents.reload();
		}
	});

	// Prevent window from being destroyed, just hide it
	win.on('close', (event) => {
		if (shouldHideInsteadOfClose(isQuittingFn())) {
			event.preventDefault();
			win.hide();
		}
	});

	log.info('Main window created', { env: ENV, url: CONFIG.webAppUrl });

	if (ENV === 'development') {
		win.webContents.on('did-navigate', (_event, url) => {
			log.debug('Window navigated', { url });
		});
		win.webContents.on('did-navigate-in-page', (_event, url) => {
			log.debug('Window in-page nav', { url });
		});
		win.webContents.on('did-finish-load', () => {
			log.debug('Page loaded', { url: win.webContents.getURL() });
		});
		win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
			log.warn('Page load failed', { errorCode, errorDescription, url: validatedURL });
		});
		win.webContents.on('console-message', (event) => {
			if (event.level === 'warning' || event.level === 'error') {
				log.debug('Webview console', { level: event.level, message: event.message.substring(0, 300) });
			}
		});
	}

	return win;
}

/**
 * Position window directly below tray icon (macOS style)
 */
export function positionWindowBelowTray(win: BrowserWindow, tray: Tray): void {
	const trayBounds = tray.getBounds();
	const winBounds = win.getBounds();

	// Center horizontally below tray icon
	const x = Math.round(trayBounds.x + trayBounds.width / 2 - winBounds.width / 2);
	// Position below tray with small gap
	const y = Math.round(trayBounds.y + trayBounds.height + 4);

	win.setPosition(x, y, false);
}

/**
 * Toggle window visibility
 */
export function toggleWindow(win: BrowserWindow, tray: Tray): void {
	if (win.isVisible()) {
		win.hide();
	} else {
		// Stryker disable next-line StringLiteral,ObjectLiteral
		log.debug('Showing window', { url: win.webContents.getURL() });
		positionWindowBelowTray(win, tray);
		win.show();
		win.focus();
	}
}

// Initial-auth-check polling: getToken() can transiently return null right after
// did-finish-load while the web app JS initializes and session cookies propagate.
// Poll a few times before concluding the user is logged out, so a slow startup
// doesn't bounce a logged-in user to the login page. ~3s total, comfortably past
// TokenExtractor's 1000ms cache warm-up, and returns as soon as a token appears.
const AUTH_CHECK_ATTEMPTS = 6;
const AUTH_CHECK_INTERVAL_MS = 500;

/**
 * Check authentication on initial load and show the login page if not logged in.
 *
 * Rather than wait a single fixed delay (which races on slow startup and can bounce
 * a logged-in user to /login in Electron 42+), poll {@link getToken} up to
 * {@link AUTH_CHECK_ATTEMPTS} times at {@link AUTH_CHECK_INTERVAL_MS} intervals and
 * only fall back to the login page once every attempt has returned null.
 */
export function setupInitialAuthCheck(
	win: BrowserWindow,
	tray: Tray,
	getToken: () => Promise<string | null>
): void {
	let hasCheckedAuth = false;

	win.webContents.on('did-finish-load', async () => {
		if (hasCheckedAuth) return; // Only check once on initial load
		if (!isAppReadyForAuth(win.webContents.getURL())) return;
		hasCheckedAuth = true;

		for (let attempt = 0; attempt < AUTH_CHECK_ATTEMPTS; attempt++) {
			await new Promise<void>((resolve) => setTimeout(resolve, AUTH_CHECK_INTERVAL_MS));
			if (win.isDestroyed()) return;

			try {
				if (await getToken()) {
					return; // Logged in; nothing to do.
				}
			} catch (err) {
				// Stryker disable next-line StringLiteral,ObjectLiteral: log-only, no behavior to assert.
				log.warn('Failed to check auth status on load', { error: (err as Error).message });
			}
		}

		// Every attempt came back empty — treat the user as logged out.
		// If the user has already opened the window (tray click during the poll),
		// they are looking at the logged-out landing page — don't yank it away
		// mid-read; its own "Log in" button covers them. Only the hidden window
		// gets navigated and shown. (#1737)
		if (win.isVisible()) {
			// Stryker disable next-line StringLiteral: log-only, no behavior to assert.
			log.info('User not logged in; window already open, leaving landing page in place');
			return;
		}

		// Stryker disable next-line StringLiteral: log-only, no behavior to assert.
		log.info('User not logged in, showing login page');
		setShowingOfflinePage(false);
		// Show the window only once the login page has rendered. Showing
		// immediately after loadURL starts would flash the previous page (the
		// stale logged-out shell on the dark vibrancy backdrop) before the login
		// page paints — the "two login screens" in #1737. If the load fails
		// instead, still show: the offline handling owns the window content then.
		const showForLogin = () => {
			positionWindowBelowTray(win, tray);
			win.show();
			win.focus();
			win.webContents.removeListener('did-finish-load', showForLogin);
			win.webContents.removeListener('did-fail-load', showForLogin);
		};
		win.webContents.once('did-finish-load', showForLogin);
		win.webContents.once('did-fail-load', showForLogin);
		win.loadURL(`${CONFIG.webAppUrl}/login`);
	});
}
