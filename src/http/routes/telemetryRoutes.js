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
    searchDocumentVectors,
    getDocumentVectorGraph
} = require('../../../db');
const { DATA_DIR } = require('../../db/connection');
const { createEmbedding } = require('../../../llmService');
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
