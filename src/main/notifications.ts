import { Notification, NotificationConstructorOptions } from 'electron';

/**
 * Upper bound on retained notifications, so a long-running session can't grow
 * this set without limit if macOS never reports some as closed. Past the cap,
 * the oldest is released (and may then leave Notification Center).
 */
export const MAX_RETAINED_NOTIFICATIONS = 20;

/**
 * On macOS, Electron withdraws a notification from Notification Center when its
 * JS object is garbage-collected. A `new Notification(...).show()` with no
 * reference kept can be collected within moments (an upload churns plenty of
 * garbage), so the banner never appears. Hold a reference until the user clicks
 * or dismisses it.
 */
const retained = new Set<Notification>();

export function showNotification(options: NotificationConstructorOptions, onClick?: () => void): Notification {
	const notification = new Notification(options);
	retained.add(notification);
	if (retained.size > MAX_RETAINED_NOTIFICATIONS) {
		const oldest = retained.values().next().value as Notification;
		retained.delete(oldest);
	}

	notification.on('close', () => {
		retained.delete(notification);
	});
	notification.on('click', () => {
		retained.delete(notification);
		onClick?.();
	});
	notification.show();
	return notification;
}

/** Number of notifications currently held. Exposed for tests. */
export function retainedNotificationCount(): number {
	return retained.size;
}
