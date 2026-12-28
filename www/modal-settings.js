function openSettings() {
  const tab = getActiveTab();
  document.getElementById('cfgHwMode').value = String(tab.hwMode);
  document.getElementById('tabEditName').value = tab.name;
  document.getElementById('tabEditTopic').value = tab.topic;
  document.getElementById('tabEditHost').value = tab.localIp || tab.localHost;

  document.getElementById('cfgMqttHost').value = appState.mqtt.host || '';
  document.getElementById('cfgMqttWssPort').value = appState.mqtt.wssPort || 8084;
  document.getElementById('cfgMqttTlsPort').value = appState.mqtt.tlsPort || 8883;
  document.getElementById('cfgMqttUser').value = appState.mqtt.user || '';
  document.getElementById('cfgMqttPass').value = appState.mqtt.pass || '';

  renderTabManagerList();
  document.getElementById('modalSettings').classList.add('open');
}

function renderTabManagerList() {
  const box = document.getElementById('tabManagerList');
  box.innerHTML = appState.tabs.map((t, i) => `
    <div class="dev-item">
      <div class="dev-item-info">
        <strong>${escapeHtml(t.name)}</strong> ${i === appState.activeTabIndex ? '(Aktif)' : ''}
        <small>Topic: ${escapeHtml(t.topic)} • Lokal: ${escapeHtml(t.localIp || t.localHost || 'Auto')}</small>
      </div>
      <div style="display:flex; gap:6px;">
        ${i !== appState.activeTabIndex ? `<button class="btn btn-secondary btn-sm" onclick="switchTab(${i}); openSettings();">Pilih</button>` : ''}
        ${appState.tabs.length > 1 ? `<button class="btn btn-danger btn-sm" onclick="removeTab(${i})">Hapus</button>` : ''}
      </div>
    </div>
  `).join('');
}

function saveActiveTabProfile() {
  const tab = getActiveTab();
  tab.name = document.getElementById('tabEditName').value.trim() || 'Perangkat';
  tab.topic = document.getElementById('tabEditTopic').value.trim() || 'smartrelay/default';
  const hostInput = document.getElementById('tabEditHost').value.trim();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostInput)) {
    tab.localIp = hostInput;
  } else {
    tab.localHost = hostInput || 'smartrelay.local';
  }
  saveAppState();
  renderTabs();
  renderGrid();
  renderTabManagerList();
  subscribeActiveTab();
  discoverAndPoll();
  showToast('Profil tab disimpan');
}

function addNewTab() {
  const num = appState.tabs.length + 1;
  appState.tabs.push({
    id: 'dev-' + Date.now(),
    name: `Perangkat ${num}`,
    topic: `smartrelay/auto_${num}`,
    localHost: '',
    localIp: '',
    hwMode: 0,
    channelCount: 4,
    names: Array.from({ length: 16 }, (_, i) => `Relay ${i + 1}`),
    pinModes: Array(16).fill(0),
    startupModes: Array(16).fill(0),
    schedules: []
  });
  appState.activeTabIndex = appState.tabs.length - 1;
  saveAppState();
  renderTabs();
  renderGrid();
  closeModal('modalSettings');
  showToast(`Tab Perangkat ${num} siap. Sambungkan ke AP ESP baru untuk auto-sync.`);
}

function removeTab(index) {
  if (appState.tabs.length <= 1) return;
  appState.tabs.splice(index, 1);
  if (appState.activeTabIndex >= appState.tabs.length) {
    appState.activeTabIndex = appState.tabs.length - 1;
  }
  saveAppState();
  renderTabs();
  renderGrid();
  openSettings();
  subscribeActiveTab();
  showToast('Tab dihapus');
}

function saveHwMode() {
  const tab = getActiveTab();
  const mode = Number(document.getElementById('cfgHwMode').value);
  tab.hwMode = mode;
  tab.channelCount = getChannelCountForMode(mode, tab.channelCount);
  saveAppState();
  renderGrid();
  sendCommand({ cmd: 'hwmode', mode }, `/hwmode?mode=${mode}`);
  showToast(`Mode Hardware ${getHwModeText(mode)} dikirim ke ESP`);
}

async function syncTimeFromPhone(manual = true) {
  const epoch = Math.floor(Date.now() / 1000);
  runtime.lastTimeSyncLocal = Date.now();
  runtime.espEpoch = epoch;
  updateEspClockDisplay();

  const ok = await sendCommand({ cmd: 'synctime', epoch }, `/synctime?epoch=${epoch}`);
  if (manual && ok) showToast('Jam ESP berhasil disinkronkan dari HP');
}

function saveMqttConfig() {
  const host = document.getElementById('cfgMqttHost').value.trim();
  const wssPort = Number(document.getElementById('cfgMqttWssPort').value) || 8084;
  const tlsPort = Number(document.getElementById('cfgMqttTlsPort').value) || 8883;
  const user = document.getElementById('cfgMqttUser').value.trim();
  const pass = document.getElementById('cfgMqttPass').value;

  appState.mqtt = { host, wssPort, tlsPort, user, pass };
  saveAppState();

  const tab = getActiveTab();
  sendCommand(
    { cmd: 'set_mqtt', host, port: tlsPort, user, pass, topic: tab.topic },
    `/mqtt?host=${encodeURIComponent(host)}&port=${tlsPort}&user=${encodeURIComponent(user)}&pass=${encodeURIComponent(pass)}&topic=${encodeURIComponent(tab.topic)}`
  );

  connectMqtt();
  showToast('Konfigurasi MQTT disimpan & dikirim ke ESP');
}

let isScanningWifi = false;

async function scanWifiNetworks(force = false) {
  if (isScanningWifi) return;
  const listEl = document.getElementById('wifiSsidList');
  if (!force && listEl && listEl.options.length > 0) return;

  const statusEl = document.getElementById('wifiScanStatus');
  if (statusEl) statusEl.textContent = '(Memindai...)';
  isScanningWifi = true;

  try {
    if (runtime.localBaseUrl) {
      const res = await fetch(`${runtime.localBaseUrl}/wifiscan`, { cache: 'no-store' });
      if (res.ok) {
        const networks = await res.json();
        populateWifiList(networks);
      }
    } else if (mqttClient && mqttClient.connected) {
      const tab = getActiveTab();
      mqttClient.publish(`${tab.topic}/cmd`, JSON.stringify({ cmd: 'scan_wifi' }));
    } else {
      if (statusEl) statusEl.textContent = '(ESP offline)';
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = '(Gagal scan)';
  } finally {
    isScanningWifi = false;
  }
}

function populateWifiList(networks) {
  const listEl = document.getElementById('wifiSsidList');
  const statusEl = document.getElementById('wifiScanStatus');
  if (!listEl || !Array.isArray(networks)) return;

  const unique = [];
  networks.sort((a, b) => (b.rssi || -100) - (a.rssi || -100)).forEach(n => {
    if (n.ssid && !unique.some(u => u.ssid === n.ssid)) unique.push(n);
  });

  listEl.innerHTML = unique.map(n => {
    const lock = n.enc ? '🔒' : '🔓';
    return `<option value="${escapeHtml(n.ssid)}">${lock} ${n.rssi} dBm</option>`;
  }).join('');

  if (statusEl) statusEl.textContent = `(${unique.length} ditemukan)`;
}

function saveWifiConfig() {
  const ssid = document.getElementById('cfgWifiSsid').value.trim();
  const pass = document.getElementById('cfgWifiPass').value;
  if (!ssid) return showToast('SSID WiFi wajib diisi');

  sendCommand(
    { cmd: 'set_wifi', ssid, pass },
    `/wifi?ssid=${encodeURIComponent(ssid)}&pass=${encodeURIComponent(pass)}`
  );
  showToast('Kredensial WiFi dikirim, ESP akan menyambung...');
}

function openOtaPage() {
  if (!runtime.localBaseUrl) {
    return showToast('Hubungkan HP ke WiFi lokal / AP ESP terlebih dahulu untuk OTA');
  }
  window.open(`${runtime.localBaseUrl}/update`, '_blank');
}

async function exportBackupJson() {
  const dataStr = JSON.stringify(appState, null, 2);
  const dateTag = new Date().toISOString().slice(0, 10);
  const fileName = `SmartRelay_Backup_${dateTag}.json`;

  try {
    const file = new File([dataStr], fileName, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: 'Backup Smart Relay Pro',
        text: 'File backup konfigurasi Smart Relay Pro v2.1',
        files: [file]
      });
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }

  try {
    await navigator.clipboard.writeText(dataStr);
    showToast('Backup disalin ke Clipboard! Tempelkan di catatan/WA untuk menyimpan.');
  } catch (e) {
    prompt('Salin semua teks backup di bawah ini:', dataStr);
  }
}

function applyImportedState(rawText) {
  try {
    const imported = JSON.parse(rawText);
    if (!imported || !Array.isArray(imported.tabs) || !imported.tabs.length) {
      return showToast('Format data backup tidak valid');
    }
    appState = Object.assign(JSON.parse(JSON.stringify(DEFAULT_STATE)), imported);
    saveAppState();
    renderTabs();
    renderGrid();
    connectMqtt();
    discoverAndPoll();
    closeModal('modalSettings');
    showToast('Backup konfigurasi berhasil dipulihkan!');
  } catch (err) {
    showToast('Gagal membaca format JSON backup');
  }
}

function importBackupJson(event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(e) {
    applyImportedState(e.target.result);
    event.target.value = '';
  };
  reader.readAsText(file);
}

async function importBackupFromText() {
  let clipText = '';
  try {
    clipText = await navigator.clipboard.readText();
  } catch (e) {}

  const input = prompt('Tempelkan (Paste) teks JSON backup di sini:', clipText || '');
  if (input && input.trim()) {
    applyImportedState(input.trim());
  }
}
