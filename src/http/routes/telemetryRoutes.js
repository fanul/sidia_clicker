/**
 * Real-Telemetry Feed, Document Inspector & Vector Search Routes
 */

const fs = require('fs');
const path = require('path');
const {
    getAppSettings,
    getRecentTelemetryFeed,
    getDocumentDetail,
    deleteDocuments,
    saveDocumentPdfAndChunks,
    searchDocumentVectors,
    getDocumentVectorGraph
} = require('../../../db');
const { getDb, DATA_DIR } = require('../../db/connection');
const { createEmbedding } = require('../../../llmService');
const { runPdfWorker } = require('../../../pdfDownloader');
const { correlateDocumentToThread } = require('../../services/threadCorrelatorService');
const { extractDocumentKnowledgeGraph, saveDocumentGraph } = require('../../services/graphRagService');
const { sendJson, readBody } = require('../helpers');

const PDF_ROOT = path.resolve(DATA_DIR, 'pdfs');

async function handleTelemetryRoutes(req, res, url, pool) {
    if (req.method === 'GET' && url === '/api/telemetry/feed') {
        return sendJson(res, 200, {
            ...getRecentTelemetryFeed(25),
            pool: pool.getStatus()
        });
    }

    if (req.method === 'POST' && url === '/api/documents/bulk-delete') {
        const body = await readBody(req);
        const ids = Array.isArray(body.ids) ? body.ids : [];
        if (ids.length === 0) return sendJson(res, 400, { ok: false, message: 'Pilih minimal 1 dokumen untuk dihapus' });
        const result = deleteDocuments(ids);
        return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && url === '/api/documents/reembed') {
        const body = await readBody(req);
        const db = getDb();
        const settings = getAppSettings();
        const ids = Array.isArray(body.ids) && body.ids.length > 0 ? body.ids : null;
        const docs = ids
            ? ids.map(id => db.prepare('SELECT * FROM documents WHERE id = ?').get(id)).filter(Boolean)
            : db.prepare('SELECT * FROM documents ORDER BY updated_at DESC LIMIT 30').all();

        let processedDocs = 0;
        let totalEmbedded = 0;
        for (const d of docs) {
            let pdfText = d.pdf_text || '';
            let pdfPages = d.pdf_pages || 0;
            let pdfExtractor = d.pdf_extractor || null;
            let pdfPath = d.pdf_path || null;
            let pdfChunks = [];

            if (pdfPath && fs.existsSync(pdfPath)) {
                try {
                    const ext = await runPdfWorker(pdfPath, settings.pdf_extractor_engine || 'auto');
                    if (ext && ext.ok) {
                        pdfText = ext.text || pdfText;
                        pdfPages = ext.pages || pdfPages;
                        pdfExtractor = ext.extractor || pdfExtractor;
                        pdfPath = ext.clean_pdf_path || pdfPath;
                        pdfChunks = Array.isArray(ext.chunks) ? ext.chunks : [];
                    }
                } catch {}
            }

            const dispSummary = [
                `Nomor Naskah: ${d.nomor_naskah || '-'}`,
                `Perihal: ${d.perihal || '-'}`,
                `Pengirim: ${d.pengirim || '-'}`,
                `Tanggal: ${d.tanggal || '-'}`,
                `Disposisi: ${d.disposisi_json || '{}'}`,
                `Detail Disposisi: ${d.detail_disposisi_json || '[]'}`,
                `Feedback Staff: ${d.feedback_others_json || '[]'}`
            ].join('\n');

            const chunksToEmbed = [{ index: 0, source_type: 'disposisi', content: dispSummary }];
            if (pdfChunks.length > 0) {
                pdfChunks.slice(0, 150).forEach((ch, idx) => {
                    chunksToEmbed.push({ index: idx + 1, source_type: 'pdf', content: ch.content });
                });
            } else if (pdfText) {
                const step = 1200;
                for (let s = 0, idx = 1; s < pdfText.length && idx <= 150; s += step, idx++) {
                    chunksToEmbed.push({ index: idx, source_type: 'pdf', content: pdfText.slice(s, s + step) });
                }
            }

            const finalChunks = [];
            for (const ch of chunksToEmbed) {
                const emb = await createEmbedding(ch.content, settings);
                if (Array.isArray(emb) && emb.length > 0) totalEmbedded++;
                finalChunks.push({
                    ...ch,
                    embedding: emb,
                    embedding_model: emb ? settings.embedding_model : null
                });
            }

            saveDocumentPdfAndChunks(d.id, d.account_id, {
                pdf_path: pdfPath,
                pdf_pages: pdfPages,
                pdf_extractor: pdfExtractor,
                pdf_text: pdfText
            }, finalChunks);

            try {
                const primaryEmb = finalChunks.find(c => Array.isArray(c.embedding))?.embedding || null;
                correlateDocumentToThread(d.id, primaryEmb);
            } catch {}

            try {
                const kg = await extractDocumentKnowledgeGraph({ ...d, pdf_text: pdfText }, settings);
                if (kg) saveDocumentGraph(d.id, kg);
            } catch {}
            processedDocs++;
        }

        return sendJson(res, 200, {
            ok: true,
            processedDocs,
            totalEmbedded,
            model: settings.embedding_model
        });
    }

    const docSubMatch = url.match(/^\/api\/documents\/([^\/]+)\/(pdf|vector-graph)$/);
    if (docSubMatch && req.method === 'GET') {
        const docId = decodeURIComponent(docSubMatch[1]);
        const sub = docSubMatch[2];

        if (sub === 'vector-graph') {
            return sendJson(res, 200, { ok: true, graph: getDocumentVectorGraph(docId) });
        }

        if (sub === 'pdf') {
            const detail = getDocumentDetail(docId);
            if (!detail || !detail.pdf_path) {
                return sendJson(res, 404, { ok: false, message: 'PDF tidak tersedia untuk dokumen ini' });
            }
            const resolved = path.resolve(detail.pdf_path);
            if (!resolved.startsWith(PDF_ROOT + path.sep) || !fs.existsSync(resolved)) {
                return sendJson(res, 404, { ok: false, message: 'File PDF tidak ditemukan di disk' });
            }
            const filename = path.basename(resolved).replace(/"/g, '');
            res.writeHead(200, {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `inline; filename="${filename}"`,
                'X-Content-Type-Options': 'nosniff',
                'X-Frame-Options': 'SAMEORIGIN'
            });
            fs.createReadStream(resolved).pipe(res);
            return;
        }
    }

    const docMatch = url.match(/^\/api\/documents\/([^\/]+)$/);
    if (docMatch && req.method === 'GET') {
        const detail = getDocumentDetail(decodeURIComponent(docMatch[1]));
        if (!detail) return sendJson(res, 404, { ok: false, message: 'Dokumen tidak ditemukan' });
        return sendJson(res, 200, { ok: true, document: detail });
    }
    if (docMatch && req.method === 'DELETE') {
        const result = deleteDocuments([decodeURIComponent(docMatch[1])]);
        return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && url === '/api/vector/search') {
        const body = await readBody(req);
        const query = String(body.query || '').trim();
        if (!query) return sendJson(res, 400, { ok: false, message: 'Query pencarian wajib diisi' });

        const settings = getAppSettings();
        let queryEmbedding = null;
        try { queryEmbedding = await createEmbedding(query, settings); } catch {}
        const results = searchDocumentVectors(queryEmbedding, body.limit || 10, body.accountId || null, query);
        return sendJson(res, 200, {
            ok: true,
            mode: queryEmbedding ? 'vector_cosine' : 'keyword_fallback',
            results
        });
    }

    return false;
}

module.exports = { handleTelemetryRoutes };
