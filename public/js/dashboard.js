/**
 * SIDIA Dashboard v2.0 Orchestrator (Thin Entry Point)
 */

(function () {
  'use strict';

  const { $, apiJson } = window.SidiaAPI;
  let decisionGrid = null;

  const TAB_TITLES = {
    accounts: '👥 Account — Multi-Account & Parallel Runner',
    pipeline: '🧠 Workflow — Pipeline PDF, Vector DB & LLM AI',
    threads: '📋 Project — Monitoring Tindak Lanjut & Rangkaian Memo',
    explorer: '📊 Explorer — Telemetri & Vector DB Explorer'
  };

  function initTabs() {
    const modal = $('control-deck-modal');
    const summaryTitle = $('deck-summary-title');
    let activeTab = null;

    const closeModal = () => {
      if (modal) modal.style.display = 'none';
      activeTab = null;
      document.querySelectorAll('.header-nav-grid .v2-tab').forEach(b => b.classList.remove('active'));
    };

    document.querySelectorAll('.header-nav-grid .v2-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-tab');
        if (modal && modal.style.display === 'flex' && activeTab === target) {
          closeModal();
          return;
        }
        activeTab = target;
        document.querySelectorAll('.header-nav-grid .v2-tab').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.v2-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${target}`));
        if (summaryTitle && TAB_TITLES[target]) summaryTitle.textContent = TAB_TITLES[target];
        if (modal) modal.style.display = 'flex';
        if (target === 'explorer') window.SidiaExplorerUI.refreshFeed();
        if (target === 'threads' && window.SidiaThreadsUI) {
          window.SidiaThreadsUI.loadThreads();
          if (window.SidiaThreadsUI.loadPersonalSchedule) window.SidiaThreadsUI.loadPersonalSchedule();
        }
        if (target === 'accounts' && window.SidiaAccountsUI) window.SidiaAccountsUI.loadAccounts();
      });
    });

    if ($('btn-close-deck-modal')) $('btn-close-deck-modal').onclick = closeModal;
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const docModal = $('doc-detail-modal');
        if (docModal && docModal.style.display === 'flex') return;
        closeModal();
      }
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
