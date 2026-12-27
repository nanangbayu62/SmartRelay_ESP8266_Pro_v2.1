let mqttClient = null;
let pollInterval = null;
let currentSubTopic = '';

async function probeLocalEndpoint(baseUrl) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), 1200);
  try {
    const res = await fetch(`${baseUrl}/status`, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(id);
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    clearTimeout(id);
    return null;
  }
}

async function discoverAndPoll() {
  if (document.hidden) return;

  const tab = getActiveTab();
  const candidates = ['http://192.168.4.1'];
  if (tab.localIp) candidates.push(`http://${tab.localIp}`);
  if (tab.localHost) {
    const cleanHost = tab.localHost.replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (cleanHost && cleanHost !== '192.168.4.1' && cleanHost !== tab.localIp) {
      candidates.push(`http://${cleanHost}`);
    }
  }

  let foundData = null;
  let usedUrl = '';
  for (const url of candidates) {
    const data = await probeLocalEndpoint(url);
    if (data && Array.isArray(data.relays)) {
      foundData = data;
      usedUrl = url;
      break;
    }
  }

  if (foundData) {
    runtime.localBaseUrl = usedUrl;
    runtime.activeRoute = usedUrl.includes('192.168.4.1') ? 'ap' : 'local';
    runtime.devOnline = true;
    applyDevicePayload(foundData);

    if (Date.now() - runtime.lastTimeSyncLocal > 600000) {
      syncTimeFromPhone(false);
    }
  } else {
    runtime.localBaseUrl = '';
    if (runtime.mqttConnected) {
      runtime.activeRoute = 'mqtt';
      runtime.devOnline = runtime.mqttDeviceOnline;
    } else {
      runtime.activeRoute = 'none';
      runtime.devOnline = false;
    }
  }
  updateBadges();
}

function disconnectMqtt() {
  if (mqttClient) {
    try { mqttClient.end(true); } catch (e) {}
    mqttClient = null;
  }
  currentSubTopic = '';
  runtime.mqttConnected = false;
  runtime.mqttDeviceOnline = false;
  if (!runtime.localBaseUrl) runtime.devOnline = false;
  updateBadges();
}

function connectMqtt() {
  if (document.hidden) return;
  disconnectMqtt();

  const { host, wssPort, user, pass } = appState.mqtt;
  if (!host || typeof mqtt === 'undefined') {
    updateBadges();
    return;
  }

  const url = `wss://${host}:${wssPort || 8084}/mqtt`;
  const clientId = 'apk_sr_' + Math.random().toString(16).substring(2, 10);

  try {
    mqttClient = mqtt.connect(url, {
      clientId,
      username: user,
      password: pass,
      clean: true,
      keepalive: 60,
      reconnectPeriod: 4000,
      connectTimeout: 8000
    });

    mqttClient.on('connect', () => {
      runtime.mqttConnected = true;
      subscribeActiveTab();
      updateBadges();
    });

    mqttClient.on('close', () => {
      runtime.mqttConnected = false;
      runtime.mqttDeviceOnline = false;
      if (!runtime.localBaseUrl) runtime.devOnline = false;
      updateBadges();
    });

    mqttClient.on('error', () => {
      runtime.mqttConnected = false;
      runtime.mqttDeviceOnline = false;
      updateBadges();
    });

    mqttClient.on('message', (topic, message) => {
      const tab = getActiveTab();
      const payloadStr = message.toString();

      if (topic === `${tab.topic}/status`) {
        runtime.mqttDeviceOnline = (payloadStr === 'online');
        if (!runtime.localBaseUrl) {
          runtime.devOnline = runtime.mqttDeviceOnline;
          if (runtime.devOnline) runtime.activeRoute = 'mqtt';
          updateBadges();
        }
      } else if (topic === `${tab.topic}/state`) {
        try {
          const data = JSON.parse(payloadStr);
          runtime.mqttDeviceOnline = true;
          runtime.devOnline = true;
          if (!runtime.localBaseUrl) runtime.activeRoute = 'mqtt';
          applyDevicePayload(data);
          updateBadges();
        } catch (e) {}
      } else if (topic === `${tab.topic}/schedules`) {
        try {
          const list = JSON.parse(payloadStr);
          if (Array.isArray(list)) {
            tab.schedules = list;
            saveAppState();
            renderGrid();
            renderGlobalScheduleList();
            renderChannelSchedules();
          }
        } catch (e) {}
      } else if (topic === `${tab.topic}/wifiscan`) {
        try {
          const networks = JSON.parse(payloadStr);
          populateWifiList(networks);
        } catch (e) {}
      }
    });
  } catch (e) {
    disconnectMqtt();
  }
}

function subscribeActiveTab() {
  if (!mqttClient || !mqttClient.connected) return;
  const tab = getActiveTab();

  if (currentSubTopic && currentSubTopic !== tab.topic) {
    mqttClient.unsubscribe([
      `${currentSubTopic}/status`,
      `${currentSubTopic}/state`,
      `${currentSubTopic}/schedules`,
      `${currentSubTopic}/wifiscan`
    ]);
  }

  currentSubTopic = tab.topic;
  runtime.mqttDeviceOnline = false;
  mqttClient.subscribe(`${tab.topic}/status`);
  mqttClient.subscribe(`${tab.topic}/state`);
  mqttClient.subscribe(`${tab.topic}/schedules`);
  mqttClient.subscribe(`${tab.topic}/wifiscan`);

  if (!runtime.localBaseUrl) {
    mqttClient.publish(`${tab.topic}/cmd`, JSON.stringify({ cmd: 'get_state' }));
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    disconnectMqtt();
  } else {
    connectMqtt();
    discoverAndPoll();
  }
});

function applyDevicePayload(data) {
  if (typeof ackTimer !== 'undefined') clearTimeout(ackTimer);
  const tab = getActiveTab();
  let needSave = false;

  if (data.topic && data.topic !== tab.topic &&
      (tab.topic === 'smartrelay/default' || tab.topic.startsWith('smartrelay/auto_'))) {
    tab.topic = data.topic;
    needSave = true;
    subscribeActiveTab();
  }
  if (data.mdns && data.mdns !== tab.localHost &&
      (tab.localHost === 'smartrelay.local' || tab.localHost === '')) {
    tab.localHost = data.mdns;
    needSave = true;
  }
  if (data.ip && data.ip.length > 6 && data.ip !== tab.localIp) {
    tab.localIp = data.ip;
    needSave = true;
  }

  if (Array.isArray(data.relays)) {
    for (let i = 0; i < 16; i++) {
      if (typeof data.relays[i] !== 'undefined') runtime.relays[i] = Number(data.relays[i]);
    }
  }
  if (Array.isArray(data.timers)) {
    for (let i = 0; i < 16; i++) runtime.timers[i] = Number(data.timers[i] || 0);
  }
  if (typeof data.hwmode !== 'undefined' && Number(data.hwmode) !== Number(tab.hwMode)) {
    tab.hwMode = Number(data.hwmode);
    needSave = true;
  }
  if (typeof data.channels !== 'undefined' && Number(data.channels) !== Number(tab.channelCount)) {
    tab.channelCount = Number(data.channels);
    needSave = true;
  }
  if (Array.isArray(data.pinmodes)) {
    for (let i = 0; i < 16; i++) {
      if (typeof data.pinmodes[i] !== 'undefined') tab.pinModes[i] = Number(data.pinmodes[i]);
    }
    needSave = true;
  }
  if (Array.isArray(data.startup)) {
    for (let i = 0; i < 16; i++) {
      if (typeof data.startup[i] !== 'undefined') tab.startupModes[i] = Number(data.startup[i]);
    }
    needSave = true;
  }
  if (Array.isArray(data.names)) {
    for (let i = 0; i < 16; i++) {
      if (data.names[i]) tab.names[i] = data.names[i];
    }
    needSave = true;
  }
  if (typeof data.epoch !== 'undefined') {
    runtime.espEpoch = Number(data.epoch);
    updateEspClockDisplay();
  }
  if (Array.isArray(data.schedules)) {
    tab.schedules = data.schedules;
    needSave = true;
  }

  if (needSave) saveAppState();
  renderGrid();
  if (document.getElementById('modalSchedule').classList.contains('open')) {
    renderGlobalScheduleList();
  }
}

async function sendCommand(payloadObj, httpPath = null) {
  const tab = getActiveTab();

  if (runtime.localBaseUrl && httpPath) {
    try {
      const res = await fetch(`${runtime.localBaseUrl}${httpPath}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && Array.isArray(data.relays)) applyDevicePayload(data);
        return true;
      }
    } catch (e) {}
  }

  if (mqttClient && mqttClient.connected) {
    mqttClient.publish(`${tab.topic}/cmd`, JSON.stringify(payloadObj));
    return true;
  }

  showToast('Perangkat offline (Tersimpan lokal di APK)');
  return false;
}
