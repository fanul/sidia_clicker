/**
 * Project Management & Linked Memo Follow-up Tracker UI
 */

window.SidiaThreadsUI = (function () {
  'use strict';

  const { $, escHtml, apiJson } = window.SidiaAPI;
  function getLocalIsoDate(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  let cachedThreads = [];
  let activeFilter = 'ALL';
  let selectedUser = 'MOHAMMAD AFWANUL HAKIM';
  let selectedDate = getLocalIsoDate(0); // 'YYYY-MM-DD' or 'ALL'
  let cachedSchedule = null;
  let cachedUsers = [];

  const STATUS_LABELS = {
    OPEN: 'Baru',
    IN_PROGRESS: 'Tindak Lanjut',
    WAITING_REPLY: 'Menunggu Balasan',
    DONE: 'Selesai ✓'
  };

  function renderThreads() {
    const grid = $('pm-threads-grid');
    if (!grid) return;

    let list = activeFilter === 'ALL'
      ? cachedThreads
      : cachedThreads.filter(t => t.status === activeFilter);
    if (selectedUser !== 'ALL') {
      list = list.filter(t => {
        const hay = `${t.pic || ''} ${t.title || ''} ${t.action_notes || ''}`.toUpperCase();
        return hay.includes(selectedUser) || selectedUser.split(' ').some(w => w.length >= 5 && hay.includes(w));
      });
    }

    if (list.length === 0) {
      grid.innerHTML = '<div class="v2-empty">Belum ada proyek/rangkaian memo pada filter ini. Klik <strong>🔗 Auto-Link Memo</strong> atau <strong>+ Buat Proyek</strong>.</div>';
      return;
    }

    grid.innerHTML = list.map(t => {
      const cls = t.status === 'DONE' ? 'is-done' : (t.status === 'IN_PROGRESS' ? 'is-progress' : (t.status === 'WAITING_REPLY' ? 'is-wait' : 'is-open'));
      const docsHtml = (t.documents || []).length > 0
        ? t.documents.map(d => {
            const disp = d.disposisi || {};
            const headline = d.nomor_naskah
              ? `${d.nomor_naskah}${d.perihal ? ` — ${d.perihal}` : ''}`
              : (d.perihal || (disp.pesan ? `Disposisi: ${disp.pesan}` : (d.menu || 'Naskah Masuk')));
            const subline = disp.dari
              ? `Dari: ${disp.dari}${disp.kepada ? ` → ${disp.kepada}` : ''}`
              : (d.pengirim ? `Pengirim: ${d.pengirim}` : (d.has_pdf ? 'Full PDF tersimpan' : 'Telemetri disposisi'));
            const docRefId = d.doc_id || d.id || '';
            const titleHtml = (d.has_pdf && docRefId)
              ? `<button type="button" class="pm-pdf-link" data-pdf-doc-id="${escHtml(docRefId)}" data-pdf-title="${escHtml(d.nomor_naskah || headline.slice(0, 60))}" title="Klik untuk preview Clean PDF">📄 ${escHtml(headline.slice(0, 95))}</button>`
              : `<strong>${escHtml(headline.slice(0, 95))}</strong>`;
            return `
            <div class="pm-tl-item">
              <span class="pm-rel ${escHtml(d.relation_type)}">${escHtml(d.relation_type)}</span>
              <div>
                ${titleHtml} <span class="t-sub">(${escHtml(d.tanggal || '-')})</span><br>
                <span class="t-sub">${escHtml(subline.slice(0, 85))}</span>
              </div>
            </div>`;
          }).join('')
        : '<div class="t-sub">Belum ada memo terhubung</div>';

      return `
        <div class="pm-card ${cls}" data-thread-id="${escHtml(t.id)}">
          <div class="pm-head">
            <div class="pm-title">${escHtml(t.title)}</div>
            <span class="pm-prio ${escHtml(t.priority)}">${escHtml(t.priority)}</span>
          </div>
          <div class="pm-meta">
            <span>PIC: <b>${escHtml(t.pic || '-')}</b></span>
            ${t.due_date ? `<span>Target: <b>${escHtml(t.due_date)}</b></span>` : ''}
            <span>Memo Terkait: <b>${t.doc_count || 0}</b></span>
          </div>
          <div class="pm-timeline">
            <div class="pm-tl-title">🔗 Rangkaian Memo Saling Berkaitan / Berbalasan</div>
            ${docsHtml}
          </div>
          ${t.ai_conclusion ? `<div class="pm-ai-box"><strong>🤖 Analisis AI:</strong> ${escHtml(t.ai_conclusion)}</div>` : ''}
          <div class="pm-notes-row">
            <input type="text" class="pm-note-input" data-id="${escHtml(t.id)}" value="${escHtml(t.action_notes || '')}" placeholder="Catatan tindak lanjut...">
            <button type="button" class="btn-sm btn-sm-ghost" data-pm-act="save-note" data-id="${escHtml(t.id)}">💾</button>
          </div>
          <div class="pm-footer">
            <select class="pm-status-sel" data-pm-status="${escHtml(t.id)}">
              ${Object.entries(STATUS_LABELS).map(([k, v]) => `<option value="${k}" ${t.status === k ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
            <div class="acc-btns">
              ${t.status !== 'DONE' ? `<button type="button" class="btn-sm btn-sm-primary" data-pm-act="mark-done" data-id="${escHtml(t.id)}">✓ Selesai</button>` : ''}
              <button type="button" class="btn-sm btn-sm-ghost" data-pm-act="analyze" data-id="${escHtml(t.id)}">🤖 Analisis AI</button>
              <button type="button" class="btn-sm btn-sm-ghost" data-pm-act="delete" data-id="${escHtml(t.id)}">🗑</button>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  async function loadThreads() {
    try {
      const res = await apiJson('/api/threads');
      if (!res.ok) return;
      cachedThreads = res.threads || [];
      const c = res.counts || {};
      if ($('pm-kpi-open')) $('pm-kpi-open').textContent = c.OPEN || 0;
      if ($('pm-kpi-progress')) $('pm-kpi-progress').textContent = c.IN_PROGRESS || 0;
      if ($('pm-kpi-wait')) $('pm-kpi-wait').textContent = c.WAITING_REPLY || 0;
      if ($('pm-kpi-done')) $('pm-kpi-done').textContent = c.DONE || 0;
      renderThreads();
    } catch {}
  }

  function renderUserWorkloadStrip(users = []) {
    cachedUsers = Array.isArray(users) ? users : [];
    const strip = $('pm-workload-strip');
    if (strip) {
      const allActive = cachedUsers.reduce((s, u) => s + (u.activeTasks || 0), 0);
      const cards = [
        `<button type="button" class="pm-user-card ${selectedUser === 'ALL' ? 'active' : ''}" data-pick-user="ALL">
          <div class="pm-uc-top"><strong>👥 Semua User</strong><span class="pm-busy-pill level-medium">${cachedUsers.length} org</span></div>
          <div class="pm-uc-meta">${allActive} tugas aktif total</div>
        </button>`
      ];
      for (const u of cachedUsers.slice(0, 8)) {
        const isSel = selectedUser === u.id;
        const cap = u.capacityHours || 8;
        const hrsText = selectedDate === 'ALL'
          ? `Puncak ${u.peakDayHours || 0}/${cap}j (${u.loadPct}%) • Total ${u.estHours}j`
          : `${u.estHours}/${cap} jam (${u.loadPct}%) • Sisa ${u.remainingHours ?? Math.max(0, cap - u.estHours)}j`;
        cards.push(`
          <button type="button" class="pm-user-card ${isSel ? 'active' : ''}" data-pick-user="${escHtml(u.id)}">
            <div class="pm-uc-top">
              <strong>${escHtml(u.name)}</strong>
              <span class="pm-busy-pill level-${escHtml(u.busyLevel)}">${escHtml(u.busyStatus)}</span>
            </div>
            <div class="pm-uc-meta">${hrsText} • ${u.activeTasks} tugas</div>
            <div class="pm-uc-bar"><div class="pm-uc-fill level-${escHtml(u.busyLevel)}" style="width:${u.loadPct}%"></div></div>
          </button>`);
      }
      strip.innerHTML = cards.join('');
    }
    renderUserDropdown($('pm-user-search') ? $('pm-user-search').value : '', false);
  }

  function renderUserDropdown(query = '', show = true) {
    const dd = $('pm-user-dropdown');
    if (!dd) return;
    if (!show) { dd.style.display = 'none'; return; }
    const q = String(query || '').trim().toLowerCase();
    const filtered = cachedUsers.filter(u => !q || u.name.toLowerCase().includes(q) || u.busyStatus.toLowerCase().includes(q));
    dd.innerHTML = `
      <div class="pm-dd-item ${selectedUser === 'ALL' ? 'active' : ''}" data-pick-user="ALL">
        <span>👥 <strong>Semua User (All Users)</strong></span>
        <span class="pm-busy-pill level-medium">${cachedUsers.length} user</span>
      </div>
      ${filtered.map(u => `
        <div class="pm-dd-item ${selectedUser === u.id ? 'active' : ''}" data-pick-user="${escHtml(u.id)}">
          <span>👤 ${escHtml(u.name)} <small style="opacity:0.7;">(${u.activeTasks} tugas · ${u.estHours}j)</small></span>
          <span class="pm-busy-pill level-${escHtml(u.busyLevel)}">${escHtml(u.busyStatus)}</span>
        </div>
      `).join('')}
    `;
    dd.style.display = 'block';
  }

  function selectUserFilter(userId) {
    selectedUser = userId || 'ALL';
    if ($('pm-user-search')) {
      const found = cachedUsers.find(u => u.id === selectedUser);
      $('pm-user-search').value = selectedUser === 'ALL' ? 'Semua User (All Users)' : (found ? found.name : selectedUser);
    }
    renderUserWorkloadStrip(cachedUsers);
    renderPersonalSchedule(cachedSchedule);
    renderThreads();
  }

  function renderPersonalSchedule(sched) {
    cachedSchedule = sched;
    const wrap = $('pm-ai-planner');
    const grid = $('pm-planner-timeline');
    if (!wrap || !grid) return;
    if (!sched || !Array.isArray(sched.tasks) || sched.tasks.length === 0) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = 'block';
    const userObj = cachedUsers.find(u => u.id === selectedUser);
    const filteredTasks = selectedUser === 'ALL'
      ? sched.tasks
      : sched.tasks.filter(t => String(t.owner_user || '').toUpperCase().includes(selectedUser) || selectedUser.includes(String(t.owner_user || '').toUpperCase()));

    if ($('pm-planner-heading')) {
      $('pm-planner-heading').textContent = selectedUser === 'ALL'
        ? '📅 Jadwal & Rekomendasi Kerja Ideal — Semua User'
        : `📅 Jadwal & Rekomendasi Kerja Ideal — ${userObj ? userObj.name : selectedUser}`;
    }
    if ($('pm-planner-summary')) $('pm-planner-summary').textContent = sched.ringkasan_eksekutif || '';
    if ($('pm-planner-meta')) {
      const doneCnt = filteredTasks.filter(t => t.done).length;
      $('pm-planner-meta').textContent = `${doneCnt}/${filteredTasks.length} tugas · ${sched.model || 'AI'}`;
    }

    if (filteredTasks.length === 0) {
      grid.innerHTML = `<div class="v2-empty" style="grid-column:1 / -1;padding:16px;">Tidak ada tugas terjadwal untuk user ini. Pilih <strong>Semua User</strong> atau klik <strong>✨ Rekomendasi &amp; Jadwal AI</strong>.</div>`;
      return;
    }

    const byDate = new Map();
    const sortedTasks = [...filteredTasks].sort((a, b) => String(a.tanggal || '').localeCompare(String(b.tanggal || '')));
    for (const t of sortedTasks) {
      const k = `${t.tanggal || '-'}|${t.hari_label || ''}`;
      if (!byDate.has(k)) byDate.set(k, { tanggal: t.tanggal || '-', hari: t.hari_label || '', items: [] });
      byDate.get(k).items.push(t);
    }

    grid.innerHTML = Array.from(byDate.values()).map(day => {
      const isSelectedDay = selectedDate !== 'ALL' && day.tanggal === selectedDate;
      return `
      <div class="pm-day-col" style="${isSelectedDay ? 'border-color:var(--v2-accent);box-shadow:0 0 0 2px var(--v2-accent-soft);' : ''}">
        <div class="pm-day-head">
          <strong>${escHtml(day.hari || day.tanggal)}${isSelectedDay ? ' ★' : ''}</strong>
          <span>${escHtml(day.tanggal)}</span>
        </div>
        <div class="pm-day-list">
          ${day.items.map(t => `
            <div class="pm-task-item prio-${escHtml((t.prioritas || 'MEDIUM').toLowerCase())} ${t.done ? 'is-done' : ''}">
              <label class="pm-task-top">
                <input type="checkbox" class="pm-sched-chk" data-sched-id="${escHtml(t.id)}" ${t.done ? 'checked' : ''}>
                <span class="pm-task-title">${escHtml(t.judul)}</span>
                <span class="pm-prio-badge">${escHtml(t.prioritas)}</span>
              </label>
              <div class="pm-task-action">${escHtml(t.rekomendasi_aksi)}</div>
              <div class="pm-task-chips">
                <span class="pm-pic-chip">🤝 ${escHtml(t.koordinasi_dengan)}</span>
                ${(t.doc_id && t.has_pdf)
                  ? `<button type="button" class="pm-doc-chip pm-pdf-link" data-pdf-doc-id="${escHtml(t.doc_id)}" data-pdf-title="${escHtml(t.nomor_naskah)}" title="Klik untuk preview Clean PDF">📄 ${escHtml(t.nomor_naskah)}</button>`
                  : `<span class="pm-doc-chip">📄 ${escHtml(t.nomor_naskah)}</span>`}
                <span class="pm-est-chip">⏱ ${escHtml(t.estimasi)}</span>
                ${selectedUser === 'ALL' && t.owner_user ? `<span class="pm-owner-chip">👤 ${escHtml(t.owner_user)}</span>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      </div>`;
    }).join('');
  }

  async function loadPersonalSchedule() {
    try {
      const q = selectedDate && selectedDate !== 'ALL' ? `?date=${encodeURIComponent(selectedDate)}` : '';
      const res = await apiJson(`/api/threads/ai-schedule${q}`);
      if (res.ok) {
        if (Array.isArray(res.users)) renderUserWorkloadStrip(res.users);
        if (res.schedule) renderPersonalSchedule(res.schedule);
      }
    } catch {}
  }

  function init() {
    document.querySelectorAll('[data-pm-filter]').forEach(el => {
      el.addEventListener('click', () => {
        activeFilter = el.getAttribute('data-pm-filter') || 'ALL';
        if ($('pm-filter-select')) $('pm-filter-select').value = activeFilter;
        renderThreads();
      });
    });

    if ($('pm-filter-select')) {
      $('pm-filter-select').onchange = (e) => {
        activeFilter = e.target.value;
        renderThreads();
      };
    }

    if ($('btn-auto-link-memos')) {
      $('btn-auto-link-memos').onclick = async () => {
        const msg = $('pm-msg');
        if (msg) msg.textContent = '⏳ Mendeteksi relasi antar memo...';
        const res = await apiJson('/api/threads/auto-link', 'POST', {});
        if (msg) msg.textContent = res.ok ? `✓ ${res.processed} dok dipindai (${res.linked} terhubung, ${res.created} thread baru)` : `✗ ${res.message}`;
        loadThreads();
      };
    }

    if ($('btn-open-new-thread')) {
      $('btn-open-new-thread').onclick = () => {
        const box = $('pm-new-form-wrap');
        if (box) box.style.display = box.style.display === 'none' ? 'block' : 'none';
      };
    }

    if ($('form-new-thread')) {
      $('form-new-thread').onsubmit = async (e) => {
        e.preventDefault();
        const res = await apiJson('/api/threads', 'POST', {
          title: $('pm-new-title').value.trim(),
          priority: $('pm-new-prio').value,
          pic: $('pm-new-pic').value.trim(),
          due_date: $('pm-new-due').value,
          action_notes: $('pm-new-notes').value.trim()
        });
        if (res.ok) {
          $('form-new-thread').reset();
          $('pm-new-form-wrap').style.display = 'none';
          loadThreads();
        }
      };
    }

    const grid = $('pm-threads-grid');
    if (grid) {
      grid.addEventListener('change', async (e) => {
        const sel = e.target.closest('select[data-pm-status]');
        if (!sel) return;
        await apiJson(`/api/threads/${encodeURIComponent(sel.getAttribute('data-pm-status'))}`, 'PUT', { status: sel.value });
        loadThreads();
      });

      grid.addEventListener('click', async (e) => {
        const pdfBtn = e.target.closest('.pm-pdf-link');
        if (pdfBtn && window.SidiaExplorerUI && window.SidiaExplorerUI.openPdfPreview) {
          window.SidiaExplorerUI.openPdfPreview(pdfBtn.getAttribute('data-pdf-doc-id'), pdfBtn.getAttribute('data-pdf-title'));
          return;
        }
        const btn = e.target.closest('button[data-pm-act]');
        if (!btn) return;
        const act = btn.getAttribute('data-pm-act');
        const id = btn.getAttribute('data-id');

        if (act === 'mark-done') {
          await apiJson(`/api/threads/${encodeURIComponent(id)}`, 'PUT', { status: 'DONE' });
          loadThreads();
        } else if (act === 'save-note') {
          const inp = grid.querySelector(`.pm-note-input[data-id="${CSS.escape(id)}"]`);
          await apiJson(`/api/threads/${encodeURIComponent(id)}`, 'PUT', { action_notes: inp ? inp.value : '' });
          if ($('pm-msg')) $('pm-msg').textContent = '✓ Catatan tindak lanjut disimpan';
          loadThreads();
        } else if (act === 'analyze') {
          btn.disabled = true;
          btn.textContent = '⏳ AI...';
          const res = await apiJson(`/api/threads/${encodeURIComponent(id)}/analyze`, 'POST', {});
          if (!res.ok && res.message) alert('Analisis AI gagal: ' + res.message);
          loadThreads();
        } else if (act === 'delete' && confirm('Hapus thread tindak lanjut ini?')) {
          await apiJson(`/api/threads/${encodeURIComponent(id)}`, 'DELETE');
          loadThreads();
        }
      });
    }

    if ($('pm-user-search')) {
      $('pm-user-search').onfocus = () => renderUserDropdown('', true);
      $('pm-user-search').oninput = (e) => renderUserDropdown(e.target.value, true);
      document.addEventListener('click', (e) => {
        if (!e.target.closest('#pm-user-combo')) renderUserDropdown('', false);
      });
    }
    if ($('pm-user-all-btn')) $('pm-user-all-btn').onclick = () => selectUserFilter('ALL');
    const dateInput = $('pm-workload-date');
    const applyDate = (dVal) => {
      selectedDate = dVal || 'ALL';
      if (dateInput) dateInput.value = selectedDate === 'ALL' ? '' : selectedDate;
      loadPersonalSchedule();
    };
    if (dateInput) {
      dateInput.value = selectedDate === 'ALL' ? '' : selectedDate;
      dateInput.onchange = (e) => applyDate(e.target.value || 'ALL');
    }
    if ($('pm-date-today')) $('pm-date-today').onclick = () => applyDate(getLocalIsoDate(0));
    if ($('pm-date-tomorrow')) $('pm-date-tomorrow').onclick = () => applyDate(getLocalIsoDate(1));
    if ($('pm-date-all')) $('pm-date-all').onclick = () => applyDate('ALL');
    if ($('pm-user-dropdown')) {
      $('pm-user-dropdown').addEventListener('click', (e) => {
        const item = e.target.closest('[data-pick-user]');
        if (item) selectUserFilter(item.getAttribute('data-pick-user'));
      });
    }
    if ($('pm-workload-strip')) {
      $('pm-workload-strip').addEventListener('click', (e) => {
        const card = e.target.closest('[data-pick-user]');
        if (card) selectUserFilter(card.getAttribute('data-pick-user'));
      });
    }

    if ($('btn-pm-ai-schedule')) {
      $('btn-pm-ai-schedule').onclick = async () => {
        const btn = $('btn-pm-ai-schedule');
        btn.disabled = true;
        btn.textContent = '⏳ Menyusun Jadwal AI...';
        if ($('pm-msg')) $('pm-msg').textContent = '⏳ AI sedang menyusun jadwal ringkas & status kesibukan user...';
        try {
          const res = await apiJson('/api/threads/ai-schedule', 'POST', { userLabel: 'Mohammad Afwanul Hakim' });
          if (res.ok && res.schedule) {
            if (Array.isArray(res.users)) renderUserWorkloadStrip(res.users);
            renderPersonalSchedule(res.schedule);
            if ($('pm-msg')) $('pm-msg').textContent = `✓ Jadwal AI ringkas diperbarui (${res.schedule.tasks.length} tugas relevan)`;
          } else if ($('pm-msg')) {
            $('pm-msg').textContent = `✗ Gagal: ${res.message || 'error'}`;
          }
        } catch (err) {
          if ($('pm-msg')) $('pm-msg').textContent = `✗ Error: ${err.message}`;
        } finally {
          btn.disabled = false;
          btn.textContent = '✨ Rekomendasi & Jadwal AI';
        }
      };
    }

    if ($('btn-pm-planner-toggle')) {
      $('btn-pm-planner-toggle').onclick = () => {
        const tl = $('pm-planner-timeline');
        if (!tl) return;
        const hidden = tl.style.display === 'none';
        tl.style.display = hidden ? 'grid' : 'none';
        $('btn-pm-planner-toggle').textContent = hidden ? '▾ Lipat' : '▸ Buka';
      };
    }

    if ($('pm-planner-timeline')) {
      $('pm-planner-timeline').addEventListener('click', (e) => {
        const pdfBtn = e.target.closest('.pm-pdf-link');
        if (pdfBtn && window.SidiaExplorerUI && window.SidiaExplorerUI.openPdfPreview) {
          window.SidiaExplorerUI.openPdfPreview(pdfBtn.getAttribute('data-pdf-doc-id'), pdfBtn.getAttribute('data-pdf-title'));
        }
      });
      $('pm-planner-timeline').addEventListener('change', async (e) => {
        const chk = e.target.closest('.pm-sched-chk');
        if (!chk) return;
        const res = await apiJson(`/api/threads/ai-schedule/${encodeURIComponent(chk.getAttribute('data-sched-id'))}`, 'PATCH', { done: chk.checked, date: selectedDate });
        if (res.ok) {
          if (Array.isArray(res.users)) renderUserWorkloadStrip(res.users);
          if (res.schedule) renderPersonalSchedule(res.schedule);
        }
      });
    }

    loadThreads();
    loadPersonalSchedule();
  }

  return { init, loadThreads, loadPersonalSchedule };
})();
