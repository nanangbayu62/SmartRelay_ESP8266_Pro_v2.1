let ackTimer = null;

function renderTabs() {
  const bar = document.getElementById('tabsBar');
  if (appState.tabs.length <= 1) {
    bar.classList.remove('visible');
    return;
  }
  bar.classList.add('visible');
  bar.innerHTML = appState.tabs.map((t, i) => `
    <button class="tab-pill ${i === appState.activeTabIndex ? 'active' : ''}"
            onclick="switchTab(${i})">${escapeHtml(t.name)}</button>
  `).join('');
}

function renderGrid() {
  const tab = getActiveTab();
  const count = getChannelCountForMode(tab.hwMode, tab.channelCount);
  document.getElementById('headerTitle').textContent = tab.name || 'Smart Relay Pro';
  document.getElementById('lblHwMode').textContent = getHwModeText(tab.hwMode);

  const schedDot = document.getElementById('schedBadgeCount');
  const activeSchedCount = (tab.schedules || []).filter(s => Number(s.en ?? 1) === 1).length;
  schedDot.textContent = activeSchedCount;
  schedDot.classList.toggle('show', activeSchedCount > 0);

  const grid = document.getElementById('relayGrid');
  let html = '';
  for (let i = 0; i < count; i++) {
    const isOn = runtime.relays[i] === 1;
    const name = tab.names[i] || `Relay ${i + 1}`;
    const pinDesc = getPinLabel(tab.hwMode, i);
    const tmr = runtime.timers[i] > 0 ? `⏱ ${runtime.timers[i]}s` : '';

    html += `
      <div class="card ${isOn ? 'on' : ''}" onclick="toggleRelay(${i})">
        <div class="card-top">
          <span class="ch-num">CH ${i + 1}</span>
          <div class="card-actions">
            <button class="mini-btn" onclick="event.stopPropagation(); openChannelModal(${i})" title="Edit Channel">✎</button>
          </div>
        </div>
        <div class="card-mid">
          <div class="ch-name">${escapeHtml(name)}</div>
          <div class="ch-pin">${pinDesc}</div>
        </div>
        <div class="card-bottom">
          <span class="state-pill">${isOn ? 'ON' : 'OFF'}</span>
          <span class="timer-tag">${tmr}</span>
        </div>
      </div>
    `;
  }
  grid.innerHTML = html;
}

function updateBadges() {
  const bMqtt = document.getElementById('badgeMqtt');
  const bDev = document.getElementById('badgeDev');
  const routeEl = document.getElementById('connRoute');

  bMqtt.className = 'badge ' + (runtime.mqttConnected ? 'ok' : 'err');
  bDev.className = 'badge ' + (runtime.devOnline ? 'ok' : 'err');

  if (runtime.activeRoute === 'ap') {
    routeEl.textContent = 'Terhubung via AP Darurat (192.168.4.1)';
  } else if (runtime.activeRoute === 'local') {
    routeEl.textContent = `Terhubung Lokal (${runtime.localBaseUrl.replace('http://', '')})`;
  } else if (runtime.mqttConnected && runtime.devOnline) {
    routeEl.textContent = 'Terhubung via Cloud EMQX (WSS)';
  } else if (runtime.mqttConnected) {
    routeEl.textContent = 'Broker Online • Menunggu ESP...';
  } else {
    routeEl.textContent = 'Mencari 192.168.4.1 / Lokal / Cloud...';
  }
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2600);
}

function toggleRelay(ch) {
  if (!runtime.devOnline) {
    showToast('Perangkat offline, tidak dapat mengubah relay');
    return;
  }

  const prevState = runtime.relays[ch];
  const nextState = prevState === 1 ? 0 : 1;
  runtime.relays[ch] = nextState;
  renderGrid();

  clearTimeout(ackTimer);
  ackTimer = setTimeout(() => {
    runtime.relays[ch] = prevState;
    runtime.mqttDeviceOnline = false;
    runtime.devOnline = false;
    runtime.localBaseUrl = '';
    renderGrid();
    updateBadges();
    showToast('Perangkat tidak merespons (Offline)');
  }, 2500);

  sendCommand({ cmd: 'set', ch, state: nextState }, `/relay?ch=${ch}&state=${nextState}`);
}

function checkDevicePing() {
  if (!runtime.localBaseUrl && !runtime.mqttConnected) {
    runtime.devOnline = false;
    updateBadges();
    showToast('Jaringan & Broker MQTT terputus');
    return;
  }

  showToast('Mengecek koneksi perangkat...');
  clearTimeout(ackTimer);
  ackTimer = setTimeout(() => {
    runtime.mqttDeviceOnline = false;
    runtime.devOnline = false;
    runtime.localBaseUrl = '';
    renderGrid();
    updateBadges();
    showToast('Perangkat tidak merespons (Offline)');
  }, 2500);

  if (runtime.localBaseUrl) {
    discoverAndPoll();
  } else if (mqttClient && mqttClient.connected) {
    const tab = getActiveTab();
    mqttClient.publish(`${tab.topic}/cmd`, JSON.stringify({ cmd: 'get_state' }));
  }
}

function switchTab(index) {
  if (index < 0 || index >= appState.tabs.length) return;
  clearTimeout(ackTimer);
  appState.activeTabIndex = index;
  saveAppState();
  runtime.relays = Array(16).fill(0);
  runtime.timers = Array(16).fill(0);
  runtime.devOnline = false;
  renderTabs();
  renderGrid();
  subscribeActiveTab();
  discoverAndPoll();
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

function closeModalOnBg(e, id) {
  if (e.target.id === id) closeModal(id);
}

function togglePass(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const isHidden = inp.type === 'password';
  inp.type = isHidden ? 'text' : 'password';
  btn.textContent = isHidden ? '🙈' : '👁';
}

function updateEspClockDisplay() {
  const el = document.getElementById('lblEspTime');
  if (!runtime.espEpoch) {
    el.textContent = '--:--:--';
    return;
  }
  const d = new Date((runtime.espEpoch + 7 * 3600) * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  el.textContent = `${hh}:${mm}:${ss} WIB`;
}

setInterval(() => {
  if (runtime.espEpoch > 0) {
    runtime.espEpoch++;
    updateEspClockDisplay();
  }
  let changed = false;
  for (let i = 0; i < 16; i++) {
    if (runtime.timers[i] > 0) {
      runtime.timers[i]--;
      changed = true;
    }
  }
  if (changed) renderGrid();
}, 1000);

// Inisialisasi Awal
renderTabs();
renderGrid();
updateBadges();
connectMqtt();
discoverAndPoll();
pollInterval = setInterval(discoverAndPoll, 3500);
