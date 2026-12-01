/**
 * Project Management & Linked Memo Follow-up Tracker UI
 */

window.SidiaThreadsUI = (function () {
  'use strict';

  const { $, escHtml, apiJson } = window.SidiaAPI;
  let cachedThreads = [];
  let activeFilter = 'ALL';

  const STATUS_LABELS = {
    OPEN: 'Baru',
    IN_PROGRESS: 'Tindak Lanjut',
    WAITING_REPLY: 'Menunggu Balasan',
    DONE: 'Selesai ✓'
  };

  function renderThreads() {
    const grid = $('pm-threads-grid');
    if (!grid) return;

    const list = activeFilter === 'ALL'
      ? cachedThreads
      : cachedThreads.filter(t => t.status === activeFilter);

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
            return `
            <div class="pm-tl-item">
              <span class="pm-rel ${escHtml(d.relation_type)}">${escHtml(d.relation_type)}</span>
              <div>
                <strong>${escHtml(headline.slice(0, 95))}</strong> <span class="t-sub">(${escHtml(d.tanggal || '-')})</span><br>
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

    loadThreads();
  }

  return { init, loadThreads };
})();
