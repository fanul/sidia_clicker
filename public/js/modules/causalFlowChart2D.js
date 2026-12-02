/**
 * Interactive Draggable 2D Causal Flow Diagram (Zero-Dependency SVG DAG with Live Line-Follow)
 * - Drag ANY node card freely -> all connected Bezier arrows & relationship pills follow live!
 * - Drag background to pan, Mouse wheel to zoom, Reset Layout button.
 * - Click any node to view its full detail & original PDF quote below.
 */

window.CausalFlowChart2D = (function () {
  'use strict';

  const { escHtml } = window.SidiaAPI;

  const TYPE_STYLES = {
    doc: { bg: '#f59e0b', accent: '#b45309', border: '#d97706', text: '#ffffff', sub: '#fef3c7', tag: '📄 DOKUMEN' },
    pillar: { bg: 'var(--v2-surface)', accent: '#0284c7', border: 'rgba(2,132,199,0.55)', text: 'var(--v2-text)', sub: '#0284c7', tag: '🎯 ALUR / POIN' },
    rule: { bg: 'var(--v2-surface)', accent: '#e11d48', border: 'rgba(225,29,72,0.55)', text: 'var(--v2-text)', sub: '#e11d48', tag: '⚖️ ATURAN / KASUS' },
    actor: { bg: 'var(--v2-surface)', accent: '#9333ea', border: 'rgba(147,51,234,0.55)', text: 'var(--v2-text)', sub: '#9333ea', tag: '👤 PEJABAT / UNIT' }
  };

  function wrapLines(str, maxChars = 23, maxLines = 2) {
    const words = String(str || '').trim().split(/\s+/);
    const lines = [];
    let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length <= maxChars) {
        cur = (cur + ' ' + w).trim();
      } else {
        if (cur) lines.push(cur);
        cur = w;
        if (lines.length >= maxLines - 1) break;
      }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    return lines.map((l, i) => (i === maxLines - 1 && l.length > maxChars) ? l.slice(0, maxChars - 1) + '…' : l);
  }

  function render(containerEl, detailBoxEl, doc) {
    if (!containerEl) return;
    const kg = doc && doc.graph && Array.isArray(doc.graph.nodes) ? doc.graph : null;
    if (!kg || kg.nodes.length === 0) {
      containerEl.innerHTML = `<div class="v2-empty" style="padding:28px;">Belum ada diagram sebab-akibat GraphRAG untuk dokumen ini. Klik <strong>🧬 Regenerate Vector</strong> di Explorer untuk membuatnya.</div>`;
      if (detailBoxEl) detailBoxEl.innerHTML = '';
      return;
    }

    const nodeMap = new Map();
    const docLabel = (doc.nomor_naskah && !/^(inbox_|obj_)/i.test(doc.nomor_naskah))
      ? doc.nomor_naskah
      : ((doc.perihal || kg.ringkasan_inti || 'Naskah Masuk').slice(0, 34));

    nodeMap.set('DOC', {
      key: 'DOC',
      type: 'doc',
      category: 'Naskah Utama',
      label: docLabel,
      detail: kg.ringkasan_inti || doc.perihal || '-',
      quote: doc.perihal || '-'
    });
    for (const n of kg.nodes) {
      nodeMap.set(n.key, { ...n, type: TYPE_STYLES[n.type] ? n.type : 'pillar' });
    }

    const edges = (kg.edges || []).filter(e => nodeMap.has(e.from) && nodeMap.has(e.to));
    const adj = new Map();
    for (const k of nodeMap.keys()) adj.set(k, []);
    for (const e of edges) adj.get(e.from).push(e.to);

    // BFS topological column assignment
    const levelOf = new Map([['DOC', 0]]);
    const queue = ['DOC'];
    while (queue.length > 0) {
      const cur = queue.shift();
      const lvl = levelOf.get(cur);
      for (const nxt of (adj.get(cur) || [])) {
        if (!levelOf.has(nxt)) {
          levelOf.set(nxt, Math.min(4, lvl + 1));
          queue.push(nxt);
        }
      }
    }
    for (const k of nodeMap.keys()) if (!levelOf.has(k)) levelOf.set(k, 1);

    const columns = new Map();
    for (const [k, lvl] of levelOf.entries()) {
      if (!columns.has(lvl)) columns.set(lvl, []);
      columns.get(lvl).push(nodeMap.get(k));
    }

    const colKeys = Array.from(columns.keys()).sort((a, b) => a - b);
    const nodeW = 204, nodeH = 70, colGap = 128, rowGap = 28, padX = 30, padY = 28;
    let maxRows = 1;
    for (const arr of columns.values()) maxRows = Math.max(maxRows, arr.length);

    const baseW = Math.max(880, padX * 2 + colKeys.length * nodeW + Math.max(0, colKeys.length - 1) * colGap);
    const baseH = Math.max(380, padY * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap);

    const initialPos = new Map();
    const pos = new Map();
    colKeys.forEach((lvl, cIdx) => {
      const arr = columns.get(lvl);
      const colH = arr.length * nodeH + Math.max(0, arr.length - 1) * rowGap;
      const startY = (baseH - colH) / 2;
      arr.forEach((n, rIdx) => {
        const pt = { x: padX + cIdx * (nodeW + colGap), y: startY + rIdx * (nodeH + rowGap) };
        initialPos.set(n.key, { ...pt });
        pos.set(n.key, { ...pt });
      });
    });

    // Pan/Zoom state
    let panX = 0, panY = 0, zoom = 1;
    let selectedKey = 'DOC';

    containerEl.innerHTML = `
      <div class="cf2d-toolbar-mini">
        <span>🖐 <strong>Geser kartu node</strong> (garis otomatis mengikuti) • <strong>Scroll</strong> untuk zoom • <strong>Drag kanvas</strong> untuk geser</span>
        <div class="acc-btns">
          <button type="button" class="btn-sm btn-sm-ghost" id="cf2d-zoom-in">＋</button>
          <button type="button" class="btn-sm btn-sm-ghost" id="cf2d-zoom-out">－</button>
          <button type="button" class="btn-sm btn-sm-ghost" id="cf2d-reset">🔄 Reset Posisi</button>
        </div>
      </div>
      <div class="cf2d-stage" id="cf2d-stage">
        <svg id="cf2d-svg" width="100%" height="390" viewBox="0 0 ${baseW} ${baseH}" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <marker id="cf2d-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--v2-accent)" />
            </marker>
            <filter id="cf2d-shadow" x="-10%" y="-10%" width="120%" height="130%">
              <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#0f172a" flood-opacity="0.18" />
            </filter>
          </defs>
          <g id="cf2d-viewport">
            <g id="cf2d-edges-layer"></g>
            <g id="cf2d-nodes-layer"></g>
          </g>
        </svg>
      </div>`;

    const svg = containerEl.querySelector('#cf2d-svg');
    const viewport = containerEl.querySelector('#cf2d-viewport');
    const edgesLayer = containerEl.querySelector('#cf2d-edges-layer');
    const nodesLayer = containerEl.querySelector('#cf2d-nodes-layer');

    function applyTransform() {
      viewport.setAttribute('transform', `translate(${panX}, ${panY}) scale(${zoom})`);
    }

    function computeEdgeGeom(e) {
      const p1 = pos.get(e.from), p2 = pos.get(e.to);
      if (!p1 || !p2) return null;
      const c1x = p1.x + nodeW / 2, c1y = p1.y + nodeH / 2;
      const c2x = p2.x + nodeW / 2, c2y = p2.y + nodeH / 2;
      const dxC = c2x - c1x, dyC = c2y - c1y;

      let x1, y1, x2, y2, pathD;
      if (Math.abs(dxC) >= Math.abs(dyC) * 0.65) {
        // Horizontal connection
        const right = dxC >= 0;
        x1 = right ? p1.x + nodeW : p1.x;
        y1 = c1y;
        x2 = right ? p2.x : p2.x + nodeW;
        y2 = c2y;
        const bend = Math.max(44, Math.abs(x2 - x1) * 0.45);
        pathD = right
          ? `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1 - bend} ${y1}, ${x2 + bend} ${y2}, ${x2} ${y2}`;
      } else {
        // Vertical connection
        const down = dyC >= 0;
        x1 = c1x;
        y1 = down ? p1.y + nodeH : p1.y;
        x2 = c2x;
        y2 = down ? p2.y : p2.y + nodeH;
        const bend = Math.max(36, Math.abs(y2 - y1) * 0.45);
        pathD = down
          ? `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1} ${y1 - bend}, ${x2} ${y2 + bend}, ${x2} ${y2}`;
      }
      return { pathD, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 };
    }

    function renderEdges() {
      edgesLayer.innerHTML = edges.map((e, i) => {
        const g = computeEdgeGeom(e);
        if (!g) return '';
        const isSel = selectedKey && (e.from === selectedKey || e.to === selectedKey);
        const lbl = String(e.label || '').slice(0, 28);
        const pillW = Math.min(165, Math.max(58, lbl.length * 5.9 + 14));
        return `
          <g class="cf2d-edge" data-edge-idx="${i}">
            <path d="${g.pathD}" fill="none" stroke="var(--v2-accent)" stroke-width="${isSel ? 2.5 : 1.7}" stroke-opacity="${isSel ? 0.95 : 0.62}" marker-end="url(#cf2d-arrow)" />
            ${lbl ? `
              <rect x="${g.mx - pillW / 2}" y="${g.my - 10}" width="${pillW}" height="18" rx="9" fill="var(--v2-surface)" stroke="${isSel ? 'var(--v2-accent)' : 'var(--v2-border)'}" stroke-width="${isSel ? 1.4 : 1}" />
              <text x="${g.mx}" y="${g.my + 2.5}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${isSel ? 'var(--v2-accent-text)' : 'var(--v2-text-muted)'}">${escHtml(lbl)}</text>
            ` : ''}
          </g>`;
      }).join('');
    }

    function renderNodes() {
      nodesLayer.innerHTML = Array.from(nodeMap.values()).map(n => {
        const p = pos.get(n.key);
        const st = TYPE_STYLES[n.type] || TYPE_STYLES.pillar;
        const lines = wrapLines(n.label, 23, 2);
        const isDoc = n.type === 'doc';
        const isSel = selectedKey === n.key;
        return `
          <g class="cf2d-node" data-cf-key="${escHtml(n.key)}" transform="translate(${p.x}, ${p.y})" style="cursor:grab;" filter="url(#cf2d-shadow)">
            <rect width="${nodeW}" height="${nodeH}" rx="12" fill="${st.bg}" stroke="${isSel ? 'var(--v2-accent)' : st.border}" stroke-width="${isSel ? 2.6 : 1.5}" />
            ${!isDoc ? `<rect x="0" y="0" width="6" height="${nodeH}" rx="3" fill="${st.accent}" />` : ''}
            <text x="14" y="18" font-size="9" font-weight="700" fill="${st.sub}">${escHtml((n.category || st.tag).toUpperCase().slice(0, 24))}</text>
            ${lines.map((ln, li) => `
              <text x="14" y="${37 + li * 16}" font-size="11.5" font-weight="700" fill="${st.text}">${escHtml(ln)}</text>
            `).join('')}
          </g>`;
      }).join('');
    }

    function showDetail(key) {
      selectedKey = key;
      renderEdges();
      renderNodes();
      bindNodeDrag();
      if (!detailBoxEl) return;
      const n = nodeMap.get(key);
      if (!n) return;
      const outEdges = edges.filter(e => e.from === key).map(e => `→ <em>${escHtml(e.label)}</em> → <strong>${escHtml(nodeMap.get(e.to)?.label || e.to)}</strong>`);
      const inEdges = edges.filter(e => e.to === key).map(e => `<strong>${escHtml(nodeMap.get(e.from)?.label || e.from)}</strong> → <em>${escHtml(e.label)}</em>`);
      detailBoxEl.innerHTML = `
        <div class="cf2d-detail-card">
          <div class="cf2d-detail-head">
            <strong>${escHtml(n.label)}</strong>
            <span class="acc-pill">${escHtml(n.category || n.type)}</span>
          </div>
          <p class="cf2d-detail-txt">${escHtml(n.detail || '-')}</p>
          ${n.quote && n.quote !== '-' ? `<div class="cf2d-quote">“${escHtml(n.quote)}”</div>` : ''}
          ${(inEdges.length || outEdges.length) ? `<div class="cf2d-rels">${[...inEdges, ...outEdges].join(' &nbsp;•&nbsp; ')}</div>` : ''}
        </div>`;
    }

    // SVG coordinate helper
    function clientToSvg(clientX, clientY) {
      const rect = svg.getBoundingClientRect();
      const scaleX = baseW / Math.max(1, rect.width);
      const scaleY = baseH / Math.max(1, rect.height);
      return {
        x: ((clientX - rect.left) * scaleX - panX) / zoom,
        y: ((clientY - rect.top) * scaleY - panY) / zoom
      };
    }

    let dragNodeKey = null;
    let dragOffset = { x: 0, y: 0 };
    let isPanning = false;
    let panStart = { x: 0, y: 0, px: 0, py: 0 };
    let movedDist = 0;

    function bindNodeDrag() {
      nodesLayer.querySelectorAll('.cf2d-node').forEach(el => {
        el.onmousedown = (e) => {
          e.stopPropagation();
          const key = el.getAttribute('data-cf-key');
          const pt = clientToSvg(e.clientX, e.clientY);
          const cur = pos.get(key);
          dragNodeKey = key;
          dragOffset = { x: pt.x - cur.x, y: pt.y - cur.y };
          movedDist = 0;
          el.style.cursor = 'grabbing';
        };
      });
    }

    svg.onmousedown = (e) => {
      if (e.target.closest('.cf2d-node')) return;
      isPanning = true;
      panStart = { x: e.clientX, y: e.clientY, px: panX, py: panY };
    };

    const onMove = (e) => {
      if (dragNodeKey) {
        const pt = clientToSvg(e.clientX, e.clientY);
        const nx = pt.x - dragOffset.x;
        const ny = pt.y - dragOffset.y;
        const prev = pos.get(dragNodeKey);
        movedDist += Math.hypot(nx - prev.x, ny - prev.y);
        pos.set(dragNodeKey, { x: nx, y: ny });
        const nodeEl = nodesLayer.querySelector(`.cf2d-node[data-cf-key="${CSS.escape(dragNodeKey)}"]`);
        if (nodeEl) nodeEl.setAttribute('transform', `translate(${nx}, ${ny})`);
        renderEdges(); // LIVE LINE-FOLLOW!
      } else if (isPanning) {
        const rect = svg.getBoundingClientRect();
        const scaleX = baseW / Math.max(1, rect.width);
        const scaleY = baseH / Math.max(1, rect.height);
        panX = panStart.px + (e.clientX - panStart.x) * scaleX;
        panY = panStart.py + (e.clientY - panStart.y) * scaleY;
        applyTransform();
      }
    };

    const onUp = () => {
      if (dragNodeKey) {
        const clickedKey = dragNodeKey;
        dragNodeKey = null;
        if (movedDist < 6) showDetail(clickedKey);
      }
      isPanning = false;
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);

    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoom = Math.max(0.45, Math.min(2.2, zoom - e.deltaY * 0.001));
      applyTransform();
    }, { passive: false });

    const btnIn = containerEl.querySelector('#cf2d-zoom-in');
    const btnOut = containerEl.querySelector('#cf2d-zoom-out');
    const btnReset = containerEl.querySelector('#cf2d-reset');
    if (btnIn) btnIn.onclick = () => { zoom = Math.min(2.2, zoom + 0.15); applyTransform(); };
    if (btnOut) btnOut.onclick = () => { zoom = Math.max(0.45, zoom - 0.15); applyTransform(); };
    if (btnReset) btnReset.onclick = () => {
      panX = 0; panY = 0; zoom = 1;
      for (const [k, pt] of initialPos.entries()) pos.set(k, { ...pt });
      applyTransform();
      renderEdges();
      renderNodes();
      bindNodeDrag();
    };

    applyTransform();
    showDetail('DOC');
  }

  return { render };
})();
