/**
 * Agentic Tool Definitions & Executors for SIDIA Hermes-Style RAG Chatbot
 * Allows the LLM to autonomously query SQLite, Vector DB, PDF contents, and Case Threads.
 */

const { getDb } = require('../db/connection');
const { getAppSettings } = require('../repositories/settingsRepo');
const { getRecentTelemetryFeed, getDocumentDetail } = require('../repositories/documentRepo');
const { searchDocumentVectors, saveDocumentPdfAndChunks } = require('../repositories/vectorRepo');
const { listThreads, updateThread } = require('../repositories/threadRepo');
const { createEmbedding } = require('../../llmService');

const AGENT_TOOLS = [
    {
        name: 'get_database_stats',
        description: 'Mengambil statistik real-time database SIDIA: jumlah dokumen, PDF tersimpan, jumlah chunk, jumlah data yang sudah ter-embed di Vector DB, model embedding aktif, dan ringkasan status proyek/thread.',
        parameters: { type: 'object', properties: {} }
    },
    {
        name: 'search_vector_documents',
        description: 'Mencari dokumen, isi PDF, disposisi, atau feedback staff di Vector DB menggunakan pencarian semantik (cosine similarity) dan keyword.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Kata kunci atau kalimat pertanyaan untuk dicari di Vector DB' },
                limit: { type: 'integer', description: 'Jumlah maksimal hasil (default 6)' }
            },
            required: ['query']
        }
    },
    {
        name: 'list_recent_documents',
        description: 'Menampilkan daftar dokumen terbaru yang sudah di-crawl beserta nomor naskah, perihal, status PDF, dan jumlah chunk ter-embed.',
        parameters: {
            type: 'object',
            properties: {
                limit: { type: 'integer', description: 'Jumlah dokumen yang ditampilkan (default 15)' }
            }
        }
    },
    {
        name: 'get_document_detail',
        description: 'Membaca detail LENGKAP sebuah dokumen berdasarkan doc_id: disposisi utama, detail disposisi, feedback staff lain, disposisi staff lain, teks Full PDF, balasan LLM, dan chunks.',
        parameters: {
            type: 'object',
            properties: {
                doc_id: { type: 'string', description: 'ID dokumen (misal: obj_40e03d...)' }
            },
            required: ['doc_id']
        }
    },
    {
        name: 'list_project_threads',
        description: 'Menampilkan daftar proyek / rangkaian memo yang saling berkaitan atau berbalasan beserta status penyelesaiannya (OPEN, IN_PROGRESS, WAITING_REPLY, DONE).',
        parameters: {
            type: 'object',
            properties: {
                status: { type: 'string', description: 'Opsional filter status: OPEN, IN_PROGRESS, WAITING_REPLY, atau DONE' }
            }
        }
    },
    {
        name: 'update_thread_status',
        description: 'Mengubah status penyelesaian atau catatan tindak lanjut pada sebuah thread/proyek (misal menandai permasalahan sudah DONE / Selesai).',
        parameters: {
            type: 'object',
            properties: {
                thread_id: { type: 'string', description: 'ID thread (misal: thr_xxxx)' },
                status: { type: 'string', description: 'Status baru: OPEN, IN_PROGRESS, WAITING_REPLY, atau DONE' },
                action_notes: { type: 'string', description: 'Catatan tindak lanjut opsional' }
            },
            required: ['thread_id', 'status']
        }
    },
    {
        name: 'reembed_missing_documents',
        description: 'Menjalankan proses embedding ke Vector DB untuk dokumen yang belum memiliki vektor embedding.',
        parameters: { type: 'object', properties: {} }
    }
];

async function executeAgentTool(name, args = {}, settings = null) {
    const cfg = settings || getAppSettings();

    if (name === 'get_database_stats') {
        const feed = getRecentTelemetryFeed(10);
        const threads = listThreads();
        const threadCounts = { OPEN: 0, IN_PROGRESS: 0, WAITING_REPLY: 0, DONE: 0 };
        for (const t of threads) if (threadCounts[t.status] !== undefined) threadCounts[t.status]++;
        const db = getDb();
        const dims = db ? db.prepare('SELECT DISTINCT embedding_model, embedding_dim FROM document_chunks WHERE embedding_json IS NOT NULL').all() : [];
        return {
            summary: feed.summary,
            embedding_config: { provider: cfg.embedding_provider, model: cfg.embedding_model },
            stored_embeddings: dims,
            threads_summary: { total: threads.length, by_status: threadCounts }
        };
    }

    if (name === 'search_vector_documents') {
        const q = String(args.query || '').trim();
        const limit = Math.min(Number(args.limit) || 6, 15);
        let emb = null;
        try { emb = await createEmbedding(q, cfg); } catch {}
        const results = searchDocumentVectors(emb, limit, null, q);
        return { mode: emb ? 'vector_cosine' : 'keyword_fallback', count: results.length, results };
    }

    if (name === 'list_recent_documents') {
        const feed = getRecentTelemetryFeed(Math.min(Number(args.limit) || 15, 30));
        return { count: feed.documents.length, documents: feed.documents };
    }

    if (name === 'get_document_detail') {
        const detail = getDocumentDetail(args.doc_id);
        if (!detail) return { error: `Dokumen ${args.doc_id} tidak ditemukan` };
        return {
            id: detail.id,
            nomor_naskah: detail.nomor_naskah,
            perihal: detail.perihal,
            pengirim: detail.pengirim,
            tanggal: detail.tanggal,
            status: detail.status,
            disposisi: detail.disposisi,
            detail_disposisi: detail.detail_disposisi,
            feedback_staff_lain: detail.feedback_staff_lain,
            disposisi_staff_lain: detail.disposisi_staff_lain,
            pdf_pages: detail.pdf_pages,
            pdf_extractor: detail.pdf_extractor,
            pdf_text_excerpt: detail.pdf_text ? String(detail.pdf_text).slice(0, 3500) : null,
            llm_reply: detail.llm_reply,
            chunks_count: (detail.chunks || []).length
        };
    }

    if (name === 'list_project_threads') {
        const threads = listThreads(args.status || null);
        return { count: threads.length, threads: threads.slice(0, 20) };
    }

    if (name === 'update_thread_status') {
        const updated = updateThread(args.thread_id, {
            status: args.status,
            action_notes: args.action_notes
        });
        return { ok: true, thread: updated };
    }

    if (name === 'reembed_missing_documents') {
        const db = getDb();
        const docs = db.prepare(`
            SELECT d.id, d.account_id, d.nomor_naskah, d.perihal, d.pengirim, d.tanggal,
                   d.disposisi_json, d.detail_disposisi_json, d.feedback_others_json, d.pdf_text
            FROM documents d
            WHERE NOT EXISTS (SELECT 1 FROM document_chunks c WHERE c.doc_id = d.id AND c.embedding_json IS NOT NULL)
            LIMIT 20
        `).all();
        let embedded = 0;
        for (const d of docs) {
            const text = `ID: ${d.id}\nNomor: ${d.nomor_naskah || '-'}\nPerihal: ${d.perihal || '-'}\nDisposisi: ${d.disposisi_json || '{}'}\nDetail: ${d.detail_disposisi_json || '[]'}\nFeedback: ${d.feedback_others_json || '[]'}\nPDF: ${String(d.pdf_text || '').slice(0, 2500)}`;
            const emb = await createEmbedding(text, cfg);
            if (emb && emb.length > 0) {
                saveDocumentPdfAndChunks(d.id, d.account_id, {}, [{ index: 0, source_type: 'disposisi', content: text, embedding: emb, embedding_model: cfg.embedding_model }]);
                embedded++;
            }
        }
        return { checked: docs.length, embedded };
    }

    return { error: `Unknown tool: ${name}` };
}

module.exports = {
    AGENT_TOOLS,
    executeAgentTool
};
