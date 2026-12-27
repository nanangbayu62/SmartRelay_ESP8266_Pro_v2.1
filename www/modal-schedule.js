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
