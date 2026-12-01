/**
 * Hermes-Style Agentic RAG Chatbot & AI Thread Resolution Analyzer
 * Uses native Tool Calling (OpenAI-compatible & Gemini) so the LLM can autonomously
 * inspect Vector DB stats, search embedded chunks, read full document details, and update threads.
 */

const { getAppSettings } = require('../repositories/settingsRepo');
const { getThread, updateThread, saveChatMessage, getChatHistory } = require('../repositories/threadRepo');
const { callChatCompletion, callChatWithTools } = require('../../llmService');
const { AGENT_TOOLS, executeAgentTool } = require('./agentTools');

const SYSTEM_PROMPT = [
    'Anda adalah SIDIA AI Agent (bergaya asisten otonom Hermes) untuk sistem persuratan BPJS Ketenagakerjaan.',
    'Anda memiliki akses LANGSUNG ke tools untuk memeriksa statistik Vector DB, mencari dokumen/PDF ter-embed secara semantik, membaca detail lengkap disposisi & feedback staff lain, memeriksa rangkaian memo berbalasan (threads), serta memperbarui status proyek.',
    'SELALU panggil tool yang relevan terlebih dahulu sebelum menjawab pertanyaan tentang data, jumlah embedding, isi surat, atau status tindak lanjut — jangan pernah menebak atau bilang data tidak tersedia sebelum mengecek tool!',
    'Jawab dalam bahasa Indonesia yang jelas, lengkap, terstruktur, dan sertakan Nomor Naskah / ID dokumen yang relevan.'
].join(' ');

async function askKnowledgeBase(question, sessionId = 'default') {
    const cleanQ = String(question || '').trim();
    if (!cleanQ) throw new Error('Pertanyaan tidak boleh kosong');

    const settings = getAppSettings();
    const recentHistory = getChatHistory(sessionId, 8);
    saveChatMessage('user', cleanQ, [], sessionId);

    const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
    for (const h of recentHistory) {
        if (h.role === 'user' || h.role === 'assistant') {
            messages.push({ role: h.role, content: String(h.content || '').slice(0, 1200) });
        }
    }
    messages.push({ role: 'user', content: cleanQ });

    const toolsUsed = [];
    const citationsMap = new Map();
    let finalReply = '';
    let usedModel = null;

    try {
        for (let step = 0; step < 5; step++) {
            const turn = await callChatWithTools({
                messages,
                tools: AGENT_TOOLS,
                settings
            });
            usedModel = turn.model;

            if (!turn.toolCalls || turn.toolCalls.length === 0) {
                finalReply = turn.text;
                break;
            }

            messages.push({ role: 'assistant', content: turn.text || '', tool_calls: turn.toolCalls });

            for (const tc of turn.toolCalls) {
                toolsUsed.push(tc.name);
                const result = await executeAgentTool(tc.name, tc.args, settings);

                // Collect citations from tool outputs automatically
                if (result && Array.isArray(result.results)) {
                    for (const r of result.results) {
                        if (r.doc_id) {
                            citationsMap.set(r.doc_id, {
                                doc_id: r.doc_id,
                                nomor_naskah: r.nomor_naskah || r.doc_id,
                                perihal: r.perihal || '-',
                                score: r.score || 1
                            });
                        }
                    }
                } else if (result && result.id) {
                    citationsMap.set(result.id, {
                        doc_id: result.id,
                        nomor_naskah: result.nomor_naskah || result.id,
                        perihal: result.perihal || '-',
                        score: 1
                    });
                }

                messages.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    name: tc.name,
                    result
                });
            }
        }

        if (!finalReply) {
            // Final synthesis turn without further tool calls
            const last = await callChatWithTools({ messages, tools: [], settings });
            finalReply = last.text || 'Selesai memproses permintaan Anda.';
            usedModel = last.model;
        }
    } catch (err) {
        // Fallback if provider/model does not support native tool calling: pre-fetch stats + search and answer directly
        try {
            const stats = await executeAgentTool('get_database_stats', {}, settings);
            const search = await executeAgentTool('search_vector_documents', { query: cleanQ, limit: 5 }, settings);
            const threads = await executeAgentTool('list_project_threads', {}, settings);
            toolsUsed.push('get_database_stats', 'search_vector_documents', 'list_project_threads');
            (search.results || []).forEach(r => {
                if (r.doc_id) citationsMap.set(r.doc_id, { doc_id: r.doc_id, nomor_naskah: r.nomor_naskah || r.doc_id, perihal: r.perihal || '-', score: r.score });
            });
            const fallbackPrompt = `Pertanyaan: ${cleanQ}\n\nStatistik DB:\n${JSON.stringify(stats, null, 2)}\n\nHasil Pencarian Vector:\n${JSON.stringify(search.results || [], null, 2)}\n\nThreads:\n${JSON.stringify((threads.threads || []).slice(0, 8), null, 2)}`;
            const res = await callChatCompletion(SYSTEM_PROMPT, fallbackPrompt, settings);
            finalReply = res.text;
            usedModel = res.model;
        } catch (fallbackErr) {
            finalReply = `⚠️ Gagal menghubungi LLM (${fallbackErr.message}).`;
        }
    }

    const citations = Array.from(citationsMap.values());
    saveChatMessage('assistant', finalReply, citations, sessionId);

    return {
        ok: true,
        reply: finalReply,
        model: usedModel,
        toolsUsed: Array.from(new Set(toolsUsed)),
        citations
    };
}

async function analyzeThreadResolution(threadId) {
    const thread = getThread(threadId);
    if (!thread) throw new Error('Thread tidak ditemukan');

    const settings = getAppSettings();
    const timeline = thread.documents.map((d, idx) => {
        const disp = d.disposisi || {};
        return `${idx + 1}. [${d.relation_type.toUpperCase()}] ${d.nomor_naskah || d.doc_id} (${d.tanggal || '-'})\n` +
            `   Perihal: ${d.perihal || '-'}\n` +
            `   Disposisi: ${disp.dari || d.pengirim || '-'} -> ${disp.kepada || '-'} | Pesan: ${disp.pesan || '-'}\n` +
            `   Balasan/Feedback: ${d.llm_reply || d.doc_status || '-'}`;
    }).join('\n');

    const systemPrompt = 'Anda adalah analis manajemen proyek persuratan. Evaluasi rangkaian memo yang saling berbalasan dan berikan kesimpulan singkat: (1) Ringkasan progres, (2) Rekomendasi status: OPEN / IN_PROGRESS / WAITING_REPLY / DONE, (3) Tindak lanjut berikutnya jika belum selesai. Jawab ringkas dalam bahasa Indonesia (maks 4 kalimat).';
    const userPrompt = `Proyek/Thread: ${thread.title}\nStatus Saat Ini: ${thread.status}\nCatatan Tindak Lanjut: ${thread.action_notes || '-'}\n\nKronologi Memo Terkait:\n${timeline || '(Belum ada memo terhubung)'}`;

    const { text, model } = await callChatCompletion(systemPrompt, userPrompt, settings, { maxTokens: 600 });
    const updated = updateThread(threadId, { ai_conclusion: `[${model}] ${text}` });
    return { ok: true, analysis: text, model, thread: updated };
}

module.exports = {
    askKnowledgeBase,
    analyzeThreadResolution
};
