// Preferences dialog. Screen name, profile, away message, sounds on/off,
// read receipts on/off.

import { mountWindow } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';
import {
  current as currentIdentity,
  setScreenName, setProfile, setPref,
} from '../../identity.js';
import { broadcastPresence } from './presence.js';

let win = null;

async function mount() {
  if (win) return win;
  win = await mountWindow({
    app: 'buddies',
    title: 'Buddies Preferences',
    minimized: true,
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    noResize: true,
    body: () => loadTemplate('js/apps/buddies/template.html', 'tpl-talk-prefs'),
  });
  win.querySelector('.cb-talk-prefs-cancel').addEventListener('click', () => hideWindowGroup(win));
  win.querySelector('.cb-talk-prefs-save').addEventListener('click', save);
  return win;
}

function refresh() {
  const id = currentIdentity();
  win.querySelector('.cb-talk-prefs-name').value = id.screenName;
  win.querySelector('.cb-talk-prefs-profile').value = id.profile || '';
  win.querySelector('.cb-talk-prefs-sounds').checked = id.prefs.soundsEnabled !== false;
  win.querySelector('.cb-talk-prefs-receipts').checked = id.prefs.sendReadReceipts !== false;
  win.querySelector('.cb-talk-prefs-activity').checked = id.prefs.shareActivity !== false;
}

async function save() {
  const name = win.querySelector('.cb-talk-prefs-name').value.trim();
  const profile = win.querySelector('.cb-talk-prefs-profile').value;
  const sounds = win.querySelector('.cb-talk-prefs-sounds').checked;
  const receipts = win.querySelector('.cb-talk-prefs-receipts').checked;
  const activity = win.querySelector('.cb-talk-prefs-activity').checked;
  if (name) await setScreenName(name);
  await setProfile(profile);
  await setPref('soundsEnabled', sounds);
  await setPref('sendReadReceipts', receipts);
  await setPref('shareActivity', activity);
  hideWindowGroup(win);
  await broadcastPresence();
}

export async function open() {
  await mount();
  refresh();
  showWindowGroup(win);
}
