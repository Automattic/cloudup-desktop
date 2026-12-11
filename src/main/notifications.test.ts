import { Notification } from 'electron';
import { MAX_RETAINED_NOTIFICATIONS, retainedNotificationCount, showNotification } from './notifications';

type Handlers = Record<string, () => void>;

const created: { show: jest.Mock; handlers: Handlers }[] = [];

beforeEach(() => {
	created.length = 0;
	(Notification as unknown as jest.Mock).mockImplementation(() => {
		const handlers: Handlers = {};
		const instance = {
			show: jest.fn(),
			on: (event: string, handler: () => void) => {
				handlers[event] = handler;
			},
		};
		created.push({ show: instance.show, handlers });
		return instance;
	});
	// Release anything a previous test left retained.
	for (const n of created) n.handlers.close?.();
});

function releaseAll(): void {
	for (const n of created) n.handlers.close?.();
}

afterEach(releaseAll);

describe('showNotification', () => {
	it('creates and shows the notification with the given options', () => {
		showNotification({ title: 'T', body: 'B' });

		expect(Notification).toHaveBeenCalledWith({ title: 'T', body: 'B' });
		expect(created[0].show).toHaveBeenCalledTimes(1);
	});

	it('keeps a reference until the notification is closed', () => {
		const before = retainedNotificationCount();
		showNotification({ title: 'T' });
		expect(retainedNotificationCount()).toBe(before + 1);

		created[0].handlers.close();
		expect(retainedNotificationCount()).toBe(before);
	});

	it('releases the reference and runs onClick when clicked', () => {
		const onClick = jest.fn();
		const before = retainedNotificationCount();
		showNotification({ title: 'T' }, onClick);

		created[0].handlers.click();

		expect(onClick).toHaveBeenCalledTimes(1);
		expect(retainedNotificationCount()).toBe(before);
	});

	it('handles a click with no onClick', () => {
		const before = retainedNotificationCount();
		showNotification({ title: 'T' });

		expect(() => created[0].handlers.click()).not.toThrow();
		expect(retainedNotificationCount()).toBe(before);
	});

	it('caps retained notifications, releasing the oldest first', () => {
		for (let i = 0; i < MAX_RETAINED_NOTIFICATIONS + 5; i++) {
			showNotification({ title: `N${i}` });
		}
		expect(retainedNotificationCount()).toBe(MAX_RETAINED_NOTIFICATIONS);

		// The oldest were evicted, so closing one of them changes nothing.
		created[0].handlers.close();
		expect(retainedNotificationCount()).toBe(MAX_RETAINED_NOTIFICATIONS);

		// The newest is still held.
		created[created.length - 1].handlers.close();
		expect(retainedNotificationCount()).toBe(MAX_RETAINED_NOTIFICATIONS - 1);
	});
});
