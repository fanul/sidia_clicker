/**
 * Shared Frontend API Client & Helpers
 */

window.SidiaAPI = (function () {
  'use strict';

  const $ = id => document.getElementById(id);

  const DOC_TYPE_DEFINITIONS = [
    { code: 'NKH0041', label: 'SURAT PERINTAH' },
    { code: 'NKH0015', label: 'SURAT MASUK' },
    { code: 'NKH0023', label: 'BERITA ACARA' },
    { code: 'NKH0001', label: 'MEMO INTERNAL' },
    { code: 'NKH0002', label: 'MEMO EKSTERNAL' },
    { code: 'NKH0017', label: 'SURAT RAHASIA' },
    { code: 'NKH0016', label: 'SURAT BIASA' }
  ];

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function apiJson(url, method = 'GET', data = null) {
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (data !== null) opts.body = JSON.stringify(data);
    const res = await fetch(url, opts);
    return res.json();
  }

  return { $, DOC_TYPE_DEFINITIONS, escHtml, apiJson };
})();
