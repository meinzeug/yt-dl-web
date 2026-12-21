import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { routingSettings } from './media-proxy.js';
import { cookiePath, cookieState } from './profile-cookies.js';

const chromium = [
  ['chrome', 'Chrome', 'google-chrome', 'Google/Chrome', 'Google/Chrome/User Data'],
  ['chromium', 'Chromium', 'chromium', 'Chromium', 'Chromium/User Data'],
  ['brave', 'Brave', 'BraveSoftware/Brave-Browser', 'BraveSoftware/Brave-Browser', 'BraveSoftware/Brave-Browser/User Data'],
  ['edge', 'Edge', 'microsoft-edge', 'Microsoft Edge', 'Microsoft/Edge/User Data'],
  ['vivaldi', 'Vivaldi', 'vivaldi', 'Vivaldi', 'Vivaldi/User Data']
];

export function getBrowserProfileRoot(browser) {
  const row = chromium.find(item => item[0] === browser);
  if (!row) return null;
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local'), row[4]);
  if (process.platform === 'darwin') return join(homedir(), 'Library/Application Support', row[3]);
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), row[2]);
}

function directories(root) {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(item => item.isDirectory()).map(item => item.name)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  } catch { return []; }
}

function fileExists(file) {
  try { return statSync(file).isFile(); } catch { return false; }
}

// Discover directory names only. Never read a cookie database, Local State,
// profile email, or browser history to populate the settings page.
function availableProfiles() {
  const profiles = [];
  function add(browser, label, directory) {
    const value = 'profile-' + createHash('sha256').update(browser + ':' + directory).digest('hex').slice(0, 24);
    profiles.push({ value, label, selector: browser + ':' + directory });
  }
  for (const [browser, label] of chromium) {
    const root = getBrowserProfileRoot(browser);
    for (const name of directories(root)) {
      if (/^(?:Default|Profile \d+)$/.test(name)) add(browser, label + ' · ' + name, join(root, name));
    }
  }
  const firefoxRoots = process.platform === 'win32'
    ? [join(process.env.APPDATA || join(homedir(), 'AppData/Roaming'), 'Mozilla/Firefox/Profiles')]
    : process.platform === 'darwin' ? [join(homedir(), 'Library/Application Support/Firefox/Profiles')]
      : ['.mozilla/firefox', 'snap/firefox/common/.mozilla/firefox', '.var/app/org.mozilla.firefox/.mozilla/firefox'].map(d => join(homedir(), d));
  let index = 0;
  for (const root of firefoxRoots) {
    for (const name of directories(root)) {
      const directory = join(root, name);
      if (fileExists(join(directory, 'cookies.sqlite'))) add('firefox', 'Firefox · ' + (++index), directory);
    }
  }
  return profiles;
}

export function loginOptions() {
  return {
    profiles: availableProfiles().map(({ value, label }) => ({ value, label })),
    cookies: { youtube: fileExists(cookiePath('youtube')), other: fileExists(cookiePath('other')) },
    youtubeCookieState: cookieState('youtube'), otherCookieState: cookieState('other'),
    authDefaults: { youtube: process.env.PULL_YOUTUBE_COOKIES ? 'cookies' : 'none',
      other: process.env.YTDLP_COOKIES ? 'cookies' : process.env.YTDLP_COOKIES_FROM_BROWSER ? 'auto' : 'none' }
  };
}

export function validateLogin(auth, confirmYouTube, confirmOther) {
  const previous = routingSettings().auth;
  const result = {};
  const options = loginOptions();
  for (const group of ['youtube', 'other']) {
    const choice = auth?.[group];
    if (choice !== previous[group] && !['default', 'none'].includes(choice)) {
      if (choice === 'cookies') {
        if (!options.cookies[group]) throw new Error('Die gewählte Cookie-Datei ist nicht verfügbar.');
      } else {
        if (!options.profiles.some(item => item.value === choice)) throw new Error('Das gewählte Browserprofil ist nicht verfügbar.');
        if (group === 'other' && confirmOther !== true) throw new Error('Bitte bestätige den Profilzugriff für andere Plattformen.');
        if (group === 'youtube' && confirmYouTube !== true) throw new Error('Bitte bestätige den Profilzugriff für YouTube.');
      }
    }
    result[group] = choice;
  }
  return result;
}

export function profileSelector(choice) {
  const selected = availableProfiles().find(item => item.value === choice);
  if (!selected) throw new Error('Das gewählte Browserprofil ist nicht verfügbar.');
  return selected.selector;
}

export function selectedAuthentication(group) {
  const choice = routingSettings().auth[group];
  if (choice === 'default') return null;
  if (choice === 'none') return [];
  if (choice === 'cookies') {
    const file = cookiePath(group);
    if (!fileExists(file)) throw new Error('Die gewählte Cookie-Datei ist nicht verfügbar.');
    return ['--cookies', file];
  }
  return ['--cookies-from-browser', profileSelector(choice)];
}
