// =========================================================================
// MODAL PENJADWALAN OTOMATIS GLOBAL (DENGAN DETIK HH:MM:SS)
// =========================================================================
document.querySelectorAll('#gSchedDays .day-chip').forEach(chip => {
  chip.addEventListener('click', () => chip.classList.toggle('sel'));
});

function openGlobalScheduleModal(preselectCh = 0) {
  const tab = getActiveTab();
  const count = getChannelCountForMode(tab.hwMode, tab.channelCount);
  const sel = document.getElementById('gSchedChannel');
  sel.innerHTML = '';
  for (let i = 0; i < count; i++) {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = `CH ${i + 1} - ${tab.names[i] || `Relay ${i + 1}`}`;
    if (i === Number(preselectCh)) opt.selected = true;
    sel.appendChild(opt);
  }
  renderGlobalScheduleList();
  document.getElementById('modalSchedule').classList.add('open');
  refreshSchedules();
}

async function refreshSchedules() {
  const tab = getActiveTab();
  if (runtime.localBaseUrl) {
    try {
      const res = await fetch(`${runtime.localBaseUrl}/schedules`, { cache: 'no-store' });
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) {
          tab.schedules = list;
          saveAppState();
          renderGrid();
          renderGlobalScheduleList();
        }
      }
    } catch (e) {}
  } else if (mqttClient && mqttClient.connected) {
    mqttClient.publish(`${tab.topic}/cmd`, JSON.stringify({ cmd: 'get_schedules' }));
  }
}

function addGlobalSchedule() {
  const tab = getActiveTab();
  if ((tab.schedules || []).length >= 100) return showToast('Maksimal 100 jadwal tercapai');

  const ch = Number(document.getElementById('gSchedChannel').value);
  const timeVal = document.getElementById('gSchedTime').value;
  if (!timeVal) return showToast('Pilih jam terlebih dahulu');

  const parts = timeVal.split(':').map(Number);
  const hh = parts[0] || 0;
  const mm = parts[1] || 0;
  const ss = parts[2] || 0;
  const action = Number(document.getElementById('gSchedAction').value);

  let daysMask = 0;
  document.querySelectorAll('#gSchedDays .day-chip.sel').forEach(c => {
    daysMask |= Number(c.dataset.bit);
  });
  if (daysMask === 0) return showToast('Pilih minimal 1 hari');

  const newSched = { id: Date.now(), ch, h: hh, m: mm, s: ss, act: action, days: daysMask, en: 1 };
  tab.schedules.push(newSched);
  saveAppState();
  renderGrid();
  renderGlobalScheduleList();

  sendCommand(
    { cmd: 'add_sched', sched: newSched },
    `/schedule/add?id=${newSched.id}&ch=${ch}&h=${hh}&m=${mm}&s=${ss}&act=${action}&days=${daysMask}&en=1`
  );
  showToast(`Jadwal ${formatSchedTime(newSched)} ditambahkan`);
}

function toggleScheduleEnable(id) {
  const tab = getActiveTab();
  const item = tab.schedules.find(s => Number(s.id) === Number(id));
  if (!item) return;
  item.en = Number(item.en ?? 1) === 1 ? 0 : 1;
  saveAppState();
  renderGrid();
  renderGlobalScheduleList();

  sendCommand(
    { cmd: 'toggle_sched', id: item.id, en: item.en },
    `/schedule/toggle?id=${item.id}&en=${item.en}`
  );
}

function deleteSchedule(id) {
  const tab = getActiveTab();
  tab.schedules = tab.schedules.filter(s => Number(s.id) !== Number(id));
  saveAppState();
  renderGrid();
  renderGlobalScheduleList();
  renderChannelSchedules();

  sendCommand({ cmd: 'del_sched', id }, `/schedule/del?id=${id}`);
  showToast('Jadwal dihapus');
}

function renderGlobalScheduleList() {
  const tab = getActiveTab();
  const list = tab.schedules || [];
  document.getElementById('schedTotalText').textContent = list.length;
  const box = document.getElementById('globalScheduleList');

  if (!list.length) {
    box.innerHTML = `<div style="font-size:12.5px; color:var(--text-muted); text-align:center; padding:12px;">Belum ada jadwal otomatis tersimpan.</div>`;
    return;
  }

  box.innerHTML = list.map(s => {
    const chName = tab.names[s.ch] || `Relay ${Number(s.ch) + 1}`;
    const isEnabled = Number(s.en ?? 1) === 1;
    return `
      <div class="sched-item ${isEnabled ? '' : 'disabled'}">
        <div>
          <div><strong>${formatSchedTime(s)}</strong> • CH ${Number(s.ch) + 1} (${escapeHtml(chName)})</div>
          <div class="sched-meta">${Number(s.act) === 1 ? 'Nyalakan (ON)' : 'Matikan (OFF)'} • ${formatDaysMask(s.days)}</div>
        </div>
        <div style="display:flex; gap:6px;">
          <button class="btn btn-secondary btn-sm" onclick="toggleScheduleEnable(${s.id})">${isEnabled ? 'Aktif' : 'Nonaktif'}</button>
          <button class="btn btn-danger btn-sm" onclick="deleteSchedule(${s.id})">✕</button>
        </div>
      </div>
    `;
  }).join('');
}

// =========================================================================
// MODAL EDIT CHANNEL, LOGIKA PIN & TIMER
// =========================================================================
function openChannelModal(ch) {
  runtime.editingChannel = ch;
  const tab = getActiveTab();
  document.getElementById('chModalTitle').textContent = `Edit Channel ${ch + 1} (${getPinLabel(tab.hwMode, ch)})`;
  document.getElementById('editChName').value = tab.names[ch] || `Relay ${ch + 1}`;
  document.getElementById('editChLogic').value = String(tab.pinModes[ch] || 0);
  renderChannelSchedules();
  document.getElementById('modalChannel').classList.add('open');
}

function saveChannelConfig() {
  const ch = runtime.editingChannel;
  const tab = getActiveTab();
  const newName = document.getElementById('editChName').value.trim() || `Relay ${ch + 1}`;
  const newLogic = Number(document.getElementById('editChLogic').value);

  tab.names[ch] = newName;
  tab.pinModes[ch] = newLogic;
  saveAppState();
  renderGrid();

  sendCommand(
    { cmd: 'pinmode', ch, mode: newLogic, name: newName },
    `/pinmode?ch=${ch}&mode=${newLogic}&name=${encodeURIComponent(newName)}`
  );
  showToast(`Channel ${ch + 1} diperbarui`);
  closeModal('modalChannel');
}

function triggerTimer(type) {
  const ch = runtime.editingChannel;
  if (type === 'pulse') {
    const sec = Number(document.getElementById('editPulseSec').value);
    if (!sec || sec < 1) return showToast('Masukkan durasi detik pulse');
    sendCommand({ cmd: 'pulse', ch, sec }, `/timer?ch=${ch}&type=pulse&val=${sec}`);
    showToast(`Pulse ${sec} detik dikirim ke CH ${ch + 1}`);
  } else {
    const min = Number(document.getElementById('editAutoOffMin').value);
    if (!min || min < 1) return showToast('Masukkan durasi menit Auto-OFF');
    sendCommand({ cmd: 'autooff', ch, min }, `/timer?ch=${ch}&type=autooff&val=${min}`);
    showToast(`Auto-OFF ${min} menit diatur untuk CH ${ch + 1}`);
  }
  closeModal('modalChannel');
}

function renderChannelSchedules() {
  const ch = runtime.editingChannel;
  const tab = getActiveTab();
  const box = document.getElementById('chScheduleList');
  const list = (tab.schedules || []).filter(s => Number(s.ch) === ch);
  if (!list.length) {
    box.innerHTML = `<div style="font-size:12px; color:var(--text-muted);">Belum ada jadwal untuk channel ini.</div>`;
    return;
  }
  box.innerHTML = list.map(s => `
    <div class="sched-item">
      <div>
        <strong>${formatSchedTime(s)}</strong> • ${Number(s.act) === 1 ? 'Nyalakan (ON)' : 'Matikan (OFF)'}
        <div class="sched-meta">${formatDaysMask(s.days)}</div>
      </div>
      <button class="btn btn-danger btn-sm" onclick="deleteSchedule(${s.id})">Hapus</button>
    </div>
  `).join('');
}

// =========================================================================
// MODAL PENGATURAN (GERIGI) & SCAN WIFI
// =========================================================================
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
