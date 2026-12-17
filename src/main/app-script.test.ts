import * as vm from 'vm';
import { BrowserWindow } from 'electron';
import { executeInApp, NOT_ON_APP_ORIGIN } from './app-script';

function makeWin(url: string) {
	return {
		webContents: {
			getURL: jest.fn(() => url),
			executeJavaScript: jest.fn((script: string) => Promise.resolve(script)),
		},
	};
}

/** Evaluate a wrapped script the way the page would, with the given origin. */
function runInPage(script: string, origin: string): unknown {
	return vm.runInNewContext(script, { location: { origin } });
}

describe('executeInApp', () => {
	it('refuses to run when the window is not on the web app origin', async () => {
		for (const url of ['https://example.com/', 'file:///offline.html', 'https://auth.cloudup.test/payments', '']) {
			const win = makeWin(url);
			await expect(executeInApp(win as unknown as BrowserWindow, '1')).rejects.toMatchObject({
				code: NOT_ON_APP_ORIGIN,
				message: 'Main window is not on the Cloudup web app',
			});
			expect(win.webContents.executeJavaScript).not.toHaveBeenCalled();
		}
	});

	it('runs the script when the window is on the web app origin', async () => {
		const win = makeWin('https://cloudup.test/dashboard');
		const wrapped = (await executeInApp(win as unknown as BrowserWindow, '40 + 2')) as unknown as string;

		expect(win.webContents.executeJavaScript).toHaveBeenCalledTimes(1);
		expect(runInPage(wrapped, 'https://cloudup.test')).toBe(42);
	});

	it('re-checks the origin in the page, in case the window navigated meanwhile', async () => {
		const win = makeWin('https://cloudup.test/');
		const wrapped = (await executeInApp(win as unknown as BrowserWindow, '40 + 2')) as unknown as string;

		expect(() => runInPage(wrapped, 'https://example.com')).toThrow('Not on the Cloudup web app');
	});

	it('keeps multi-line expressions ending in a line comment intact', async () => {
		const win = makeWin('https://cloudup.test/');
		const wrapped = (await executeInApp(
			win as unknown as BrowserWindow,
			`
			(function() {
				return 'ok';
			})() // trailing comment
		`
		)) as unknown as string;

		expect(runInPage(wrapped, 'https://cloudup.test')).toBe('ok');
	});
});
