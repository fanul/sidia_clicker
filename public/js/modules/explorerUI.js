/**
 * Real-Telemetry & Vector DB Search Explorer UI
 * Supports Select All, Bulk Delete (with confirmation), Per-Row Delete (DB + Vector + PDF folder),
 * and Centered Popup Modal for Document Detail Inspector.
 */

window.SidiaExplorerUI = (function () {
  'use strict';

  const { $, escHtml, apiJson } = window.SidiaAPI;
  let decisionGridRef = null;
  let vectorGraph3D = null;
  let currentDetailDocId = null;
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
        const nomorLabel = escHtml(d.nomor_naskah || d.id);
        const nomorHtml = d.has_pdf
          ? `<button type="button" class="exp-pdf-link" data-pdf-doc-id="${escHtml(d.id)}" data-pdf-title="${nomorLabel}" title="Klik untuk preview Clean PDF">📄 ${nomorLabel}</button>`
          : `<div class="t-bold">${nomorLabel}</div>`;
        return `<tr>
          <td style="text-align:center;"><input type="checkbox" class="exp-row-chk" data-doc-id="${escHtml(d.id)}" ${checked}></td>
          <td>${nomorHtml}<div class="t-sub">${escHtml((d.perihal || d.menu || '-').slice(0, 60))}</div></td>
          <td><div class="t-bold">${escHtml(disp.dari || d.pengirim || '-')} → ${escHtml(disp.kepada || '-')}</div><div class="t-sub">${escHtml((disp.pesan || '').slice(0, 50))}</div></td>
          <td>Detail: <b>${d.detail_disposisi_count}</b> • FB: <b>${d.feedback_others_count}</b> • Lain: <b>${d.disposisi_others_count}</b></td>
          <td>
            <button type="button" class="exp-3d-btn" data-doc-id="${escHtml(d.id)}" title="Klik untuk langsung buka 3D Vector Connection View">
              ${d.has_pdf ? `<span class="acc-pill ok">PDF ${d.pdf_pages}p</span>` : '<span class="acc-pill" style="background:rgba(245,158,11,0.18);color:#d97706;">⚠ PDF Belum Terunduh</span>'}
              <span class="acc-pill" style="background:var(--v2-accent-soft);color:var(--v2-accent-text);">🌌 ${d.chunk_count}c / ${d.vector_count}v</span>
            </button>
          </td>
          <td>
            ${d.llm_reply
              ? `<button type="button" class="exp-llm-btn" data-doc-id="${escHtml(d.id)}" title="Klik untuk melihat Balasan LLM lengkap &amp; Diagram Alur Sebab-Akibat 2D">${escHtml(d.llm_reply.slice(0, 68))}${d.llm_reply.length > 68 ? '…' : ''} <span class="exp-llm-tag">📊 Alur</span></button>`
              : `<button type="button" class="exp-llm-btn muted" data-doc-id="${escHtml(d.id)}" title="Lihat Diagram Alur Sebab-Akibat 2D">📊 Lihat Alur</button>`}
          </td>
          <td>
            <div class="acc-btns">
              <button type="button" class="btn-sm btn-sm-ghost btn-inspect-doc" data-doc-id="${escHtml(d.id)}">🔍 Detail</button>
              <button type="button" class="btn-sm btn-danger-sm btn-delete-doc" data-doc-id="${escHtml(d.id)}" title="Hapus dokumen, PDF & vector">🗑</button>
            </div>
          </td>
        </tr>`;
      }).join('');
      syncSelectionUI();
      refreshGeminiQuotaKpi(false);
    } catch {}
  }

  async function refreshGeminiQuotaKpi(live = false) {
    const el = $('kpi-gemini-quota');
    if (!el) return;
    if (live) el.textContent = '⏳ Ping...';
    try {
      const q = await apiJson(`/api/gemini/quota${live ? '?live=1' : ''}`);
      if (!q.ok || !q.configured) {
        el.textContent = '⚪ Belum Diset';
        return;
      }
      const refRpd = (q.refLimits && q.refLimits.freeRpd) || 1000;
      const icon = q.state === 'rate_limited' ? '🔴' : (q.state === 'error' ? '⚠' : '🟢');
      el.textContent = `${icon} ${q.rpd}/${refRpd}`;
      const card = $('kpi-gemini-card');
      if (card) {
        card.title = `${q.model} • RPM: ${q.rpm}/${q.refLimits?.freeRpm || 100} • RPD: ${q.rpd}/${refRpd} • Est. Token Hari Ini: ${(q.tokensToday || 0).toLocaleString()} • Klik untuk ping live`;
      }
    } catch {
      el.textContent = '⚠ Error';
    }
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

  function openPdfPreview(docId, title = '') {
    const modal = $('pdf-preview-modal');
    const iframe = $('pdf-preview-iframe');
    const url = `/api/documents/${encodeURIComponent(docId)}/pdf`;
    if ($('pdf-preview-title')) $('pdf-preview-title').textContent = `📄 Preview Clean PDF: ${title || docId}`;
    if ($('pdf-preview-newtab')) $('pdf-preview-newtab').href = url;
    if (iframe) iframe.src = url;
    if (modal) modal.style.display = 'flex';
  }

  function closePdfPreview() {
    if ($('pdf-preview-modal')) $('pdf-preview-modal').style.display = 'none';
    if ($('pdf-preview-iframe')) $('pdf-preview-iframe').src = 'about:blank';
  }

  function closeNodePopup() {
    if ($('v3d-node-modal')) $('v3d-node-modal').style.display = 'none';
  }

  function openNodePopup(node) {
    if (!node || !$('v3d-node-modal')) return;
    const d = node.details || {};
    $('v3d-node-title').textContent = `${d.jenis || node.type}: ${node.label}`;

    const pdfBtn = $('btn-v3d-node-pdf');
    if (pdfBtn) {
      pdfBtn.style.display = (node.doc_id && node.has_pdf) ? 'inline-flex' : 'none';
      pdfBtn.onclick = () => openPdfPreview(node.doc_id, node.label);
    }
    const focusBtn = $('btn-v3d-node-focus');
    if (focusBtn) {
      focusBtn.style.display = (node.type === 'related_doc' && node.doc_id) ? 'inline-flex' : 'none';
      focusBtn.onclick = () => { closeNodePopup(); openDocumentDetail(node.doc_id); };
    }

    let relBlock = '';
    if (vectorGraph3D && Array.isArray(vectorGraph3D.edges)) {
      const nodeById = new Map((vectorGraph3D.nodes || []).map(n => [n.id, n]));
      const rels = vectorGraph3D.edges
        .filter(e => e.from === node.id || e.to === node.id)
        .map(e => {
          const other = nodeById.get(e.from === node.id ? e.to : e.from);
          const dir = e.from === node.id ? '→' : '←';
          return `[${e.edgeLabel || e.kind}] ${dir} ${other ? other.label : '-'}`;
        });
      if (rels.length > 0) {
        relBlock = `<div class="v3d-kv-row"><span class="v3d-kv-k">🔗 Hubungan Sebab-Akibat (${rels.length})</span><div class="v3d-kv-v">${rels.map(r => `<div>${escHtml(r)}</div>`).join('')}</div></div>`;
      }
    }

    const rows = Object.entries(d).map(([k, v]) => {
      const val = Array.isArray(v) ? (v.length ? v.join(', ') : '-') : String(v ?? '-');
      const label = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      return `<div class="v3d-kv-row"><span class="v3d-kv-k">${escHtml(label)}</span><div class="v3d-kv-v">${escHtml(val)}</div></div>`;
    }).join('');
    $('v3d-node-body').innerHTML = (relBlock + rows) || `<div class="v2-empty">${escHtml(node.subtitle || '-')}</div>`;
    $('v3d-node-modal').style.display = 'flex';
  }

  async function openDocumentDetail(docId) {
    currentDetailDocId = docId;
    const [res, graphRes] = await Promise.all([
      apiJson(`/api/documents/${encodeURIComponent(docId)}`),
      apiJson(`/api/documents/${encodeURIComponent(docId)}/vector-graph`)
    ]);
    if (!res.ok || !res.document) return;

    $('doc-detail-modal').style.display = 'flex';
    $('doc-detail-title').textContent = `Detail Telemetri & 3D Vector: ${res.document.nomor_naskah || res.document.id}`;
    const pdfBtn = $('btn-detail-open-pdf');
    if (pdfBtn) {
      pdfBtn.style.display = res.document.pdf_path ? 'inline-flex' : 'none';
      pdfBtn.onclick = () => openPdfPreview(docId, res.document.nomor_naskah || res.document.id);
    }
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

    if (window.VectorGraph3D) {
      if (!vectorGraph3D) {
        vectorGraph3D = new window.VectorGraph3D('vector-3d-canvas', 'vector-3d-tooltip', openNodePopup);
        const savedCols = vectorGraph3D.getColors();
        document.querySelectorAll('.v3d-color-pick').forEach(inp => {
          const tp = inp.getAttribute('data-v3d-color');
          if (savedCols[tp]) inp.value = savedCols[tp];
        });
      }
      const g = (graphRes && graphRes.ok) ? graphRes.graph : { nodes: [], edges: [] };
      if ($('v3d-meta')) {
        $('v3d-meta').textContent = `(${g.nodes.length} node • ${g.edges.length} koneksi • ${g.model || 'vector'} ${g.dim ? g.dim + 'd' : ''} • Klik node untuk detail)`;
      }
      vectorGraph3D.setData(g);
    }
  }

  async function openCausalFlowModal(docId) {
    const res = await apiJson(`/api/documents/${encodeURIComponent(docId)}`);
    if (!res.ok || !res.document) return;
    const doc = res.document;
    if ($('cf2d-title')) $('cf2d-title').textContent = `📊 Alur Sebab-Akibat & Penugasan: ${doc.nomor_naskah || doc.id}`;
    if ($('cf2d-llm-reply')) $('cf2d-llm-reply').textContent = doc.llm_reply || '(Belum ada balasan LLM untuk dokumen ini)';
    if ($('cf2d-summary')) $('cf2d-summary').textContent = (doc.graph && doc.graph.ringkasan_inti) || doc.perihal || '-';
    const pdfBtn = $('btn-cf2d-open-pdf');
    if (pdfBtn) {
      pdfBtn.style.display = doc.pdf_path ? 'inline-flex' : 'none';
      pdfBtn.onclick = () => openPdfPreview(docId, doc.nomor_naskah || doc.id);
    }
    const btn3d = $('btn-cf2d-open-3d');
    if (btn3d) {
      btn3d.onclick = () => { closeCausalFlowModal(); openDocumentDetail(docId); };
    }
    if (window.CausalFlowChart2D) {
      window.CausalFlowChart2D.render($('cf2d-svg-wrap'), $('cf2d-node-detail'), doc);
    }
    if ($('causal-flow-modal')) $('causal-flow-modal').style.display = 'flex';
  }

  function closeCausalFlowModal() {
    if ($('causal-flow-modal')) $('causal-flow-modal').style.display = 'none';
  }

  function closeDetailModal() {
    closeNodePopup();
    if ($('doc-detail-modal')) $('doc-detail-modal').style.display = 'none';
    if (vectorGraph3D) vectorGraph3D.stop();
  }

  function init(gridInstance) {
    decisionGridRef = gridInstance;

    if ($('exp-select-all')) $('exp-select-all').onchange = (e) => setSelectAll(e.target.checked);
    if ($('exp-select-all-th')) $('exp-select-all-th').onchange = (e) => setSelectAll(e.target.checked);
    if ($('btn-exp-refresh')) $('btn-exp-refresh').onclick = () => refreshFeed();
    if ($('kpi-gemini-card')) $('kpi-gemini-card').onclick = () => refreshGeminiQuotaKpi(true);
    if ($('btn-exp-reembed')) {
      $('btn-exp-reembed').onclick = async () => {
        const btn = $('btn-exp-reembed');
        const ids = Array.from(selectedDocIds);
        const label = ids.length > 0 ? `${ids.length} dokumen terpilih` : 'semua dokumen';
        btn.disabled = true;
        btn.textContent = '⏳ Embedding...';
        if ($('exp-msg')) $('exp-msg').textContent = `⏳ Regenerating vector embedding untuk ${label}...`;
        try {
          const res = await apiJson('/api/documents/reembed', 'POST', { ids });
          if (res.ok) {
            if ($('exp-msg')) $('exp-msg').textContent = `✓ Selesai! ${res.processedDocs} dokumen (${res.totalEmbedded} chunks) di-embed ulang (${res.model})`;
            refreshFeed();
            if (window.SidiaThreadsUI) window.SidiaThreadsUI.loadThreads();
          } else if ($('exp-msg')) {
            $('exp-msg').textContent = `✗ Gagal: ${res.message || 'error'}`;
          }
        } catch (err) {
          if ($('exp-msg')) $('exp-msg').textContent = `✗ Error: ${err.message}`;
        } finally {
          btn.disabled = false;
          btn.textContent = '🧬 Regenerate Vector';
        }
      };
    }

    // Interactive 3D Legend ON/OFF toggle + Custom Color Pickers
    const legendEl = $('v3d-legend');
    if (legendEl) {
      legendEl.addEventListener('click', (e) => {
        if (e.target.classList.contains('v3d-color-pick')) return;
        const item = e.target.closest('.v3d-leg-item');
        if (!item || !vectorGraph3D) return;
        const tp = item.getAttribute('data-v3d-type');
        const isOn = vectorGraph3D.toggleType(tp);
        item.classList.toggle('active', isOn);
        item.classList.toggle('off', !isOn);
      });
      legendEl.addEventListener('input', (e) => {
        const picker = e.target.closest('.v3d-color-pick');
        if (!picker || !vectorGraph3D) return;
        vectorGraph3D.setTypeColor(picker.getAttribute('data-v3d-color'), picker.value);
      });
    }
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
        const pdfLink = e.target.closest('.exp-pdf-link');
        if (pdfLink) {
          openPdfPreview(pdfLink.getAttribute('data-pdf-doc-id'), pdfLink.getAttribute('data-pdf-title'));
          return;
        }
        const delBtn = e.target.closest('.btn-delete-doc');
        if (delBtn) {
          confirmAndDelete([delBtn.getAttribute('data-doc-id')]);
          return;
        }
        const btnLlm = e.target.closest('.exp-llm-btn');
        if (btnLlm) {
          await openCausalFlowModal(btnLlm.getAttribute('data-doc-id'));
          return;
        }
        const btn3d = e.target.closest('.exp-3d-btn');
        if (btn3d) {
          await openDocumentDetail(btn3d.getAttribute('data-doc-id'));
          return;
        }
        const btn = e.target.closest('.btn-inspect-doc');
        if (!btn) return;
        await openDocumentDetail(btn.getAttribute('data-doc-id'));
      });
    }

    if ($('btn-close-v3d-node')) $('btn-close-v3d-node').onclick = closeNodePopup;
    if ($('v3d-node-modal')) {
      $('v3d-node-modal').addEventListener('click', (e) => {
        if (e.target === $('v3d-node-modal')) closeNodePopup();
      });
    }
    if ($('btn-reset-3d-cam')) $('btn-reset-3d-cam').onclick = () => { if (vectorGraph3D) vectorGraph3D.resetCamera(); };
    if ($('btn-toggle-detail-json')) {
      $('btn-toggle-detail-json').onclick = () => {
        const split = document.querySelector('#doc-detail-modal .v2-detail-split');
        if (!split) return;
        const shown = split.classList.toggle('show-json');
        $('btn-toggle-detail-json').textContent = shown ? '{ } Sembunyikan JSON' : '{ } Tampilkan JSON';
      };
    }
    if ($('btn-toggle-3d-labels')) {
      $('btn-toggle-3d-labels').onclick = () => {
        if (!vectorGraph3D) return;
        const on = vectorGraph3D.toggleEdgeLabels();
        $('btn-toggle-3d-labels').textContent = `🏷 Label Garis: ${on ? 'ON' : 'OFF'}`;
      };
    }
    if ($('btn-close-cf2d')) $('btn-close-cf2d').onclick = closeCausalFlowModal;
    if ($('causal-flow-modal')) {
      $('causal-flow-modal').addEventListener('click', (e) => {
        if (e.target === $('causal-flow-modal')) closeCausalFlowModal();
      });
    }
    if ($('btn-close-pdf-preview')) $('btn-close-pdf-preview').onclick = closePdfPreview;
    if ($('pdf-preview-modal')) {
      $('pdf-preview-modal').addEventListener('click', (e) => {
        if (e.target === $('pdf-preview-modal')) closePdfPreview();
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

  return { init, refreshFeed, openPdfPreview };
})();
