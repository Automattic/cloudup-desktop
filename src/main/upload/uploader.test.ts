import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BrowserWindow, Notification, clipboard, shell } from 'electron';
import log from 'electron-log';
import { TokenExtractor } from '../auth/token-extractor';
import { TokenStore } from '../auth/token-store';
import { CONFIG } from '../../shared/config';
import {
	Uploader,
	buildStreamUrl,
	openStreamInBrowser,
	buildUploadSuccessBody,
	buildUploadMetadata,
	getMimeType,
	isNetworkUnreachableError,
	runWithConcurrency,
	formatFileSize,
} from './uploader';

describe('buildUploadMetadata', () => {
	it('marks the file as a screenshot when the detector flagged it', () => {
		// This flag is the entire trigger for private storage server-side; if it
		// stops being sent, screenshots silently go back to being public.
		expect(buildUploadMetadata('/tmp/Screen Shot.png', 1024, true)).toEqual({
			name: 'Screen Shot.png',
			size: 1024,
			type: 'image/png',
			screenshot: true,
		});
	});

	it('defaults to not-a-screenshot for ordinary uploads', () => {
		expect(buildUploadMetadata('/tmp/holiday.png', 2048)).toEqual({
			name: 'holiday.png',
			size: 2048,
			type: 'image/png',
			screenshot: false,
		});
	});
});

describe('getMimeType', () => {
	it('returns correct MIME for common image types', () => {
		expect(getMimeType('/photos/cat.png')).toBe('image/png');
		expect(getMimeType('/photos/cat.jpg')).toBe('image/jpeg');
		expect(getMimeType('/photos/cat.jpeg')).toBe('image/jpeg');
		expect(getMimeType('/photos/cat.gif')).toBe('image/gif');
		expect(getMimeType('/photos/cat.webp')).toBe('image/webp');
	});

	it('returns correct MIME for video types', () => {
		expect(getMimeType('clip.mp4')).toBe('video/mp4');
		expect(getMimeType('clip.mov')).toBe('video/quicktime');
		expect(getMimeType('clip.avi')).toBe('video/x-msvideo');
		expect(getMimeType('clip.mkv')).toBe('video/x-matroska');
		expect(getMimeType('clip.webm')).toBe('video/webm');
	});

	it('returns correct MIME for document types', () => {
		expect(getMimeType('doc.pdf')).toBe('application/pdf');
		expect(getMimeType('archive.zip')).toBe('application/zip');
	});

	it('is case-insensitive for extensions', () => {
		expect(getMimeType('photo.PNG')).toBe('image/png');
		expect(getMimeType('photo.JPG')).toBe('image/jpeg');
		expect(getMimeType('clip.MP4')).toBe('video/mp4');
	});

	it('falls back to application/octet-stream for unknown extensions', () => {
		expect(getMimeType('file.xyz')).toBe('application/octet-stream');
		expect(getMimeType('file.docx')).toBe('application/octet-stream');
	});

	it('falls back for files with no extension', () => {
		expect(getMimeType('README')).toBe('application/octet-stream');
	});
});

describe('formatFileSize', () => {
	it('formats bytes as MB for values under 1GB', () => {
		expect(formatFileSize(200_000_000)).toBe('200 MB');
		expect(formatFileSize(100_000_000)).toBe('100 MB');
	});

	it('formats bytes as GB for values 1GB and above', () => {
		expect(formatFileSize(4_900_000_000)).toBe('4.9 GB');
		expect(formatFileSize(5_000_000_000)).toBe('5.0 GB');
		expect(formatFileSize(1_000_000_000)).toBe('1.0 GB');
	});

	it('rolls over to GB when MB rounds to 1000', () => {
		expect(formatFileSize(999_999_999)).toBe('1.0 GB');
	});

	it('uses >= 1e9 so exactly 1 billion bytes is GB not MB', () => {
		expect(formatFileSize(1_000_000_000)).toBe('1.0 GB');
		expect(formatFileSize(1_000_000_000)).not.toBe('1000 MB');
	});

	it('just under 1e9 with 999 MB stays in MB', () => {
		expect(formatFileSize(999_000_000)).toBe('999 MB');
	});
});

describe('isNetworkUnreachableError', () => {
	function makeError(message: string, code?: string): Error {
		const err = new Error(message);
		if (code) (err as NodeJS.ErrnoException).code = code;
		return err;
	}

	it('detects ECONNREFUSED', () => {
		expect(isNetworkUnreachableError(makeError('connect failed', 'ECONNREFUSED'))).toBe(true);
	});

	it('detects ETIMEDOUT', () => {
		expect(isNetworkUnreachableError(makeError('timed out', 'ETIMEDOUT'))).toBe(true);
	});

	it('detects ENOTFOUND', () => {
		expect(isNetworkUnreachableError(makeError('dns lookup failed', 'ENOTFOUND'))).toBe(true);
	});

	it('detects ECONNRESET', () => {
		expect(isNetworkUnreachableError(makeError('connection reset', 'ECONNRESET'))).toBe(true);
	});

	it('detects "network" in message', () => {
		expect(isNetworkUnreachableError(makeError('Network error occurred'))).toBe(true);
	});

	it('detects "fetch failed" in message', () => {
		expect(isNetworkUnreachableError(makeError('fetch failed'))).toBe(true);
	});

	it('detects Chromium net:: errors in message', () => {
		expect(isNetworkUnreachableError(makeError('net::ERR_CONNECTION_REFUSED'))).toBe(true);
		expect(isNetworkUnreachableError(makeError('net::err_internet_disconnected'))).toBe(true);
	});

	it('returns false for non-network errors', () => {
		expect(isNetworkUnreachableError(makeError('File not found'))).toBe(false);
		expect(isNetworkUnreachableError(makeError('Permission denied', 'EACCES'))).toBe(false);
		expect(isNetworkUnreachableError(makeError('Upload failed: 413'))).toBe(false);
	});

	it('handles error with no message (optional message)', () => {
		const err = Object.assign(new Error(), { message: undefined });
		expect(isNetworkUnreachableError(err)).toBe(false);
	});
});

describe('runWithConcurrency', () => {
	it('processes all items', async () => {
		const results: number[] = [];
		await runWithConcurrency(3, [1, 2, 3, 4, 5], async (item) => {
			results.push(item);
		});
		expect(results.sort()).toEqual([1, 2, 3, 4, 5]);
	});

	it('limits concurrency', async () => {
		let active = 0;
		let maxActive = 0;

		await runWithConcurrency(2, [1, 2, 3, 4, 5], async () => {
			active++;
			maxActive = Math.max(maxActive, active);
			await new Promise((r) => setTimeout(r, 10));
			active--;
		});

		expect(maxActive).toBeLessThanOrEqual(2);
		expect(maxActive).toBe(2);
	});

	it('handles empty items', async () => {
		const results: number[] = [];
		await runWithConcurrency(3, [], async (item) => {
			results.push(item);
		});
		expect(results).toEqual([]);
	});

	it('passes correct index to task', async () => {
		const indices: number[] = [];
		await runWithConcurrency(2, ['a', 'b', 'c'], async (_item, index) => {
			indices.push(index);
		});
		expect(indices.sort()).toEqual([0, 1, 2]);
	});

	it('caps workers at item count when concurrency exceeds items', async () => {
		let active = 0;
		let maxActive = 0;

		await runWithConcurrency(10, [1, 2], async () => {
			active++;
			maxActive = Math.max(maxActive, active);
			await new Promise((r) => setTimeout(r, 10));
			active--;
		});

		expect(maxActive).toBe(2);
	});

	it('rejects when a task throws', async () => {
		await expect(
			runWithConcurrency(2, [1, 2, 3], async (item) => {
				if (item === 2) throw new Error('fail');
			})
		).rejects.toThrow('fail');
	});
});

describe('buildStreamUrl', () => {
	it('builds the public stream URL from the web app origin', () => {
		expect(buildStreamUrl('sAbC123')).toBe(`${CONFIG.webAppUrl}/sAbC123`);
	});
});

describe('buildUploadSuccessBody', () => {
	it('uses singular wording for one file', () => {
		expect(buildUploadSuccessBody(1)).toBe('Your file was uploaded to Cloudup. Click to open.');
	});

	it('includes the count for multiple files', () => {
		expect(buildUploadSuccessBody(3)).toBe('3 files were uploaded to Cloudup. Click to open.');
	});
});

describe('Uploader success flow', () => {
	let tmpDir: string;
	let filePath: string;
	let showWindow: jest.Mock;
	let loadURL: jest.Mock;
	let isDestroyed: jest.Mock;
	let notificationHandlers: Record<string, () => void>;
	let notificationShow: jest.Mock;
	let uploader: Uploader;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudup-uploader-test-'));
		filePath = path.join(tmpDir, 'Screenshot.png');
		fs.writeFileSync(filePath, 'png');

		notificationHandlers = {};
		notificationShow = jest.fn();
		(Notification as unknown as jest.Mock).mockImplementation(() => ({
			show: notificationShow,
			on: (event: string, handler: () => void) => {
				notificationHandlers[event] = handler;
			},
		}));

		jest.spyOn(TokenStore, 'load').mockReturnValue(null);
		jest
			.spyOn(Uploader.prototype as unknown as { doUploadMultiple: () => Promise<unknown> }, 'doUploadMultiple')
			.mockResolvedValue({ streamId: 'sAbC123', uploadedCount: 1 });

		showWindow = jest.fn();
		loadURL = jest.fn();
		isDestroyed = jest.fn(() => false);
		const win = { isDestroyed, loadURL } as unknown as BrowserWindow;
		const tokenExtractor = { getToken: jest.fn().mockResolvedValue('token') } as unknown as TokenExtractor;
		uploader = new Uploader(tokenExtractor, win, showWindow);
		(shell.openExternal as jest.Mock).mockReset();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it('copies the stream link to the clipboard and says so', async () => {
		await uploader.upload(filePath, true);

		expect(clipboard.writeText).toHaveBeenCalledWith(`${CONFIG.webAppUrl}/sAbC123`);
		expect(Notification).toHaveBeenCalledWith({
			title: 'Uploaded — link copied',
			body: 'Your file was uploaded to Cloudup. Click to open.',
		});
		expect(notificationShow).toHaveBeenCalled();
	});

	it('does not open the window for screenshot uploads', async () => {
		await uploader.upload(filePath, true);

		expect(showWindow).not.toHaveBeenCalled();
		expect(loadURL).not.toHaveBeenCalled();
	});

	it('still opens the window for non-screenshot uploads', async () => {
		await uploader.uploadMultiple([filePath]);

		expect(showWindow).toHaveBeenCalledTimes(1);
		expect(clipboard.writeText).toHaveBeenCalledWith(`${CONFIG.webAppUrl}/sAbC123`);
	});

	it('opens the stream in the browser when the notification is clicked', async () => {
		await uploader.upload(filePath, true);

		notificationHandlers.click();

		expect(shell.openExternal).toHaveBeenCalledWith(`${CONFIG.webAppUrl}/sAbC123`);
		expect(showWindow).not.toHaveBeenCalled();
		expect(loadURL).not.toHaveBeenCalled();
	});
});

describe('openStreamInBrowser', () => {
	beforeEach(() => {
		(shell.openExternal as jest.Mock).mockReset();
		(log.warn as jest.Mock).mockClear();
	});

	it('opens the URL with the default browser', async () => {
		(shell.openExternal as jest.Mock).mockResolvedValue(undefined);

		await openStreamInBrowser('https://cloudup.test/sAbC123');

		expect(shell.openExternal).toHaveBeenCalledWith('https://cloudup.test/sAbC123');
		expect(log.warn).not.toHaveBeenCalled();
	});

	it('logs instead of throwing when the browser cannot be opened', async () => {
		(shell.openExternal as jest.Mock).mockRejectedValue(new Error('no handler'));

		await expect(openStreamInBrowser('https://cloudup.test/sAbC123')).resolves.toBeUndefined();

		expect(log.warn).toHaveBeenCalledWith('Failed to open stream in browser', {
			url: 'https://cloudup.test/sAbC123',
			error: 'no handler',
		});
	});
});

describe('Uploader upload plan host check', () => {
	let tmpDir: string;
	let filePath: string;
	let executeJavaScript: jest.Mock;
	let streamFileToS3: jest.SpyInstance;
	let uploader: Uploader;

	function planWith(s3Url: string) {
		return {
			success: true,
			plan: {
				streamId: 'sAbC123',
				items: [{ index: 0, id: 'iXyZ', filename: 'a.png', size: 3, mime: 'image/png', s3_url: s3Url }],
			},
		};
	}

	function doUploadMultiple(paths: string[]): Promise<unknown> {
		return (uploader as unknown as { doUploadMultiple: (p: string[]) => Promise<unknown> }).doUploadMultiple(paths);
	}

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudup-uploader-test-'));
		filePath = path.join(tmpDir, 'a.png');
		fs.writeFileSync(filePath, 'png');

		executeJavaScript = jest.fn();
		const win = {
			isDestroyed: jest.fn(() => false),
			webContents: { getURL: jest.fn(() => 'https://cloudup.test/'), executeJavaScript },
		} as unknown as BrowserWindow;
		const tokenExtractor = { getToken: jest.fn().mockResolvedValue('token') } as unknown as TokenExtractor;
		uploader = new Uploader(tokenExtractor, win, jest.fn());
		streamFileToS3 = jest
			.spyOn(Uploader.prototype as unknown as { streamFileToS3: () => Promise<void> }, 'streamFileToS3')
			.mockResolvedValue(undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	function answerPageWith(planResult: unknown) {
		executeJavaScript.mockImplementation(async (script: string) => {
			if (script.includes('createUploadPlan')) return planResult;
			if (script.includes('getUploadLimit')) return 1_000_000;
			if (script.includes('getItemLimitInfo')) return null;
			if (script.includes('markItemComplete')) return { success: true };
			return true; // readiness poll, progress, refreshUser
		});
	}

	it('streams to an allowlisted upload host', async () => {
		const s3Url = 'https://cldup.minio.test:9000/a.png?X-Amz-Signature=abc';
		answerPageWith(planWith(s3Url));

		await expect(doUploadMultiple([filePath])).resolves.toEqual({ streamId: 'sAbC123', uploadedCount: 1 });
		expect(streamFileToS3).toHaveBeenCalledWith(filePath, s3Url, expect.any(Function));
	});

	it.each([
		['another host', 'https://other.example/a.png'],
		['a host that only starts like an upload host', 'https://cldup.minio.test.other.example/a.png'],
		['plain http', 'http://cldup.minio.test:9000/a.png'],
	])('rejects the whole plan and uploads nothing when s3_url is %s', async (_label, s3Url) => {
		answerPageWith(planWith(s3Url));

		await expect(doUploadMultiple([filePath])).rejects.toMatchObject({ code: 'UPLOAD_PLAN_INVALID' });
		expect(streamFileToS3).not.toHaveBeenCalled();
	});

	it('rejects a non-string s3_url', async () => {
		const result = planWith('');
		(result.plan.items[0] as { s3_url: unknown }).s3_url = { toString: () => 'https://cldup.minio.test/a' };
		answerPageWith(result);

		await expect(doUploadMultiple([filePath])).rejects.toMatchObject({ code: 'UPLOAD_PLAN_INVALID' });
		expect(streamFileToS3).not.toHaveBeenCalled();
	});

	it('does not ask the page for a plan when the window has left the web app', async () => {
		answerPageWith(planWith('https://cldup.minio.test:9000/a.png'));
		(uploader as unknown as { win: { webContents: { getURL: jest.Mock } } }).win.webContents.getURL.mockReturnValue(
			'https://example.com/'
		);

		jest.useFakeTimers();
		try {
			// The readiness poll keeps retrying for 10s before giving up.
			const result = expect(doUploadMultiple([filePath])).rejects.toMatchObject({ code: 'WEBVIEW_NOT_READY' });
			await jest.advanceTimersByTimeAsync(11_000);
			await result;
		} finally {
			jest.useRealTimers();
		}
		expect(executeJavaScript).not.toHaveBeenCalled();
		expect(streamFileToS3).not.toHaveBeenCalled();
	});
});
