/**
 * Floating RAG Knowledge Base Chatbot Widget (Bottom-Right FAB)
 */

window.SidiaChatbotUI = (function () {
  'use strict';

  const { $, escHtml, apiJson } = window.SidiaAPI;

  function appendMessage(role, content, citations = [], toolsUsed = []) {
    const box = $('chat-messages');
    if (!box) return;
    const div = document.createElement('div');
    div.className = `chat-msg ${role}`;
    let html = '';
    if (role === 'assistant' && Array.isArray(toolsUsed) && toolsUsed.length > 0) {
      html += `<div class="chat-cites" style="margin-top:0;margin-bottom:6px;">${toolsUsed.map(t =>
        `<span class="chat-cite-pill" style="opacity:0.85;">🔧 ${escHtml(t)}</span>`
      ).join('')}</div>`;
    }
    html += escHtml(content);
    if (Array.isArray(citations) && citations.length > 0) {
      html += `<div class="chat-cites">${citations.slice(0, 4).map(c =>
        `<span class="chat-cite-pill" title="${escHtml(c.perihal || '')}">📄 ${escHtml(c.nomor_naskah || c.doc_id)} (${c.score})</span>`
      ).join('')}</div>`;
    }
    div.innerHTML = html;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  async function loadHistory() {
    const box = $('chat-messages');
    if (!box) return;
    try {
      const res = await apiJson('/api/rag/history');
      box.innerHTML = '';
      const msgs = res.messages || [];
      if (msgs.length === 0) {
        appendMessage('assistant', 'Halo! Saya Asisten AI SIDIA. Tanyakan apa saja tentang isi PDF surat, disposisi, rangkaian memo yang saling berbalasan, atau status tindak lanjut proyek.');
      } else {
        msgs.forEach(m => appendMessage(m.role, m.content, m.citations));
      }
    } catch {}
  }

  async function sendQuestion(text) {
    const q = String(text || '').trim();
    if (!q) return;
    const input = $('chat-input');
    const sendBtn = $('chat-send');
    if (input) input.value = '';
    appendMessage('user', q);

    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = '...'; }
    try {
      const res = await apiJson('/api/rag/ask', 'POST', { question: q });
      if (res.ok) {
        appendMessage('assistant', res.reply, res.citations, res.toolsUsed);
      } else {
        appendMessage('assistant', `⚠ ${res.message || 'Gagal memproses pertanyaan'}`);
      }
    } catch (err) {
      appendMessage('assistant', `⚠ Gagal menghubungi server: ${err.message}`);
    } finally {
      if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = 'Kirim'; }
    }
  }

  function init() {
    const fab = $('chat-fab');
    const widget = $('chat-widget');
    if (!fab || !widget) return;

    fab.onclick = () => {
      const opened = widget.classList.toggle('open');
      if (opened) {
        loadHistory();
        if ($('chat-input')) $('chat-input').focus();
      }
    };

    if ($('chat-close')) $('chat-close').onclick = () => widget.classList.remove('open');
    if ($('chat-clear')) {
      $('chat-clear').onclick = async () => {
        await apiJson('/api/rag/history', 'DELETE');
        loadHistory();
      };
    }

    if ($('chat-send')) {
      $('chat-send').onclick = () => sendQuestion($('chat-input').value);
    }
    if ($('chat-input')) {
      $('chat-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendQuestion($('chat-input').value);
        }
      });
    }

    document.querySelectorAll('.chat-chip').forEach(chip => {
      chip.addEventListener('click', () => sendQuestion(chip.textContent));
    });
  }

  return { init };
})();
