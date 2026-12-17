import { BrowserWindow, WebContents } from 'electron';
import { CONFIG, isAppUrl } from '../shared/config';

export const NOT_ON_APP_ORIGIN = 'NOT_ON_APP_ORIGIN';

/**
 * Run script in the main window only if it is showing the web app origin.
 *
 * The origin is checked here against webContents.getURL() and again in the
 * page against location.origin, so the script also stops if the window has
 * navigated in between. script must be a single expression.
 */
export function executeInApp(
	win: BrowserWindow,
	script: string
): ReturnType<WebContents['executeJavaScript']> {
	const url = win.webContents.getURL();
	if (!isAppUrl(url)) {
		return Promise.reject(
			Object.assign(new Error('Main window is not on the Cloudup web app'), { code: NOT_ON_APP_ORIGIN })
		);
	}
	const origin = JSON.stringify(new URL(CONFIG.webAppUrl).origin);
	return win.webContents.executeJavaScript(
		`(function() {
			if (location.origin !== ${origin}) throw new Error('Not on the Cloudup web app');
			return (${script}
			);
		})()`
	);
}
