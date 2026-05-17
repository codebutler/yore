import { update as updateTray } from '../../taskbar/tray.js';

export function updateUnread(count) {
  updateTray('mail', { attention: count > 0 });
}
