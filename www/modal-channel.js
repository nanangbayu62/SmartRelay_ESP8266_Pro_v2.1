function openChannelModal(ch) {
  runtime.editingChannel = ch;
  const tab = getActiveTab();
  document.getElementById('chModalTitle').textContent = `Edit Channel ${ch + 1} (${getPinLabel(tab.hwMode, ch)})`;
  document.getElementById('editChName').value = tab.names[ch] || `Relay ${ch + 1}`;
  document.getElementById('editChLogic').value = String(tab.pinModes[ch] || 0);
  document.getElementById('editChStartup').value = String((tab.startupModes && tab.startupModes[ch]) || 0);
  renderChannelSchedules();
  document.getElementById('modalChannel').classList.add('open');
}

function saveChannelConfig() {
  const ch = runtime.editingChannel;
  const tab = getActiveTab();
  const newName = document.getElementById('editChName').value.trim() || `Relay ${ch + 1}`;
  const newLogic = Number(document.getElementById('editChLogic').value);
  const newStartup = Number(document.getElementById('editChStartup').value);

  tab.names[ch] = newName;
  tab.pinModes[ch] = newLogic;
  tab.startupModes[ch] = newStartup;
  saveAppState();
  renderGrid();

  sendCommand(
    { cmd: 'pinmode', ch, mode: newLogic, startup: newStartup, name: newName },
    `/pinmode?ch=${ch}&mode=${newLogic}&startup=${newStartup}&name=${encodeURIComponent(newName)}`
  );
  showToast(`Channel ${ch + 1} diperbarui`);
  closeModal('modalChannel');
}

function triggerTimer(type) {
  if (!runtime.devOnline) {
    return showToast('Perangkat offline, tidak dapat menjalankan timer');
  }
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
