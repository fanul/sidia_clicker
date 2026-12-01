/**
 * Real-Telemetry & Vector DB Search Explorer UI
 * Supports Select All, Bulk Delete (with confirmation), Per-Row Delete (DB + Vector + PDF folder),
 * and Centered Popup Modal for Document Detail Inspector.
 */

window.SidiaExplorerUI = (function () {
  'use strict';

  const { $, escHtml, apiJson } = window.SidiaAPI;
  let decisionGridRef = null;
  let selectedDocIds = new Set();
  let currentDocs = [];

  function syncSelectionUI() {
    const count = selectedDocIds.size;
    const bulkBtn = $('btn-exp-bulk-delete');
    if (bulkBtn) {
      bulkBtn.disabled = count === 0;
      bulkBtn.textContent = `🗑 Hapus Terpilih (${count})`;
    }
    const allChecked = currentDocs.length > 0 && currentDocs.every(d => selectedDocIds.has(d.id));
    if ($('exp-select-all')) $('exp-select-all').checked = allChecked;
    if ($('exp-select-all-th')) $('exp-select-all-th').checked = allChecked;
  }

  function setSelectAll(checked) {
    selectedDocIds.clear();
    if (checked) currentDocs.forEach(d => selectedDocIds.add(d.id));
    document.querySelectorAll('.exp-row-chk').forEach(chk => { chk.checked = checked; });
    syncSelectionUI();
  }

  async function refreshFeed() {
    try {
      const feed = await apiJson('/api/telemetry/feed');
      if (decisionGridRef) decisionGridRef.applyTelemetryFeed(feed);

      const s = feed.summary || {};
      if ($('kpi-docs')) $('kpi-docs').textContent = s.total_docs || 0;
      if ($('kpi-pdfs')) $('kpi-pdfs').textContent = s.pdf_docs || 0;
      if ($('kpi-chunks')) $('kpi-chunks').textContent = `${s.total_chunks || 0} (${s.total_vectors || 0} vec)`;
      if ($('kpi-llm')) $('kpi-llm').textContent = s.llm_docs || 0;

      const tbody = $('explorer-tbody');
      if (!tbody) return;
      const docs = feed.documents || [];
      currentDocs = docs;
      // Prune selected IDs that no longer exist
      const validIds = new Set(docs.map(d => d.id));
      for (const id of Array.from(selectedDocIds)) {
        if (!validIds.has(id)) selectedDocIds.delete(id);
      }

      if (docs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;opacity:0.6;">Belum ada data telemetri naskah tersimpan.</td></tr>';
        syncSelectionUI();
        return;
      }
      tbody.innerHTML = docs.map(d => {
        const disp = d.disposisi || {};
        const checked = selectedDocIds.has(d.id) ? 'checked' : '';
        return `<tr>
          <td style="text-align:center;"><input type="checkbox" class="exp-row-chk" data-doc-id="${escHtml(d.id)}" ${checked}></td>
          <td><div class="t-bold">${escHtml(d.nomor_naskah || d.id)}</div><div class="t-sub">${escHtml((d.perihal || d.menu || '-').slice(0, 60))}</div></td>
          <td><div class="t-bold">${escHtml(disp.dari || d.pengirim || '-')} → ${escHtml(disp.kepada || '-')}</div><div class="t-sub">${escHtml((disp.pesan || '').slice(0, 50))}</div></td>
          <td>Detail: <b>${d.detail_disposisi_count}</b> • FB: <b>${d.feedback_others_count}</b> • Lain: <b>${d.disposisi_others_count}</b></td>
          <td>${d.has_pdf ? `<span class="acc-pill ok">PDF ${d.pdf_pages}p (${escHtml(d.pdf_extractor)})</span>` : '<span class="acc-pill">No PDF</span>'} <span class="t-sub">${d.chunk_count}c / ${d.vector_count}v</span></td>
          <td><div class="t-sub">${d.llm_reply ? escHtml(d.llm_reply.slice(0, 65)) : '-'}</div></td>
          <td>
            <div class="acc-btns">
              <button type="button" class="btn-sm btn-sm-ghost btn-inspect-doc" data-doc-id="${escHtml(d.id)}">🔍 Detail</button>
              <button type="button" class="btn-sm btn-danger-sm btn-delete-doc" data-doc-id="${escHtml(d.id)}" title="Hapus dokumen, PDF & vector">🗑</button>
            </div>
          </td>
        </tr>`;
      }).join('');
      syncSelectionUI();
    } catch {}
  }

  async function confirmAndDelete(ids) {
    if (!ids || ids.length === 0) return;
    const msg = ids.length === 1
      ? `Yakin ingin menghapus dokumen "${ids[0]}" beserta file/folder PDF lokal dan seluruh Vector Embedding-nya?`
      : `Yakin ingin menghapus ${ids.length} dokumen terpilih beserta seluruh file/folder PDF lokal dan Vector Embedding-nya?`;
    if (!confirm(msg)) return;

    const res = ids.length === 1
      ? await apiJson(`/api/documents/${encodeURIComponent(ids[0])}`, 'DELETE')
      : await apiJson('/api/documents/bulk-delete', 'POST', { ids });

    if (res.ok) {
      ids.forEach(id => selectedDocIds.delete(id));
      if ($('exp-msg')) {
        $('exp-msg').textContent = `✓ ${res.deleted} dokumen & ${res.filesRemoved} folder PDF berhasil dihapus.`;
        setTimeout(() => { $('exp-msg').textContent = ''; }, 4000);
      }
      refreshFeed();
      if (window.SidiaThreadsUI) window.SidiaThreadsUI.loadThreads();
    } else if (res.message) {
      alert('Gagal menghapus: ' + res.message);
    }
  }

  function closeDetailModal() {
    if ($('doc-detail-modal')) $('doc-detail-modal').style.display = 'none';
  }

  function init(gridInstance) {
    decisionGridRef = gridInstance;

    if ($('exp-select-all')) $('exp-select-all').onchange = (e) => setSelectAll(e.target.checked);
    if ($('exp-select-all-th')) $('exp-select-all-th').onchange = (e) => setSelectAll(e.target.checked);
    if ($('btn-exp-refresh')) $('btn-exp-refresh').onclick = () => refreshFeed();
    if ($('btn-exp-bulk-delete')) {
      $('btn-exp-bulk-delete').onclick = () => confirmAndDelete(Array.from(selectedDocIds));
    }

    if ($('btn-vector-search')) {
      $('btn-vector-search').onclick = async () => {
        const q = $('vector-search-input').value.trim();
        if (!q) return;
        const box = $('vector-search-results');
        box.style.display = 'block';
        box.innerHTML = '<div class="v2-empty">Mencari di Vector DB...</div>';
        const res = await apiJson('/api/vector/search', 'POST', { query: q, limit: 8 });
        if (!res.ok || !res.results || res.results.length === 0) {
          box.innerHTML = '<div class="v2-empty">Tidak ditemukan dokumen yang cocok.</div>';
          return;
        }
        box.innerHTML = `<div class="v2-search-mode">Mode: <b>${escHtml(res.mode)}</b> (${res.results.length} hasil)</div>` +
          res.results.map(r => `
            <div class="v2-hit">
              <div class="v2-hit-top"><strong>${escHtml(r.nomor_naskah || r.doc_id)}</strong> — ${escHtml(r.perihal || '-')} <span class="acc-pill ok">Score: ${r.score}</span></div>
              <div class="v2-hit-body">${escHtml(String(r.content || '').slice(0, 260))}</div>
            </div>`).join('');
      };
    }

    const tbody = $('explorer-tbody');
    if (tbody) {
      tbody.addEventListener('change', (e) => {
        const chk = e.target.closest('.exp-row-chk');
        if (!chk) return;
        const id = chk.getAttribute('data-doc-id');
        if (chk.checked) selectedDocIds.add(id);
        else selectedDocIds.delete(id);
        syncSelectionUI();
      });

      tbody.addEventListener('click', async (e) => {
        const delBtn = e.target.closest('.btn-delete-doc');
        if (delBtn) {
          confirmAndDelete([delBtn.getAttribute('data-doc-id')]);
          return;
        }
        const btn = e.target.closest('.btn-inspect-doc');
        if (!btn) return;
        const res = await apiJson(`/api/documents/${encodeURIComponent(btn.getAttribute('data-doc-id'))}`);
        if (res.ok && res.document) {
          $('doc-detail-modal').style.display = 'flex';
          $('doc-detail-title').textContent = `Detail Telemetri: ${res.document.nomor_naskah || res.document.id}`;
          $('doc-detail-json').textContent = JSON.stringify({
            id: res.document.id,
            nomor_naskah: res.document.nomor_naskah,
            perihal: res.document.perihal,
            disposisi: res.document.disposisi,
            detail_disposisi: res.document.detail_disposisi,
            feedback_staff_lain: res.document.feedback_staff_lain,
            disposisi_staff_lain: res.document.disposisi_staff_lain,
            pdf_path: res.document.pdf_path,
            pdf_pages: res.document.pdf_pages,
            pdf_extractor: res.document.pdf_extractor,
            pdf_char_count: (res.document.pdf_text || '').length,
            pdf_content_preview: res.document.pdf_text ? String(res.document.pdf_text).slice(0, 2500) : null,
            llm_model: res.document.llm_model,
            llm_reply: res.document.llm_reply,
            chunks_count: (res.document.chunks || []).length,
            chunks: (res.document.chunks || []).slice(0, 10).map(c => ({
              chunk_index: c.chunk_index,
              source_type: c.source_type,
              embedding_model: c.embedding_model,
              embedding_dim: c.embedding_dim,
              content: String(c.content || '').slice(0, 400)
            }))
          }, null, 2);
        }
      });
    }

    if ($('btn-close-doc-detail')) $('btn-close-doc-detail').onclick = closeDetailModal;
    if ($('btn-copy-doc-detail')) {
      $('btn-copy-doc-detail').onclick = async () => {
        try {
          await navigator.clipboard.writeText($('doc-detail-json').textContent);
          $('btn-copy-doc-detail').textContent = '✓ Disalin';
          setTimeout(() => { $('btn-copy-doc-detail').textContent = '📋 Salin JSON'; }, 1800);
        } catch {}
      };
    }
    if ($('doc-detail-modal')) {
      $('doc-detail-modal').addEventListener('click', (e) => {
        if (e.target === $('doc-detail-modal')) closeDetailModal();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeDetailModal();
    });

    refreshFeed();
  }

  return { init, refreshFeed };
})();
