/**
 * SIDIA Dashboard v2.0 Orchestrator (Thin Entry Point)
 */

(function () {
  'use strict';

  const { $, apiJson } = window.SidiaAPI;
  let decisionGrid = null;

  function initTabs() {
    document.querySelectorAll('.v2-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-tab');
        document.querySelectorAll('.v2-tab').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.v2-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${target}`));
        if (target === 'explorer') window.SidiaExplorerUI.refreshFeed();
        if (target === 'threads' && window.SidiaThreadsUI) window.SidiaThreadsUI.loadThreads();
      });
    });
  }

  async function pollStatus() {
    try {
      const st = await apiJson('/api/status');
      const isRunning = !!st.running;
      const stateBadge = $('state-badge');
      const stateText = $('state-text');

      if (isRunning) {
        if (stateBadge) stateBadge.className = 'status-badge running';
        if (stateText) stateText.textContent = `Paralel ${st.activeCount}/${st.maxConcurrent} Aktif${st.queuedCount ? ` (+${st.queuedCount} antre)` : ''}`;
        if ($('btn-stop')) $('btn-stop').disabled = false;
      } else {
        if (stateBadge) stateBadge.className = 'status-badge';
        if (stateText) stateText.textContent = `Sistem Ready (Max ${st.maxConcurrent} Paralel)`;
        if ($('btn-stop')) $('btn-stop').disabled = true;
      }

      const logs = Array.isArray(st.logs) ? st.logs : [];
      if (decisionGrid) {
        decisionGrid.syncState(isRunning, st.telemetry || {});
        decisionGrid.applyLiveLogs(logs);
      }

      const joinedLogs = logs.length > 0 ? logs.join('\n') : 'Belum ada log otomasi. Klik Jalankan untuk memulai...';

      const logBody = $('log-drawer-content');
      if (logBody) {
        logBody.textContent = joinedLogs;
        logBody.scrollTop = logBody.scrollHeight;
      }
    } catch {
      if ($('state-text')) $('state-text').textContent = 'Server Offline';
      if ($('state-badge')) $('state-badge').className = 'status-badge';
    }
  }

  function initHeaderAndDrawer() {
    if ($('btn-run')) {
      $('btn-run').onclick = async () => {
        const res = await apiJson('/api/run', 'POST', { headless: $('headless') ? $('headless').checked : true });
        if (!res.ok && res.message) alert(res.message);
        pollStatus();
        window.SidiaAccountsUI.loadAccounts();
      };
    }
    if ($('btn-stop')) {
      $('btn-stop').onclick = async () => {
        if (confirm('Hentikan seluruh worker akun yang sedang berjalan?')) {
          await apiJson('/api/stop', 'POST', {});
          pollStatus();
          window.SidiaAccountsUI.loadAccounts();
        }
      };
    }
    if ($('btn-mimic')) {
      $('btn-mimic').onclick = async () => {
        const res = await apiJson('/api/mimic-auth', 'POST', {});
        alert(res.message || 'Chrome Port 9222 dibuka');
      };
    }

    const logDrawer = $('log-drawer');
    if ($('st-log-trigger') && logDrawer) $('st-log-trigger').onclick = (e) => { e.stopPropagation(); logDrawer.classList.toggle('open'); };
    if ($('btn-close-log') && logDrawer) $('btn-close-log').onclick = (e) => { e.stopPropagation(); logDrawer.classList.remove('open'); };
    if ($('btn-clear-log')) $('btn-clear-log').onclick = (e) => { e.stopPropagation(); $('log-drawer-content').textContent = 'Log dibersihkan...'; };
    if ($('btn-copy-log')) {
      $('btn-copy-log').onclick = async (e) => {
        e.stopPropagation();
        try { await navigator.clipboard.writeText($('log-drawer-content').textContent); } catch {}
      };
    }
  }

  function initThemeToggle() {
    const saved = localStorage.getItem('sidia_theme');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    }
    const btn = $('btn-theme');
    if (!btn) return;
    const syncIcon = () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const isDark = cur === 'dark' || (!cur && window.matchMedia('(prefers-color-scheme: dark)').matches);
      btn.textContent = isDark ? '☀️' : '🌙';
    };
    syncIcon();
    btn.onclick = () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const isDark = cur === 'dark' || (!cur && window.matchMedia('(prefers-color-scheme: dark)').matches);
      const next = isDark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('sidia_theme', next);
      syncIcon();
    };
  }

  document.addEventListener('DOMContentLoaded', () => {
    initThemeToggle();
    if (window.DecisionGrid) decisionGrid = new window.DecisionGrid('stage');
    initTabs();
    initHeaderAndDrawer();
    window.SidiaAccountsUI.init(pollStatus);
    window.SidiaPipelineUI.init();
    if (window.SidiaThreadsUI) window.SidiaThreadsUI.init();
    window.SidiaExplorerUI.init(decisionGrid);
    if (window.SidiaChatbotUI) window.SidiaChatbotUI.init();

    pollStatus();
    setInterval(pollStatus, 2500);
    setInterval(() => {
      window.SidiaAccountsUI.loadAccounts();
      window.SidiaExplorerUI.refreshFeed();
    }, 5000);
  });
})();
