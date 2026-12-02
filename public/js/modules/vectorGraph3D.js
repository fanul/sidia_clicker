/**
 * Interactive 3D Correspondence & Vector Context Graph (Zero-Dependency HTML5 Canvas)
 * Renders Center Document, Correspondence People (Violet), Meaningful Semantic Contexts (Cyan),
 * and Related Correspondence Documents (Emerald). Supports orbit drag, wheel zoom, hover & CLICK popup.
 */

window.VectorGraph3D = (function () {
  'use strict';

  const DEFAULT_COLORS = {
    center: '#f59e0b',
    person: '#a855f7',
    context: '#38bdf8',
    entity: '#f43f5e',
    participant: '#14b8a6',
    related_doc: '#10b981'
  };

  function hexToRgba(hex, alpha) {
    const h = String(hex || '#38bdf8').replace('#', '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return `rgba(56,189,248,${alpha})`;
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }

  class VectorGraph3D {
    constructor(canvasId, tooltipId, onNodeClick = null) {
      this.canvas = document.getElementById(canvasId);
      this.tooltip = document.getElementById(tooltipId);
      this.onNodeClick = onNodeClick;
      this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
      this.nodes = [];
      this.edges = [];
      this.visibleTypes = new Set(['center', 'person', 'context', 'entity', 'participant', 'related_doc']);
      this.showEdgeLabels = true;
      this.colors = this._loadColors();
      this.rotX = 0.35;
      this.rotY = 0.55;
      this.zoom = 1.0;
      this.autoRotate = true;
      this.dragging = false;
      this.dragMoved = 0;
      this.lastX = 0;
      this.lastY = 0;
      this.mouseX = -999;
      this.mouseY = -999;
      this.selectedNodeId = null;
      this.hoveredNode = null;
      this.rafId = null;
      this.t = 0;
      this.projected = [];
      this._bindEvents();
    }

    _bindEvents() {
      if (!this.canvas) return;
      this.canvas.addEventListener('mousedown', (e) => {
        this.dragging = true;
        this.dragMoved = 0;
        this.autoRotate = false;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
      });
      window.addEventListener('mouseup', () => { this.dragging = false; });
      window.addEventListener('mousemove', (e) => {
        if (!this.canvas) return;
        const rect = this.canvas.getBoundingClientRect();
        this.mouseX = e.clientX - rect.left;
        this.mouseY = e.clientY - rect.top;
        if (this.dragging) {
          const dx = e.clientX - this.lastX;
          const dy = e.clientY - this.lastY;
          this.dragMoved += Math.abs(dx) + Math.abs(dy);
          this.rotY += dx * 0.008;
          this.rotX = Math.max(-1.4, Math.min(1.4, this.rotX + dy * 0.008));
          this.lastX = e.clientX;
          this.lastY = e.clientY;
        }
      });
      this.canvas.addEventListener('click', () => {
        if (this.dragMoved > 6) return; // ignore drag release
        if (this.hoveredNode) {
          this.selectedNodeId = this.hoveredNode.id;
          if (typeof this.onNodeClick === 'function') {
            this.onNodeClick(this.hoveredNode);
          }
        }
      });
      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.zoom = Math.max(0.55, Math.min(2.2, this.zoom - e.deltaY * 0.001));
      }, { passive: false });
    }

    _loadColors() {
      try {
        const saved = JSON.parse(localStorage.getItem('sidia_v3d_colors') || '{}');
        return { ...DEFAULT_COLORS, ...saved };
      } catch {
        return { ...DEFAULT_COLORS };
      }
    }

    getColors() {
      return { ...this.colors };
    }

    setTypeColor(type, hex) {
      if (!type || !hex) return;
      this.colors[type] = hex;
      try { localStorage.setItem('sidia_v3d_colors', JSON.stringify(this.colors)); } catch {}
    }

    toggleType(type) {
      if (this.visibleTypes.has(type)) this.visibleTypes.delete(type);
      else this.visibleTypes.add(type);
      return this.visibleTypes.has(type);
    }

    toggleEdgeLabels() {
      this.showEdgeLabels = !this.showEdgeLabels;
      return this.showEdgeLabels;
    }

    resetCamera() {
      this.rotX = 0.35;
      this.rotY = 0.55;
      this.zoom = 1.0;
      this.autoRotate = true;
    }

    setData(graph) {
      this.nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
      this.edges = Array.isArray(graph?.edges) ? graph.edges : [];
      this.selectedNodeId = null;
      this.resetCamera();
      this.start();
    }

    start() {
      if (this.rafId) cancelAnimationFrame(this.rafId);
      const tick = () => {
        this.rafId = requestAnimationFrame(tick);
        this.render();
      };
      tick();
    }

    stop() {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _project(n, w, h) {
      const cosY = Math.cos(this.rotY), sinY = Math.sin(this.rotY);
      const cosX = Math.cos(this.rotX), sinX = Math.sin(this.rotX);
      const x1 = n.x * cosY - n.z * sinY;
      const z1 = n.x * sinY + n.z * cosY;
      const y2 = n.y * cosX - z1 * sinX;
      const z2 = n.y * sinX + z1 * cosX;
      const fov = 560 * this.zoom;
      const depth = fov / Math.max(120, 520 + z2);
      return { node: n, sx: w / 2 + x1 * depth, sy: h / 2 + y2 * depth, z: z2, scale: depth };
    }

    render() {
      if (!this.canvas || !this.ctx) return;
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = rect.width, h = rect.height;
      if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
      }

      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.t += 0.016;
      if (this.autoRotate && !this.dragging) this.rotY += 0.004;

      const bg = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, Math.max(w, h) * 0.78);
      bg.addColorStop(0, '#0f172a');
      bg.addColorStop(1, '#020617');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Orbital reference ellipses
      ctx.strokeStyle = 'rgba(99, 102, 241, 0.14)';
      ctx.lineWidth = 1;
      for (const rad of [125, 225]) {
        ctx.beginPath();
        ctx.ellipse(w / 2, h / 2, rad * this.zoom, rad * 0.34 * this.zoom, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      const visibleNodes = this.nodes.filter(n => this.visibleTypes.has(n.type));
      const projMap = new Map();
      this.projected = visibleNodes.map(n => {
        const p = this._project(n, w, h);
        projMap.set(n.id, p);
        return p;
      });

      // Draw typed correspondence, causal & semantic edges (only when both endpoints are visible)
      const focusId = (this.hoveredNode && this.hoveredNode.id) || this.selectedNodeId;
      for (let i = 0; i < this.edges.length; i++) {
        const e = this.edges[i];
        const a = projMap.get(e.from);
        const b = projMap.get(e.to);
        if (!a || !b) continue;

        const isPerson = e.kind === 'person';
        const isSim = e.kind === 'similarity';
        const isEntity = e.kind === 'entity';
        const isParticipant = e.kind === 'participant';
        const isFocused = focusId && (e.from === focusId || e.to === focusId);
        const edgeHex = isPerson ? this.colors.person
          : (isSim ? this.colors.related_doc
            : (isEntity ? this.colors.entity
              : (isParticipant ? this.colors.participant : this.colors.context)));
        ctx.strokeStyle = hexToRgba(edgeHex, isFocused ? 0.95 : (isSim ? (0.42 + (e.weight || 0.4) * 0.48) : (isPerson ? 0.62 : 0.48)));
        ctx.lineWidth = isFocused ? 2.4 : (isSim ? 1.9 : (isPerson ? 1.5 : 1.25));
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();

        // Flowing pulse particle
        const u = (this.t * (isPerson ? 0.5 : (isEntity ? 0.46 : 0.42)) + i * 0.19) % 1;
        const px = a.sx + (b.sx - a.sx) * u;
        const py = a.sy + (b.sy - a.sy) * u;
        ctx.fillStyle = edgeHex;
        ctx.beginPath();
        ctx.arc(px, py, isFocused ? 2.8 : 2.1, 0, Math.PI * 2);
        ctx.fill();

        if (e.edgeLabel && (isFocused || this.showEdgeLabels)) {
          const mx = (a.sx + b.sx) / 2, my = (a.sy + b.sy) / 2;
          ctx.font = (isFocused ? '700 10px' : '600 9px') + ' "Plus Jakarta Sans", sans-serif';
          ctx.fillStyle = isFocused ? '#ffffff' : edgeHex;
          ctx.fillText(String(e.edgeLabel).slice(0, 28), mx + 4, my - 3);
        }
      }

      const sorted = [...this.projected].sort((a, b) => b.z - a.z);
      let hovered = null;

      for (const p of sorted) {
        const n = p.node;
        const baseR = n.type === 'center' ? 15 : (n.type === 'related_doc' ? 11 : (n.type === 'person' ? 9.5 : (n.type === 'participant' ? 7 : (n.type === 'entity' ? 7 : 8.5))));
        const r = Math.max(4, baseR * p.scale);
        const color = this.colors[n.type] || '#38bdf8';

        if (Math.hypot(this.mouseX - p.sx, this.mouseY - p.sy) <= r + 8) {
          hovered = p;
        }

        const isSelected = this.selectedNodeId === n.id;
        const glow = ctx.createRadialGradient(p.sx, p.sy, 1, p.sx, p.sy, r * (isSelected ? 3.2 : 2.5));
        glow.addColorStop(0, color);
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, r * (isSelected ? 3.2 : 2.5), 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isSelected ? '#fde047' : '#ffffff';
        ctx.lineWidth = isSelected ? 2.6 : (n.type === 'center' ? 2 : 1.1);
        ctx.stroke();

        ctx.font = n.type === 'center' ? '700 12px "Plus Jakarta Sans", sans-serif' : '600 10.5px "Plus Jakarta Sans", sans-serif';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(String(n.label || '').slice(0, 26), p.sx + r + 6, p.sy + 4);
      }

      this.hoveredNode = hovered ? hovered.node : null;
      this.canvas.style.cursor = this.dragging ? 'grabbing' : (hovered ? 'pointer' : 'grab');

      if (this.tooltip) {
        if (hovered) {
          const n = hovered.node;
          this.tooltip.style.display = 'block';
          this.tooltip.innerHTML = `<strong>${n.label}</strong> <small style="color:#38bdf8;">(Klik untuk detail)</small><br><span>${String(n.subtitle || '').replace(/[<>]/g, '')}</span>`;
        } else {
          this.tooltip.style.display = 'none';
        }
      }
    }
  }

  return VectorGraph3D;
})();
