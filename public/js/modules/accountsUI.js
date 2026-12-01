/**
 * Multi-Account Manager, Doc-Types Multiselect & Per-Account Session UI
 */

window.SidiaAccountsUI = (function () {
  'use strict';

  const { $, DOC_TYPE_DEFINITIONS, escHtml, apiJson } = window.SidiaAPI;
  let cachedAccounts = [];
  let selectedDocCodes = new Set();
  let docTypesFilterQuery = '';
  let onStatusRefresh = () => {};

  function renderDocTypes() {
    const tagsEl = $('sm-selected-tags');
    const countEl = $('sm-count-badge');
    const listEl = $('sm-options-list');
    const selectedArr = Array.from(selectedDocCodes);

    if ($('cfg-types')) $('cfg-types').value = selectedArr.join(',');
    if (countEl) countEl.textContent = `${selectedArr.length} dipilih`;

    if (tagsEl) {
      tagsEl.innerHTML = selectedArr.length === 0
        ? '<span class="sm-placeholder">Semua jenis dokumen (tidak difilter)</span>'
        : selectedArr.map(code => {
            const def = DOC_TYPE_DEFINITIONS.find(d => d.code === code);
            const lbl = def ? def.label : code;
            return `<span class="sm-tag" data-code="${code}">${escHtml(lbl)} <strong>${escHtml(code)}</strong><button type="button" class="sm-tag-remove" data-remove="${code}">&times;</button></span>`;
          }).join('');
    }

    if (listEl) {
      const q = docTypesFilterQuery.trim().toLowerCase();
      const filtered = DOC_TYPE_DEFINITIONS.filter(d => !q || d.label.toLowerCase().includes(q) || d.code.toLowerCase().includes(q));
      listEl.innerHTML = filtered.length === 0
        ? '<div class="sm-empty">Tidak ada jenis dokumen yang cocok</div>'
        : filtered.map(item => {
            const checked = selectedDocCodes.has(item.code);
            return `<div class="sm-option ${checked ? 'selected' : ''}" data-code="${item.code}">
              <div class="sm-option-left">
                <input type="checkbox" class="sm-option-checkbox" ${checked ? 'checked' : ''}>
                <span class="sm-option-label">${item.label}</span>
              </div>
              <span class="sm-option-code">${item.code}</span>
            </div>`;
          }).join('');
    }
  }

  function setDocTypesSelection(codesStr) {
    selectedDocCodes.clear();
    if (codesStr) codesStr.split(',').map(s => s.trim()).filter(Boolean).forEach(c => selectedDocCodes.add(c));
    renderDocTypes();
  }

  function initDocTypesSelect() {
    const container = $('doc-types-multiselect');
    const trigger = $('sm-trigger');
    if (!container || !trigger) return;

    trigger.addEventListener('click', (e) => {
      if (e.target.closest('.sm-tag-remove')) return;
      if (container.classList.toggle('open') && $('sm-search')) $('sm-search').focus();
    });
    document.addEventListener('click', (e) => { if (!container.contains(e.target)) container.classList.remove('open'); });
    if ($('sm-selected-tags')) {
      $('sm-selected-tags').addEventListener('click', (e) => {
        const rm = e.target.closest('.sm-tag-remove');
        if (rm) { e.stopPropagation(); selectedDocCodes.delete(rm.getAttribute('data-remove')); renderDocTypes(); }
      });
    }
    if ($('sm-search')) $('sm-search').addEventListener('input', (e) => { docTypesFilterQuery = e.target.value; renderDocTypes(); });
    if ($('sm-btn-add-all')) $('sm-btn-add-all').addEventListener('click', (e) => { e.stopPropagation(); DOC_TYPE_DEFINITIONS.forEach(d => selectedDocCodes.add(d.code)); renderDocTypes(); });
    if ($('sm-btn-clear-all')) $('sm-btn-clear-all').addEventListener('click', (e) => { e.stopPropagation(); selectedDocCodes.clear(); renderDocTypes(); });
    if ($('sm-options-list')) {
      $('sm-options-list').addEventListener('click', (e) => {
        const opt = e.target.closest('.sm-option');
        if (!opt) return;
        const code = opt.getAttribute('data-code');
        if (selectedDocCodes.has(code)) selectedDocCodes.delete(code);
        else selectedDocCodes.add(code);
        renderDocTypes();
      });
    }
    renderDocTypes();
  }

  function renderAccounts() {
    const wrap = $('accounts-list');
    if (!wrap) return;
    if (cachedAccounts.length === 0) {
      wrap.innerHTML = '<div class="v2-empty">Belum ada akun SIDIA. Klik <strong>+ Tambah Akun Baru</strong>.</div>';
      return;
    }
    wrap.innerHTML = cachedAccounts.map(acc => {
      const state = acc.liveState || acc.status || 'IDLE';
      const isRunning = state === 'RUNNING' || state === 'QUEUED';
      const stateClass = state === 'RUNNING' ? 'running' : (state === 'QUEUED' ? 'queued' : (state === 'ERROR' ? 'error' : (state === 'DONE' ? 'done' : 'idle')));
      return `
        <div class="acc-card ${acc.enabled ? '' : 'acc-disabled'}" data-id="${escHtml(acc.id)}">
          <div class="acc-top">
            <div>
              <div class="acc-label">${escHtml(acc.label)}</div>
              <div class="acc-user">${escHtml(acc.username)} ${acc.hasSession ? '<span class="acc-pill ok">Sesi ✓</span>' : '<span class="acc-pill warn">Form Login</span>'}</div>
            </div>
            <span class="acc-state ${stateClass}">${escHtml(state)}</span>
          </div>
          <div class="acc-meta">
            <span>Filter: <b>${escHtml(acc.document_types || 'Semua')}</b></span>
            <span>PDF Sandi: <b>${acc.hasPdfPassword ? 'Khusus' : 'Sama Login'}</b></span>
          </div>
          ${acc.last_error ? `<div class="acc-err">⚠ ${escHtml(acc.last_error)}</div>` : ''}
          <div class="acc-actions">
            <label class="acc-toggle"><input type="checkbox" class="acc-enable-chk" data-id="${escHtml(acc.id)}" ${acc.enabled ? 'checked' : ''}><span>Aktif</span></label>
            <div class="acc-btns">
              ${isRunning
                ? `<button type="button" class="btn-sm btn-danger-sm" data-act="stop" data-id="${escHtml(acc.id)}">⏹ Stop</button>`
                : `<button type="button" class="btn-sm btn-sm-primary" data-act="run" data-id="${escHtml(acc.id)}">▶ Run</button>`}
              <button type="button" class="btn-sm btn-sm-ghost" data-act="session" data-id="${escHtml(acc.id)}">💉 Sesi</button>
              <button type="button" class="btn-sm btn-sm-ghost" data-act="edit" data-id="${escHtml(acc.id)}">✏ Edit</button>
              <button type="button" class="btn-sm btn-sm-ghost" data-act="delete" data-id="${escHtml(acc.id)}">🗑</button>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  async function loadAccounts() {
    try {
      const data = await apiJson('/api/accounts');
      cachedAccounts = data.accounts || [];
      renderAccounts();
    } catch {}
  }

  function openAccountForm(acc = null) {
    $('account-form-wrap').style.display = 'block';
    $('account-session-wrap').style.display = 'none';
    $('acc-save-msg').textContent = '';
    $('acc-form-title').textContent = acc ? `Edit Akun: ${acc.username}` : 'Tambah Akun SIDIA Baru';
    $('acc-id').value = acc ? acc.id : '';
    $('acc-label').value = acc ? (acc.label || '') : '';
    $('acc-username').value = acc ? (acc.username || '') : '';
    $('acc-password').value = '';
    $('acc-pdf-password').value = '';
    $('acc-feedback').value = acc ? (acc.feedback_message || '') : 'dipedomani dan dilaksanakan';
    $('acc-skip').value = acc ? (acc.skip_submenus || '') : '';
    $('acc-enabled').checked = acc ? !!acc.enabled : true;
    setDocTypesSelection(acc ? (acc.document_types || '') : 'NKH0015,NKH0002,NKH0001,NKH0016,NKH0017');
  }

  function openSessionBox(acc) {
    $('account-form-wrap').style.display = 'none';
    $('account-session-wrap').style.display = 'block';
    $('session-target-id').value = acc.id;
    $('session-target-name').textContent = `${acc.label} (${acc.username})`;
    $('session-payload').value = '';
    $('session-feedback').textContent = '';
  }

  function init(statusCallback) {
    if (statusCallback) onStatusRefresh = statusCallback;
    initDocTypesSelect();

    if ($('btn-save-parallel')) {
      $('btn-save-parallel').onclick = async () => {
        const val = parseInt($('cfg-max-concurrent').value, 10) || 2;
        const res = await apiJson('/api/v2/settings', 'POST', { max_concurrent_accounts: String(Math.max(1, Math.min(10, val))) });
        $('parallel-save-msg').textContent = res.ok ? '✓ Limit paralel disimpan' : '✗ Gagal';
        setTimeout(() => { $('parallel-save-msg').textContent = ''; }, 3000);
        onStatusRefresh();
      };
    }
    if ($('btn-open-add-account')) $('btn-open-add-account').onclick = () => openAccountForm(null);
    if ($('btn-cancel-account')) $('btn-cancel-account').onclick = () => { $('account-form-wrap').style.display = 'none'; };
    if ($('btn-close-session-box')) $('btn-close-session-box').onclick = () => { $('account-session-wrap').style.display = 'none'; };

    if ($('accounts-list')) {
      $('accounts-list').addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-act]');
        if (!btn) return;
        const act = btn.getAttribute('data-act');
        const id = btn.getAttribute('data-id');
        const acc = cachedAccounts.find(a => a.id === id);
        if (!acc) return;

        if (act === 'run') {
          const res = await apiJson(`/api/accounts/${encodeURIComponent(id)}/run`, 'POST', { headless: $('headless') ? $('headless').checked : true });
          if (!res.ok && res.message) alert(res.message);
          onStatusRefresh(); loadAccounts();
        } else if (act === 'stop') {
          await apiJson(`/api/accounts/${encodeURIComponent(id)}/stop`, 'POST', {});
          onStatusRefresh(); loadAccounts();
        } else if (act === 'edit') openAccountForm(acc);
        else if (act === 'session') openSessionBox(acc);
        else if (act === 'delete' && confirm(`Hapus akun ${acc.username}?`)) {
          await apiJson(`/api/accounts/${encodeURIComponent(id)}`, 'DELETE');
          loadAccounts();
        }
      });

      $('accounts-list').addEventListener('change', async (e) => {
        const chk = e.target.closest('.acc-enable-chk');
        if (!chk) return;
        await apiJson(`/api/accounts/${encodeURIComponent(chk.getAttribute('data-id'))}`, 'PUT', { enabled: chk.checked });
        loadAccounts();
      });
    }

    if ($('form-account')) {
      $('form-account').onsubmit = async (e) => {
        e.preventDefault();
        const id = $('acc-id').value.trim();
        const payload = {
          label: $('acc-label').value.trim(),
          username: $('acc-username').value.trim(),
          password: $('acc-password').value,
          pdf_password: $('acc-pdf-password').value,
          feedback_message: $('acc-feedback').value.trim(),
          skip_submenus: $('acc-skip').value.trim(),
          document_types: $('cfg-types').value,
          enabled: $('acc-enabled').checked
        };
        const res = id
          ? await apiJson(`/api/accounts/${encodeURIComponent(id)}`, 'PUT', payload)
          : await apiJson('/api/accounts', 'POST', payload);
        if (res.ok) {
          $('acc-save-msg').textContent = '✓ Akun tersimpan';
          $('account-form-wrap').style.display = 'none';
          loadAccounts();
        } else {
          $('acc-save-msg').textContent = '✗ ' + (res.message || 'Gagal menyimpan');
        }
      };
    }

    if ($('btn-copy-snippet')) {
      $('btn-copy-snippet').onclick = async () => {
        try {
          await navigator.clipboard.writeText($('snippet-extract').textContent);
          $('btn-copy-snippet').textContent = '✓ Disalin';
          setTimeout(() => { $('btn-copy-snippet').textContent = '📋 Salin'; }, 2000);
        } catch {}
      };
    }
    if ($('btn-inject-session')) {
      $('btn-inject-session').onclick = async () => {
        const id = $('session-target-id').value;
        const raw = $('session-payload').value.trim();
        if (!id || !raw) return;
        const res = await apiJson(`/api/accounts/${encodeURIComponent(id)}/session`, 'POST', { session: raw });
        $('session-feedback').textContent = res.ok ? `✓ ${res.message}` : `✗ ${res.message}`;
        if (res.ok) { $('session-payload').value = ''; loadAccounts(); }
      };
    }
    if ($('btn-clear-session')) {
      $('btn-clear-session').onclick = async () => {
        const id = $('session-target-id').value;
        if (!id) return;
        const res = await apiJson(`/api/accounts/${encodeURIComponent(id)}/session`, 'DELETE');
        $('session-feedback').textContent = res.ok ? '✓ Sesi akun dihapus' : '✗ Gagal';
        loadAccounts();
      };
    }

    loadAccounts();
  }

  return { init, loadAccounts };
})();
