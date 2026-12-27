const STORAGE_KEY = 'smartrelay_pro_v21_state';

const DEFAULT_STATE = {
  mqtt: {
    host: '',
    wssPort: 8084,
    tlsPort: 8883,
    user: '',
    pass: ''
  },
  activeTabIndex: 0,
  tabs: [
    {
      id: 'dev-1',
      name: 'Perangkat 1',
      topic: 'smartrelay/default',
      localHost: 'smartrelay.local',
      localIp: '',
      hwMode: 0,
      channelCount: 4,
      names: Array.from({ length: 16 }, (_, i) => `Relay ${i + 1}`),
      pinModes: Array(16).fill(0),
      startupModes: Array(16).fill(0),
      schedules: []
    }
  ]
};

let appState = loadAppState();

let runtime = {
  relays: Array(16).fill(0),
  timers: Array(16).fill(0),
  mqttConnected: false,
  mqttDeviceOnline: false,
  devOnline: false,
  activeRoute: 'none',
  localBaseUrl: '',
  espEpoch: 0,
  lastTimeSyncLocal: 0,
  editingChannel: 0
};

function loadAppState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return JSON.parse(JSON.stringify(DEFAULT_STATE));
    const parsed = JSON.parse(raw);
    if (!parsed.tabs || !parsed.tabs.length) parsed.tabs = DEFAULT_STATE.tabs;
    parsed.tabs.forEach(t => {
      if (!Array.isArray(t.schedules)) t.schedules = [];
      if (!Array.isArray(t.pinModes)) t.pinModes = Array(16).fill(0);
      if (!Array.isArray(t.startupModes)) t.startupModes = Array(16).fill(0);
      if (typeof t.localIp === 'undefined') t.localIp = '';
    });
    return Object.assign(JSON.parse(JSON.stringify(DEFAULT_STATE)), parsed);
  } catch (e) {
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }
}

function saveAppState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
}

function getActiveTab() {
  if (appState.activeTabIndex >= appState.tabs.length) appState.activeTabIndex = 0;
  const tab = appState.tabs[appState.activeTabIndex];
  if (!Array.isArray(tab.schedules)) tab.schedules = [];
  if (!Array.isArray(tab.startupModes)) tab.startupModes = Array(16).fill(0);
  return tab;
}

const DIRECT_PINS = ['Pin D1 (GPIO5)', 'Pin D2 (GPIO4)', 'Pin D5 (GPIO14)', 'Pin D6 (GPIO12)'];

function getChannelCountForMode(mode, detectedCount) {
  mode = Number(mode);
  if (mode === 4 || mode === 84) return 4;
  if (mode === 8 || mode === 168) return 8;
  if (mode === 16) return 16;
  return detectedCount || 4;
}

function getPinLabel(mode, idx) {
  mode = Number(mode);
  if (mode === 4) return DIRECT_PINS[idx] || `Direct CH${idx + 1}`;
  if (mode === 8) return `PCF8574 P${idx}`;
  if (mode === 84) return `Relay P${idx} | Saklar P${idx + 4}`;
  if (mode === 16) {
    const oct = idx < 8 ? `P0${idx}` : `P1${idx - 8}`;
    return `PCF8575 ${oct}`;
  }
  if (mode === 168) return `Relay P0${idx} | Saklar P1${idx}`;
  const tab = getActiveTab();
  return tab.channelCount === 8 ? `AUTO • PCF8574 P${idx}` : `AUTO • ${DIRECT_PINS[idx] || 'Direct'}`;
}

function getHwModeText(mode) {
  const map = {
    0: 'AUTO (4CH / 8CH)',
    4: '4CH Direct Pin',
    8: '8CH PCF8574 Full',
    84: '4CH PCF8574 Combo',
    16: '16CH PCF8575 Full',
    168: '8CH PCF8575 Combo'
  };
  return map[Number(mode)] || `Mode ${mode}`;
}

function formatDaysMask(mask) {
  mask = Number(mask);
  if (mask === 127) return 'Setiap Hari';
  if (mask === 62) return 'Sen - Jum';
  if (mask === 65) return 'Akhir Pekan';
  const names = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const res = [];
  for (let i = 0; i < 7; i++) {
    if (mask & (1 << i)) res.push(names[i]);
  }
  return res.length ? res.join(', ') : 'Tidak ada hari';
}

function formatSchedTime(s) {
  const hh = String(s.h || 0).padStart(2, '0');
  const mm = String(s.m || 0).padStart(2, '0');
  const ss = String(s.s || 0).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
