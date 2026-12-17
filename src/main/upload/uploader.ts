import { BrowserWindow, clipboard, net, shell } from 'electron';
import * as fs from 'fs';
import { showNotification } from '../notifications';
import * as path from 'path';
import * as https from 'https';
import * as http from 'http';
import { URL } from 'url';
import log from 'electron-log';
import { TokenExtractor } from '../auth/token-extractor';
import { TokenStore } from '../auth/token-store';
import { CONFIG, isAllowedUploadUrl, isTrustedDomain } from '../../shared/config';
import { setShowingOfflinePage } from '../offline-state';
import { executeInApp } from '../app-script';

export function isNetworkUnreachableError(err: Error): boolean {
	// Stryker disable StringLiteral (fallback '' is equivalent to mutant for all inputs)
	const msg = err.message?.toLowerCase() ?? '';
	const code = (err as NodeJS.ErrnoException).code?.toLowerCase() ?? '';
	// Stryker restore
	return (
		code === 'econnrefused' ||
    code === 'etimedout' ||
    code === 'enotfound' ||
    code === 'econnreset' ||
    msg.includes('network') ||
    msg.includes('fetch failed') ||
    msg.includes('net::err_')
	);
}

export function getMimeType(filePath: string): string {
	const ext = path.extname(filePath).toLowerCase();
	const mimeTypes: Record<string, string> = {
		'.png': 'image/png',
		'.jpg': 'image/jpeg',
		'.jpeg': 'image/jpeg',
		'.gif': 'image/gif',
		'.webp': 'image/webp',
		'.mp4': 'video/mp4',
		'.mov': 'video/quicktime',
		'.avi': 'video/x-msvideo',
		'.mkv': 'video/x-matroska',
		'.webm': 'video/webm',
		'.pdf': 'application/pdf',
		'.zip': 'application/zip',
	};
	return mimeTypes[ext] || 'application/octet-stream';
}

/**
 * Format a byte count for display (decimal MB/GB). Uses a 1000 MB → GB rollover so
 * edge cases like 999_999_999 bytes show as "1.0 GB"; PHP's get_user_friendly_limit_for_user()
 * would show "1000 MB" for that value — both match for our real limits (200M, 4.9G, 5G).
 */
export function formatFileSize(bytes: number): string {
	const mb = Math.round(bytes / 1_000_000);
	// Stryker disable next-line EqualityOperator,ConditionalExpression: bytes>=1e9 implies mb>=1000; both conditions agree for all inputs
	if (bytes >= 1_000_000_000 || mb >= 1000) {
		return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
	}
	return `${mb} MB`;
}

/**
 * Run a task for each item with at most `concurrency` tasks in flight.
 * When one finishes, the next starts.
 * If any task throws, the returned promise rejects and remaining tasks are not awaited.
 */
export async function runWithConcurrency<T>(
	concurrency: number,
	items: T[],
	task: (item: T, index: number) => Promise<void>
): Promise<void> {
	const workerCount = Math.min(concurrency, items.length);
	let nextIndex = 0;
	async function worker(): Promise<void> {
		while (nextIndex < items.length) {
			const index = nextIndex++;
			await task(items[index], index);
		}
	}
	const workers = Array.from({ length: workerCount }, () => worker());
	await Promise.all(workers);
}

/** S3 single-part upload ceiling — no user can exceed this. */
const S3_MAX_BYTES = 5 * 1000 * 1000 * 1000; // 5 GB

export type FileUploadMetadata = {
  name: string;
  size: number;
  type: string;
  screenshot: boolean;
};

/**
 * Build the per-file metadata entry sent to the web app's createUploadPlan.
 *
 * `screenshot` is what the detector already knows at capture time; it rides
 * through to POST /items unchanged. The server alone decides what it means —
 * the client never sets visibility.
 */
export function buildUploadMetadata(
	filePath: string,
	size: number,
	isScreenshot = false
): FileUploadMetadata {
	return {
		name: path.basename(filePath),
		size,
		type: getMimeType(filePath),
		screenshot: isScreenshot,
	};
}

/** Public URL of a stream, i.e. the link a user would paste to share an upload. */
export function buildStreamUrl(streamId: string): string {
	return `${CONFIG.webAppUrl}/${streamId}`;
}

export function buildUploadSuccessBody(count: number): string {
	return count === 1
		? 'Your file was uploaded to Cloudup. Click to open.'
		: `${count} files were uploaded to Cloudup. Click to open.`;
}

/**
 * Opens a stream in the default browser. Clicking a notification doesn't
 * activate this menu-bar app, so showing the popup window from there makes it
 * lose focus and hide again at once; a full browser tab is also the natural
 * place to view what was just shared.
 */
export async function openStreamInBrowser(streamUrl: string): Promise<void> {
	try {
		await shell.openExternal(streamUrl);
	} catch (err) {
		log.warn('Failed to open stream in browser', { url: streamUrl, error: (err as Error).message });
	}
}

export class Uploader {
	private tokenExtractor: TokenExtractor;
	private win: BrowserWindow;
	private showWindow: () => void;
	private onUploadStarted?: () => void;
	private onUploadComplete?: () => void;
	private onUploadError?: () => void;
	/** Only one batch runs at a time (avoids 2× workers when drop fires twice). */
	private batchRunning = false;

	constructor(
		tokenExtractor: TokenExtractor,
		win: BrowserWindow,
		showWindow: () => void,
		callbacks?: {
      onUploadStarted?: () => void;
      onUploadComplete?: () => void;
      onUploadError?: () => void;
    }
	) {
		this.tokenExtractor = tokenExtractor;
		this.win = win;
		this.showWindow = showWindow;
		this.onUploadStarted = callbacks?.onUploadStarted;
		this.onUploadComplete = callbacks?.onUploadComplete;
		this.onUploadError = callbacks?.onUploadError;
	}

	private isWindowAlive(): boolean {
		return !this.win.isDestroyed();
	}

	async upload(filePath: string, isScreenshot = false): Promise<void> {
		return this.uploadMultiple([filePath], isScreenshot);
	}

	/**
   * Desktop upload path: only runs when user drops files on the tray icon or uses
   * "Upload File..." from the tray menu. Drops inside the webview use the web app's uploader.
   *
   * `isScreenshot` marks the batch as screenshots. The detector already knows
   * this at capture time; the flag rides through to POST /items, where the
   * server decides what it means (today: private storage while
   * private_screenshots_enabled is on). The client never decides visibility.
   */
	async uploadMultiple(filePaths: string[], isScreenshot = false): Promise<void> {
		log.info('Upload requested', { paths: filePaths, count: filePaths.length });

		// Check network connectivity
		if (!net.isOnline()) {
			log.warn('Upload aborted: offline');
			this.showOfflineNotification();
			return;
		}

		// Filter out files that are too large or are directories (not supported)
		const validFiles: string[] = [];
		const skippedFiles: string[] = [];
		const skippedFolders: string[] = [];

		for (const filePath of filePaths) {
			let stats: fs.Stats;
			try {
				stats = fs.statSync(filePath);
			} catch (err) {
				log.warn('File inaccessible, skipping', {
					path: filePath,
					error: (err as Error).message,
				});
				continue;
			}
			if (stats.isDirectory()) {
				// Reject here, before any server-side item is created — the web app has
				// no way to know this "file" is a folder, and streaming it later fails
				// with EISDIR, leaving a stuck item with no way to clean it up.
				skippedFolders.push(filePath);
				log.warn('Folder dropped, skipping (folders are not supported)', { path: filePath });
			} else if (stats.size > S3_MAX_BYTES) {
				skippedFiles.push(filePath);
				log.warn('File too large, skipping', {
					path: filePath,
					size: stats.size,
					maxSize: S3_MAX_BYTES,
				});
			} else {
				validFiles.push(filePath);
			}
		}

		if (skippedFolders.length > 0) {
			this.showFolderNotSupportedNotification(skippedFolders);
		}

		if (skippedFiles.length > 0) {
			this.showFileTooLargeNotification(skippedFiles, S3_MAX_BYTES);
		}

		if (validFiles.length === 0) {
			log.warn('No valid files to upload');
			return;
		}

		// Get token from webview or cached store
		const webviewToken = await this.tokenExtractor.getToken();
		const cachedToken = TokenStore.load();
		const token = webviewToken || cachedToken;

		if (!token) {
			log.warn('Upload aborted: not authenticated');
			this.showLoginRequired();
			return;
		}

		if (this.batchRunning) {
			log.info('Upload already in progress, ignoring duplicate drop', { count: filePaths.length });
			return;
		}

		if (!this.isWindowAlive()) {
			log.warn('Upload aborted: window closed');
			return;
		}

		this.batchRunning = true;
		try {
			this.onUploadStarted?.();
			// Screenshots are capture-then-paste: upload silently in the background
			// and copy the link, rather than pulling the window in front of whatever
			// the user is doing. Other uploads (tray drop, file dialog) are explicit
			// actions, so show the webview for progress.
			if (!isScreenshot) {
				this.showWindow();
			}

			const result = await this.doUploadMultiple(validFiles, isScreenshot);

			if (!this.isWindowAlive()) return;
			this.onUploadComplete?.();
			log.info('Upload queued', { count: filePaths.length });
			// The popup window is often hidden or on an unrelated page when a drop-upload
			// finishes, so the web app's own in-page progress UI isn't a reliable signal —
			// surface completion (and where it landed) via a native notification too.
			if (result) {
				this.showUploadSuccessNotification(result.uploadedCount, result.streamId);
			}
		} catch (err) {
			if (this.isWindowAlive()) this.onUploadError?.();
			const error = err as { status?: number; message?: string; code?: string };

			if (error && error.status === 401) {
				// Token expired or invalidated elsewhere
				TokenStore.clear();
				this.showLoginRequired();
				log.warn('Upload failed: unauthorized');
				return;
			}

			if (error.code === 'WINDOW_CLOSED') {
				return;
			}

			if (error.code === 'WEBVIEW_NOT_READY') {
				this.showWebviewNotReadyNotification();
				log.warn('Upload failed: webview not ready', {
					error: error.message,
					count: filePaths.length,
				});
				return;
			}

			if (error.code === 'SERVER_UNREACHABLE') {
				this.showServerUnreachableNotification();
				log.warn('Upload failed: server unreachable', {
					error: error.message,
					code: error.code,
					count: filePaths.length,
				});
				return;
			}

			if (error.code === 'UPLOAD_PLAN_INVALID') {
				this.showUploadPlanInvalidNotification();
				log.warn('Upload failed: invalid upload plan', {
					error: error.message,
					count: filePaths.length,
				});
				return;
			}

			log.error('Upload failed', { error: error.message, code: error.code, count: filePaths.length });
			if (this.isWindowAlive()) {
				this.showUploadErrorMultiple(filePaths, error.message || 'Unknown error');
			}
		} finally {
			this.batchRunning = false;
		}
	}

	/**
   * Stream a file from disk to S3 presigned URL with retry logic
   * @param filePath - Path to file on disk
   * @param s3Url - Presigned S3 PUT URL
   * @param onProgress - Optional progress callback (bytes uploaded, total bytes)
   * @param maxRetries - Maximum number of retry attempts (default: 1)
   * @returns Promise that resolves when upload completes
   */
	private async streamFileToS3(
		filePath: string,
		s3Url: string,
		onProgress?: (loaded: number, total: number) => void,
		maxRetries: number = 1
	): Promise<void> {
		const stats = fs.statSync(filePath);
		const totalBytes = stats.size;

		let lastError: Error | null = null;

		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			if (attempt > 0) {
				const delayMs = Math.min(1000 * Math.pow(2, attempt - 1), 10000); // Exponential backoff, max 10s
				log.debug('Retrying S3 upload', {
					filePath,
					attempt: attempt + 1,
					delayMs,
				});
				await new Promise((resolve) => setTimeout(resolve, delayMs));
			}

			try {
				await this.doStreamFileToS3(filePath, s3Url, totalBytes, onProgress);
				return; // Success
			} catch (err) {
				lastError = err as Error;
				const isRetryable =
          err instanceof Error &&
          (err.message.includes('ECONNRESET') ||
            err.message.includes('ETIMEDOUT') ||
            err.message.includes('ENOTFOUND') ||
            err.message.includes('timed out') ||
            err.message.includes('network') ||
            (err as any).code === 'ECONNRESET' ||
            (err as any).code === 'ETIMEDOUT');

				if (!isRetryable || attempt >= maxRetries) {
					throw err;
				}

				log.warn('S3 upload failed, will retry', {
					filePath,
					attempt: attempt + 1,
					error: lastError.message,
				});
			}
		}

		throw lastError || new Error('S3 upload failed after retries');
	}

	/**
   * Internal method to perform a single S3 upload attempt
   */
	private async doStreamFileToS3(
		filePath: string,
		s3Url: string,
		totalBytes: number,
		onProgress?: (loaded: number, total: number) => void
	): Promise<void> {
		let uploadedBytes = 0;

		return new Promise((resolve, reject) => {
			const url = new URL(s3Url);
			const isHttps = url.protocol === 'https:';
			const client = isHttps ? https : http;

			const fileStream = fs.createReadStream(filePath);

			// Check if hostname is in trusted domains for development
			const hostname = url.hostname;
			const acceptSelfSigned = CONFIG.allowInsecure && isTrustedDomain(hostname);

			const options: https.RequestOptions = {
				hostname: hostname,
				port: url.port || (isHttps ? 443 : 80),
				path: url.pathname + url.search,
				method: 'PUT',
				headers: {
					'Content-Length': totalBytes,
				},
				// In development, accept self-signed certificates for trusted domains
				// This is safe because we only do this for explicitly trusted domains in development mode
				rejectUnauthorized: !acceptSelfSigned,
			};

			if (acceptSelfSigned) {
				log.debug('Accepting self-signed certificate for S3 upload', {
					hostname,
					s3Url: s3Url.substring(0, 100) + '...', // Log partial URL for debugging
				});
			}

			const req = client.request(options, (res) => {
				// Cancel the idle timeout once we start receiving the response.
				req.setTimeout(0);

				let responseData = '';

				res.on('data', (chunk) => {
					responseData += chunk;
				});

				res.on('end', () => {
					if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
						fileStream.destroy();
						resolve();
					} else {
						req.destroy();
						fileStream.destroy();
						const bodySnippet =
              responseData.length > 0
              	? responseData.slice(0, 200).replace(/\s+/g, ' ').trim()
              	: '';
						const detail = bodySnippet ? ` — ${bodySnippet}` : '';
						if (res.statusCode === 403) {
							reject(
								new Error(
									`S3 presigned URL expired (403). Please try uploading again.${detail}`
								)
							);
						} else {
							reject(
								new Error(
									`S3 upload failed: ${res.statusCode} ${res.statusMessage || ''}${detail}`
								)
							);
						}
					}
				});
			});

			// Size-based timeout: min 60s + ~1s per MB, capped at 15 minutes.
			// Prevents hung TCP connections from permanently locking the uploader.
			const timeoutMs = Math.min(
				Math.max(60_000, Math.ceil(totalBytes / 1024)),
				15 * 60_000
			);
			req.setTimeout(timeoutMs, () => {
				fileStream.destroy();
				req.destroy(
					new Error(`S3 upload timed out after ${Math.round(timeoutMs / 1000)}s`)
				);
			});

			req.on('error', (err) => {
				fileStream.destroy();
				// Log certificate errors with hostname for debugging
				if (
					err instanceof Error &&
          (err.message.includes('certificate') ||
            err.message.includes('unable to verify'))
				) {
					log.error('S3 upload certificate error', {
						hostname,
						s3Url: s3Url.substring(0, 100) + '...',
						error: err.message,
						trustedDomains: CONFIG.trustedDomains,
						acceptSelfSigned,
					});
				}
				reject(err);
			});

			// Track upload progress
			fileStream.on('data', (chunk) => {
				// fs.createReadStream always emits Buffer objects for binary files
				const chunkSize = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk as string);
				uploadedBytes += chunkSize;
				if (onProgress) {
					onProgress(uploadedBytes, totalBytes);
				}
			});

			fileStream.on('error', (err) => {
				req.destroy();
				reject(err);
			});

			// Pipe file stream to request
			fileStream.pipe(req);
		});
	}

	/**
	 * Get the upload limit from the web app (user-specific). Falls back to
	 * CONFIG.fallbackUploadLimit if unavailable. Always capped at S3_MAX_BYTES.
	 */
	private async getUploadLimit(): Promise<number> {
		try {
			const limit = await executeInApp(this.win, `
				(function() {
					if (window.__cloudup_uploader__?.getUploadLimit) {
						return window.__cloudup_uploader__.getUploadLimit();
					}
					return null;
				})()
			`);
			if (typeof limit === 'number' && limit > 0) {
				return Math.min(limit, S3_MAX_BYTES);
			}
		} catch (err) {
			log.warn('Failed to get upload limit from web app', {
				error: (err as Error).message,
			});
		}
		return Math.min(CONFIG.fallbackUploadLimit, S3_MAX_BYTES);
	}

	/**
	 * Get item limit info from the web app. Returns null if bridge unavailable or user not loaded.
	 */
	private async getItemLimitInfo(): Promise<{ current: number; max: number } | null> {
		try {
			const info = await executeInApp(this.win, `
				(function() {
					if (window.__cloudup_uploader__?.getItemLimitInfo) {
						return window.__cloudup_uploader__.getItemLimitInfo();
					}
					return null;
				})()
			`);
			if (
				info &&
				typeof info.current === 'number' &&
				typeof info.max === 'number'
			) {
				return info;
			}
		} catch (err) {
			log.warn('Failed to get item limit info from web app', {
				error: (err as Error).message,
			});
		}
		return null;
	}

	/**
	 * Wait for the web app's uploader global to become available.
	 * On cold start or reload, the dashboard JS may still be loading.
	 */
	private async waitForWebviewUploader(
		pollIntervalMs = 500,
		timeoutMs = 10_000
	): Promise<void> {
		const start = Date.now();
		while (Date.now() - start < timeoutMs) {
			if (!this.isWindowAlive()) {
				throw {
					message: 'Window was closed.',
					code: 'WINDOW_CLOSED',
				};
			}
			try {
				const ready = await executeInApp(this.win,
					'!!window.__cloudup_uploader__'
				);
				if (ready) return;
			} catch {
				// Webview may not be ready to execute JS yet (e.g. still navigating)
			}
			await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
		}
		throw {
			message: 'Cloudup is still loading. Please try again in a moment.',
			code: 'WEBVIEW_NOT_READY',
		};
	}

	private async doUploadMultiple(
		filePaths: string[],
		isScreenshot = false
	): Promise<{ streamId: string; uploadedCount: number } | void> {
		// Step 1: Get upload plan from frontend (metadata only, no file data).
		// Skip files that are missing or inaccessible so we don't fail the whole batch.
		const pathsToUpload: string[] = [];
		const fileMetadata: FileUploadMetadata[] = [];
		for (const filePath of filePaths) {
			try {
				const stats = fs.statSync(filePath);
				pathsToUpload.push(filePath);
				fileMetadata.push(buildUploadMetadata(filePath, stats.size, isScreenshot));
			} catch (err) {
				log.warn('File inaccessible, skipping', {
					path: filePath,
					error: (err as Error).message,
				});
			}
		}
		if (pathsToUpload.length === 0) {
			log.warn('No accessible files to upload');
			return;
		}

		if (!this.isWindowAlive()) return;

		// Wait for the web app's uploader to be available (handles cold start race)
		await this.waitForWebviewUploader();
		if (!this.isWindowAlive()) return;

		// Pass 2: apply user-specific upload limit (free 200MB, staff 4.9GB)
		const uploadLimit = await this.getUploadLimit();
		const validPaths: string[] = [];
		const validMetadata: FileUploadMetadata[] = [];
		const pass2Skipped: string[] = [];
		for (let i = 0; i < pathsToUpload.length; i++) {
			if (fileMetadata[i].size > uploadLimit) {
				pass2Skipped.push(pathsToUpload[i]);
			} else {
				validPaths.push(pathsToUpload[i]);
				validMetadata.push(fileMetadata[i]);
			}
		}
		if (pass2Skipped.length > 0) {
			this.showFileTooLargeNotification(pass2Skipped, uploadLimit);
		}
		if (validPaths.length === 0) {
			log.warn('No files within user upload limit');
			return;
		}
		pathsToUpload.length = 0;
		pathsToUpload.push(...validPaths);
		fileMetadata.length = 0;
		fileMetadata.push(...validMetadata);

		// Pre-upload item limit check (advisory; server still enforces)
		const itemLimitInfo = await this.getItemLimitInfo();
		if (itemLimitInfo && itemLimitInfo.max > 0) {
			const { current, max } = itemLimitInfo;
			const remaining = max - current;
			if (remaining <= 0) {
				this.showItemLimitReachedNotification(current, max);
				return;
			}
			if (pathsToUpload.length > remaining) {
				this.showItemLimitPartialNotification(
					remaining,
					pathsToUpload.length,
					current,
					max
				);
				pathsToUpload.splice(remaining);
				fileMetadata.splice(remaining);
			}
		}

		if (!this.isWindowAlive()) return;

		let plan: {
      streamId: string;
      items: Array<{
        index: number;
        id: string | null;
        filename: string;
        size: number;
        mime: string;
        s3_url: string | null;
        error?: string;
      }>;
    };

		if (!this.isWindowAlive()) return;

		try {
			const result = await executeInApp(this.win, `
        (async function() {
          try {
            if (!window.__cloudup_uploader__) {
              return { error: 'Web app uploader not available. Please ensure you are logged in.' };
            }

            const fileMetadata = ${JSON.stringify(fileMetadata)};
            const plan = await window.__cloudup_uploader__.createUploadPlan(fileMetadata);

            return { success: true, plan };
          } catch (err) {
            return { error: err.message || String(err) };
          }
        })()
      `);

			if (result.error) {
				throw { message: result.error };
			}
			if (!result.plan || !Array.isArray(result.plan.items)) {
				throw {
					message: 'Upload plan invalid. Please try again.',
					code: 'UPLOAD_PLAN_INVALID',
				};
			}

			plan = result.plan;
		} catch (err) {
			const error = err as Error;
			log.error('Failed to create upload plan', { error: error.message });
			const code =
        (err as { code?: string }).code ??
        (isNetworkUnreachableError(error) ? 'SERVER_UNREACHABLE' : undefined);
			throw { message: error.message, ...(code && { code }) };
		}

		if (!plan || !plan.items || plan.items.length === 0) {
			// Most commonly indicates we failed to create a stream/items in the
			// web app (e.g. network/server unreachable) and the helper returned
			// an empty plan. Treat as server-unreachable from the desktop UX.
			throw { message: 'No items created in upload plan', code: 'SERVER_UNREACHABLE' };
		}

		// Validate 1:1 mapping so we never stream the wrong file to the wrong URL.
		// Also require indices to be unique and sequential (0, 1, ..., n-1).
		const indicesInRange =
      plan.items.length === pathsToUpload.length &&
      plan.items.every(
      	(item) =>
      		typeof item.index === 'number' &&
          item.index >= 0 &&
          item.index < pathsToUpload.length
      );
		const indicesUniqueAndSequential =
      indicesInRange &&
      [...plan.items.map((i) => i.index)]
      	.sort((a, b) => a - b)
      	.every((idx, i) => idx === i);
		if (!indicesUniqueAndSequential) {
			log.error('Upload plan invalid', {
				planItems: plan.items.length,
				filePaths: pathsToUpload.length,
				indices: plan.items.map((i) => i.index),
			});
			throw {
				message: 'Upload plan invalid. Please try again.',
				code: 'UPLOAD_PLAN_INVALID',
			};
		}

		// Upload only to the configured storage hosts over HTTPS. If any URL in the
		// plan is outside them, reject the whole plan before uploading anything.
		const badUploadUrls = plan.items.filter(
			(item) => !!item.s3_url && !(typeof item.s3_url === 'string' && isAllowedUploadUrl(item.s3_url))
		);
		if (badUploadUrls.length > 0) {
			// Stryker disable next-line StringLiteral,ObjectLiteral: log-only, no behavior to assert.
			log.error('Upload plan URL is not on a configured upload host', {
				// Stryker disable next-line ArrowFunction,MethodExpression: log-only, no behavior to assert.
				urls: badUploadUrls.map((item) => String(item.s3_url).substring(0, 100)),
			});
			throw {
				message: 'Upload plan invalid. Please try again.',
				code: 'UPLOAD_PLAN_INVALID',
			};
		}

		// Only upload items that have an S3 URL; surface errors for failed plan entries
		const itemsToUpload = plan.items.filter(
			(item): item is typeof item & { id: string; s3_url: string } =>
				!item.error && !!item.s3_url && !!item.id
		);
		for (const item of plan.items) {
			if (item.error) {
				const filePath = pathsToUpload[item.index];
				const filename = filePath ? path.basename(filePath) : item.filename;
				log.warn('Plan item failed', { index: item.index, filename, error: item.error });
				this.showUploadErrorMultiple(
					filePath ? [filePath] : [item.filename],
					item.error
				);
			}
		}
		if (itemsToUpload.length === 0) {
			log.warn('No items to upload; all plan entries failed', { count: plan.items.length });
			return;
		}

		// Step 2: Stream each file to S3 from main process (max 3 concurrent).
		// If any single file upload throws, the whole batch fails (Promise.all); remaining files are not processed.
		const PROGRESS_THROTTLE_PERCENT = 5;
		const PROGRESS_THROTTLE_MS = 500;
		const CONCURRENCY = 3;

		await runWithConcurrency(CONCURRENCY, itemsToUpload, async (item) => {
			// item.index, item.s3_url, and item.id are guaranteed valid by the checks above
			const filePath = pathsToUpload[item.index];
			try {
				let lastSentPercent = -1;
				let lastSentTime = 0;

				// Stream file to S3 with progress tracking and retry logic
				await this.streamFileToS3(filePath, item.s3_url, (loaded, total) => {
					if (total <= 0) return;
					const percent = Math.floor((100 * loaded) / total);
					const now = Date.now();
					const shouldSend =
            percent - lastSentPercent >= PROGRESS_THROTTLE_PERCENT ||
            now - lastSentTime >= PROGRESS_THROTTLE_MS;
					if (!shouldSend) return;
					lastSentPercent = percent;
					lastSentTime = now;

					if (!this.isWindowAlive()) return;
					const itemIdEscaped = JSON.stringify(item.id);
					executeInApp(this.win, `
              (async function() {
                if (!window.__cloudup_uploader__ || typeof window.__cloudup_uploader__.updateItemProgress !== 'function') return;
                await window.__cloudup_uploader__.updateItemProgress(${itemIdEscaped}, ${Math.min(100, percent)});
              })()
            `)
						.catch((err) => {
							log.debug('Failed to send upload progress update to webview', err);
						});
				});

				// Step 3: Mark item as complete via frontend helper
				if (!this.isWindowAlive()) return;
				const completeResult = await executeInApp(this.win, `
          (async function() {
            try {
              if (!window.__cloudup_uploader__) {
                return { error: 'Web app uploader not available' };
              }

              const success = await window.__cloudup_uploader__.markItemComplete(${JSON.stringify(item.id)});
              return { success };
            } catch (err) {
              return { error: err.message || String(err) };
            }
          })()
        `);

				if (completeResult.error) {
					log.warn('Failed to mark item complete', {
						itemId: item.id,
						error: completeResult.error,
					});
					// Don't throw - file is uploaded, just metadata update failed
					// The item will eventually be marked complete by the server or on next check
				}

				log.info('File uploaded successfully', {
					filename: item.filename,
					itemId: item.id,
				});
			} catch (err) {
				const error = err as Error;
				const isExpiredUrl = error.message.includes('expired');

				log.error('Failed to upload file to S3', {
					filename: item.filename,
					itemId: item.id,
					error: error.message,
					isExpiredUrl,
				});

				// If URL expired, we can't retry with the same item - would need to create a new one
				// For now, throw the error and let the caller handle it
				if (isExpiredUrl) {
					throw {
						message: `Upload failed: Presigned URL expired. Please try uploading ${item.filename} again.`,
						expired: true,
					};
				}

				throw {
					message: `Failed to upload ${item.filename}: ${error.message}`,
				};
			}
		});

		// Refresh user data so item counts and ItemLimitBanner stay current
		if (this.isWindowAlive()) {
			executeInApp(this.win, `
					(async function() {
						if (window.__cloudup_uploader__?.refreshUser) {
							await window.__cloudup_uploader__.refreshUser();
						}
					})()
				`)
				.catch((err) => {
					log.debug('Failed to refresh user data after upload', err);
				});
		}

		return { streamId: plan.streamId, uploadedCount: itemsToUpload.length };
	}

	private showLoginRequired(): void {
		showNotification({
			title: 'Login Required',
			body: 'Please log in to upload files',
		});
		this.showWindow();
		if (this.isWindowAlive()) {
			setShowingOfflinePage(false);
			this.win.loadURL(`${CONFIG.webAppUrl}/login`);
		}
	}

	private showOfflineNotification(): void {
		showNotification({
			title: 'You\'re Offline',
			body: 'Cannot upload while offline. Please try again when connected.',
		});
	}

	private showItemLimitReachedNotification(current: number, max: number): void {
		showNotification({
			title: 'Item Limit Reached',
			body: `You've reached your limit of ${max.toLocaleString()} items (${current.toLocaleString()} used). Open Cloudup to manage your items.`,
		});
	}

	private showItemLimitPartialNotification(
		allowed: number,
		total: number,
		current: number,
		max: number
	): void {
		showNotification({
			title: 'Item Limit',
			body: `Only ${allowed} of ${total} files can be uploaded — you're at ${current.toLocaleString()}/${max.toLocaleString()} items.`,
		});
	}

	private showFolderNotSupportedNotification(filePaths: string[]): void {
		const count = filePaths.length;
		if (count === 1) {
			const filename = path.basename(filePaths[0]);
			showNotification({
				title: 'Folders Not Supported',
				body: `"${filename}" is a folder — please drop individual files instead.`,
			});
		} else {
			showNotification({
				title: 'Folders Not Supported',
				body: `${count} folders were skipped — please drop individual files instead.`,
			});
		}
	}

	private showUploadSuccessNotification(count: number, streamId: string): void {
		const streamUrl = buildStreamUrl(streamId);
		// Copy the share link so the user can paste immediately after capture/drop.
		clipboard.writeText(streamUrl);
		showNotification(
			{
				title: 'Uploaded — link copied',
				body: buildUploadSuccessBody(count),
			},
			() => void openStreamInBrowser(streamUrl)
		);
	}

	private showFileTooLargeNotification(filePaths: string[], limit: number): void {
		const maxSize = formatFileSize(limit);
		const count = filePaths.length;
		if (count === 1) {
			const filename = path.basename(filePaths[0]);
			showNotification({
				title: 'File Too Large',
				body: `${filename} is too large to upload (maximum ${maxSize})`,
			});
		} else {
			showNotification({
				title: 'Files Too Large',
				body: `${count} files are too large to upload (maximum ${maxSize} each)`,
			});
		}
	}

	private showUploadErrorMultiple(filePaths: string[], errorMessage: string): void {
		const count = filePaths.length;
		if (count === 1) {
			const filename = path.basename(filePaths[0]);
			showNotification({
				title: 'Upload Failed',
				body: `Failed to upload ${filename}: ${errorMessage}`,
			});
		} else {
			showNotification({
				title: 'Upload Failed',
				body: `Failed to upload ${count} files: ${errorMessage}`,
			});
		}
	}

	private showWebviewNotReadyNotification(): void {
		showNotification({
			title: 'Cloudup is Still Loading',
			body: 'Please wait a moment and try again.',
		});
	}

	private showServerUnreachableNotification(): void {
		showNotification({
			title: 'Server unreachable',
			body: 'Cannot reach Cloudup. Check your connection or VPN and try again.',
		});
	}

	private showUploadPlanInvalidNotification(): void {
		showNotification({
			title: 'Upload Failed',
			body: 'Something went wrong preparing the upload. Please try again.',
		});
	}
}
