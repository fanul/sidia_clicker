/**
 * Pipeline Toggles, Separated Generic LLM & Embedding Model Settings UI
 * Includes automatic model discovery & dropdown auto-selection when API key is provided.
 */

window.SidiaPipelineUI = (function () {
  'use strict';

  const { $, escHtml, apiJson } = window.SidiaAPI;

  function syncBaseUrlVisibility() {
    const llmIsGemini = $('llm-provider') && $('llm-provider').value === 'gemini';
    const embIsGemini = $('embed-provider') && $('embed-provider').value === 'gemini';
    if ($('llm-base-url-group')) $('llm-base-url-group').style.display = llmIsGemini ? 'none' : '';
    if ($('embed-base-url-group')) $('embed-base-url-group').style.display = embIsGemini ? 'none' : '';
  }

  async function fetchAndPopulateModels(kind, autoSelect = true) {
    const isEmbed = kind === 'embedding';
    const provider = $(isEmbed ? 'embed-provider' : 'llm-provider').value;
    const baseUrl = $(isEmbed ? 'embed-base-url' : 'llm-base-url').value.trim();
    const apiKey = $(isEmbed ? 'embed-api-key' : 'llm-api-key').value.trim();
    const selectEl = $(isEmbed ? 'embed-model-select' : 'llm-model-select');
    const inputEl = $(isEmbed ? 'llm-embed-model' : 'llm-model');
    const msgEl = $(isEmbed ? 'embed-test-msg' : 'llm-test-msg');

    if (provider === 'gemini' && !apiKey) return;
    if (msgEl) msgEl.textContent = '⏳ Memuat daftar model tersedia...';

    try {
      const res = await apiJson('/api/models/list', 'POST', { provider, baseUrl, apiKey, kind });
      if (!res.ok || !Array.isArray(res.models) || res.models.length === 0) {
        if (msgEl) msgEl.textContent = res.message ? `ℹ ${res.message}` : 'ℹ Tidak ada model ditemukan';
        return;
      }

      if (selectEl) {
        selectEl.innerHTML = res.models.map(m => `<option value="${escHtml(m.id)}">${escHtml(m.label)} (${escHtml(m.id)})</option>`).join('');
        selectEl.style.display = 'block';

        const currentVal = inputEl ? inputEl.value.trim() : '';
        const hasCurrent = res.models.some(m => m.id === currentVal);
        if (hasCurrent) {
          selectEl.value = currentVal;
        } else if (autoSelect && res.recommended) {
          selectEl.value = res.recommended;
          if (inputEl) inputEl.value = res.recommended;
        }
      }
      if (msgEl) msgEl.textContent = `✓ ${res.models.length} model tersedia dimuat (dipilih: ${inputEl ? inputEl.value : res.recommended})`;
    } catch (err) {
      if (msgEl) msgEl.textContent = `⚠ Gagal memuat model: ${err.message}`;
    }
  }

  async function loadSettings() {
    try {
      const s = await apiJson('/api/v2/settings');
      if ($('cfg-max-concurrent')) $('cfg-max-concurrent').value = s.max_concurrent_accounts || '2';
      if ($('tog-telemetry')) $('tog-telemetry').checked = s.enable_telemetry_crawl !== 'false';
      if ($('tog-pdf')) $('tog-pdf').checked = s.enable_pdf_download !== 'false';
      if ($('tog-llm')) $('tog-llm').checked = s.enable_llm_feedback === 'true';

      if ($('llm-provider')) $('llm-provider').value = s.llm_provider || 'openai_compatible';
      if ($('llm-base-url')) $('llm-base-url').value = s.llm_base_url || 'http://localhost:11434/v1';
      if ($('llm-api-key')) $('llm-api-key').value = s.hasApiKey ? '••••••••' : '';
      if ($('llm-model')) $('llm-model').value = s.llm_model || 'llama3.2';
      if ($('llm-system-prompt')) $('llm-system-prompt').value = s.llm_system_prompt || '';

      if ($('embed-provider')) $('embed-provider').value = s.embedding_provider || 'openai_compatible';
      if ($('embed-base-url')) $('embed-base-url').value = s.embedding_base_url || 'http://localhost:11434/v1';
      if ($('embed-api-key')) $('embed-api-key').value = s.hasEmbeddingApiKey ? '••••••••' : '';
      if ($('llm-embed-model')) $('llm-embed-model').value = s.embedding_model || 'nomic-embed-text';
      if ($('pdf-engine')) $('pdf-engine').value = s.pdf_extractor_engine || 'auto';

      syncBaseUrlVisibility();
      if (s.hasApiKey) fetchAndPopulateModels('chat', false);
      if (s.hasEmbeddingApiKey) fetchAndPopulateModels('embedding', false);
    } catch {}
  }

  function init() {
    if ($('llm-provider')) {
      $('llm-provider').onchange = () => { syncBaseUrlVisibility(); fetchAndPopulateModels('chat', true); };
    }
    if ($('embed-provider')) {
      $('embed-provider').onchange = () => { syncBaseUrlVisibility(); fetchAndPopulateModels('embedding', true); };
    }

    // Auto-fetch & auto-select when user finishes pasting/typing API Key
    let llmTimer = null, embTimer = null;
    if ($('llm-api-key')) {
      $('llm-api-key').addEventListener('input', () => {
        clearTimeout(llmTimer);
        llmTimer = setTimeout(() => fetchAndPopulateModels('chat', true), 700);
      });
    }
    if ($('embed-api-key')) {
      $('embed-api-key').addEventListener('input', () => {
        clearTimeout(embTimer);
        embTimer = setTimeout(() => fetchAndPopulateModels('embedding', true), 700);
      });
    }

    if ($('btn-fetch-llm-models')) $('btn-fetch-llm-models').onclick = () => fetchAndPopulateModels('chat', true);
    if ($('btn-fetch-embed-models')) $('btn-fetch-embed-models').onclick = () => fetchAndPopulateModels('embedding', true);

    if ($('llm-model-select')) {
      $('llm-model-select').onchange = (e) => { if ($('llm-model')) $('llm-model').value = e.target.value; };
    }
    if ($('embed-model-select')) {
      $('embed-model-select').onchange = (e) => { if ($('llm-embed-model')) $('llm-embed-model').value = e.target.value; };
    }

    if ($('form-v2-settings')) {
      $('form-v2-settings').onsubmit = async (e) => {
        e.preventDefault();
        const payload = {
          enable_telemetry_crawl: $('tog-telemetry').checked ? 'true' : 'false',
          enable_pdf_download: $('tog-pdf').checked ? 'true' : 'false',
          enable_llm_feedback: $('tog-llm').checked ? 'true' : 'false',
          llm_provider: $('llm-provider').value,
          llm_base_url: $('llm-base-url').value.trim(),
          llm_api_key: $('llm-api-key').value.trim(),
          llm_model: $('llm-model').value.trim(),
          llm_system_prompt: $('llm-system-prompt').value.trim(),
          embedding_provider: $('embed-provider').value,
          embedding_base_url: $('embed-base-url').value.trim(),
          embedding_api_key: $('embed-api-key').value.trim(),
          embedding_model: $('llm-embed-model').value.trim(),
          pdf_extractor_engine: $('pdf-engine').value
        };
        const res = await apiJson('/api/v2/settings', 'POST', payload);
        $('v2-save-msg').textContent = res.ok ? '✓ Pengaturan Pipeline, LLM & Embedding tersimpan!' : ('✗ ' + (res.message || 'Gagal'));
        setTimeout(() => { $('v2-save-msg').textContent = ''; }, 4000);
      };
    }

    if ($('btn-test-llm')) {
      $('btn-test-llm').onclick = async () => {
        const msg = $('llm-test-msg');
        if (msg) msg.textContent = '⏳ Menguji koneksi Generic LLM...';
        const res = await apiJson('/api/llm/test', 'POST', {
          llm_provider: $('llm-provider').value,
          llm_base_url: $('llm-base-url').value.trim(),
          llm_api_key: $('llm-api-key').value.trim(),
          llm_model: $('llm-model').value.trim()
        });
        if (msg) {
          msg.textContent = res.ok
            ? `✓ Generic LLM terhubung (${res.model}, ${res.latencyMs}ms): "${res.reply}"`
            : `✗ Gagal: ${res.message}`;
        }
      };
    }

    if ($('btn-test-embedding')) {
      $('btn-test-embedding').onclick = async () => {
        const msg = $('embed-test-msg');
        if (msg) msg.textContent = '⏳ Menguji koneksi Embedding Model...';
        const res = await apiJson('/api/embedding/test', 'POST', {
          embedding_provider: $('embed-provider').value,
          embedding_base_url: $('embed-base-url').value.trim(),
          embedding_api_key: $('embed-api-key').value.trim(),
          embedding_model: $('llm-embed-model').value.trim()
        });
        if (msg) {
          msg.textContent = res.ok
            ? `✓ Embedding aktif (${res.provider}/${res.model} • ${res.embeddingDim} dimensi • ${res.latencyMs}ms)`
            : `✗ Gagal: ${res.message}`;
        }
      };
    }

    loadSettings();
  }

  return { init, loadSettings };
})();
