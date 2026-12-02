/**
 * Document & Telemetry Repository
 */

const fs = require('fs');
const path = require('path');
const { getDb, DATA_DIR, isVecLoaded, safeJsonParse } = require('../db/connection');
const PDF_ROOT = path.resolve(DATA_DIR, 'pdfs');

function extractDocId(url, fallbackText = '') {
    if (!url) return fallbackText ? 'doc_' + Buffer.from(fallbackText).toString('hex').slice(0, 16) : null;
    // Prefer unique /inbox/<id> path segment first (SIDIA's ?obj= first 32 hex chars can share a common prefix/IV across different documents!)
    const inboxMatch = url.match(/\/inbox\/([A-Za-z0-9_-]{6,})/);
    if (inboxMatch) return 'inbox_' + inboxMatch[1];
    const objMatch = url.match(/[?&]obj=([a-f0-9]+)/i);
    if (objMatch) return 'obj_' + objMatch[1];
    return fallbackText ? 'doc_' + Buffer.from(fallbackText).toString('hex').slice(0, 16) : null;
}

function isDocumentResolved(docId) {
    if (!docId) return false;
    const db = getDb();
    if (!db) return false;
    try {
        const row = db.prepare('SELECT status, error_reason FROM documents WHERE id = ?').get(docId);
        if (row && ['PROCESSED', 'SKIPPED_NO_FEEDBACK', 'SKIPPED_READONLY'].includes(row.status)) {
            return { resolved: true, status: row.status, reason: row.error_reason || '' };
        }
        return { resolved: false };
    } catch {
        return { resolved: false };
    }
}

function upsertDocument(docData) {
    if (!docData || !docData.id) return;
    const db = getDb();
    if (!db) return;
    try {
        db.prepare(`
            INSERT INTO documents (id, account_id, menu, nomor_naskah, perihal, pengirim, tanggal, has_font_weight_black, status, row_index, url, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(id) DO UPDATE SET
                account_id = COALESCE(excluded.account_id, documents.account_id),
                menu = COALESCE(excluded.menu, documents.menu),
                nomor_naskah = COALESCE(excluded.nomor_naskah, documents.nomor_naskah),
                perihal = COALESCE(excluded.perihal, documents.perihal),
                pengirim = COALESCE(excluded.pengirim, documents.pengirim),
                tanggal = COALESCE(excluded.tanggal, documents.tanggal),
                has_font_weight_black = COALESCE(excluded.has_font_weight_black, documents.has_font_weight_black),
                row_index = COALESCE(excluded.row_index, documents.row_index),
                url = COALESCE(excluded.url, documents.url),
                updated_at = datetime('now')
        `).run(
            docData.id,
            docData.account_id || process.env.SIDIA_ACCOUNT_ID || null,
            docData.menu || null,
            docData.nomor_naskah || null,
            docData.perihal || null,
            docData.pengirim || null,
            docData.tanggal || null,
            docData.has_font_weight_black !== undefined ? (docData.has_font_weight_black ? 1 : 0) : 1,
            docData.status || 'PENDING',
            docData.row_index !== undefined ? docData.row_index : null,
            docData.url || null
        );
    } catch {}
}

function saveDocumentTelemetry(docId, accountId, telemetry = {}) {
    if (!docId) return;
    const db = getDb();
    if (!db) return;
    try {
        db.prepare(`
            INSERT INTO documents (
                id, account_id, nomor_naskah, perihal, pengirim, tanggal, url,
                disposisi_json, detail_disposisi_json, feedback_others_json,
                disposisi_others_json, telemetry_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            ON CONFLICT(id) DO UPDATE SET
                account_id = COALESCE(excluded.account_id, documents.account_id),
                nomor_naskah = COALESCE(excluded.nomor_naskah, documents.nomor_naskah),
                perihal = COALESCE(excluded.perihal, documents.perihal),
                pengirim = COALESCE(excluded.pengirim, documents.pengirim),
                tanggal = COALESCE(excluded.tanggal, documents.tanggal),
                url = COALESCE(excluded.url, documents.url),
                disposisi_json = excluded.disposisi_json,
                detail_disposisi_json = excluded.detail_disposisi_json,
                feedback_others_json = excluded.feedback_others_json,
                disposisi_others_json = excluded.disposisi_others_json,
                telemetry_json = excluded.telemetry_json,
                updated_at = datetime('now')
        `).run(
            docId,
            accountId || process.env.SIDIA_ACCOUNT_ID || null,
            telemetry.nomor_naskah || null,
            telemetry.perihal || null,
            telemetry.pengirim || (telemetry.disposisi ? telemetry.disposisi.dari : null),
            telemetry.tanggal || (telemetry.disposisi ? telemetry.disposisi.date : null),
            telemetry.url || null,
            JSON.stringify(telemetry.disposisi || {}),
            JSON.stringify(telemetry.detail_disposisi || []),
            JSON.stringify(telemetry.feedback_staff_lain || []),
            JSON.stringify(telemetry.disposisi_staff_lain || []),
            JSON.stringify(telemetry)
        );
    } catch {}
}

function saveDocumentLlmReply(docId, reply, model) {
    if (!docId) return;
    const db = getDb();
    if (!db) return;
    try {
        db.prepare(`UPDATE documents SET llm_reply = ?, llm_model = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(reply || null, model || null, docId);
    } catch {}
}

function markDocumentProcessed(docId, details = {}) {
    if (!docId) return;
    const db = getDb();
    if (!db) return;
    try {
        db.prepare(`UPDATE documents SET status = 'PROCESSED', error_reason = NULL, buttons_json = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(JSON.stringify(details.buttons || []), docId);
    } catch {}
}

function markDocumentSkipped(docId, reason, buttons = []) {
    if (!docId) return;
    const db = getDb();
    if (!db) return;
    try {
        db.prepare(`
            INSERT INTO documents (id, account_id, status, error_reason, buttons_json, updated_at)
            VALUES (?, ?, 'SKIPPED_NO_FEEDBACK', ?, ?, datetime('now'))
            ON CONFLICT(id) DO UPDATE SET
                status = 'SKIPPED_NO_FEEDBACK',
                error_reason = excluded.error_reason,
                buttons_json = excluded.buttons_json,
                updated_at = datetime('now')
        `).run(docId, process.env.SIDIA_ACCOUNT_ID || null, reason || 'No feedback form', JSON.stringify(buttons || []));
    } catch {}
}

function recordPageElements(docId, elements = []) {
    if (!docId || !elements || elements.length === 0) return;
    const db = getDb();
    if (!db) return;
    try {
        const stmt = db.prepare(`
            INSERT INTO doc_elements (doc_id, tag, text, classes, selector, is_visible, attributes_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const el of elements.slice(0, 30)) {
            stmt.run(docId, el.tag || null, el.text ? el.text.slice(0, 100) : null, el.classes || null, el.selector || null, el.is_visible ? 1 : 0, el.attributes ? JSON.stringify(el.attributes) : null);
        }
    } catch {}
}

function getRecentTelemetryFeed(limit = 20) {
    const db = getDb();
    if (!db) return { summary: {}, documents: [] };
    try {
        const docs = db.prepare(`
            SELECT d.id, d.account_id, d.menu, d.nomor_naskah, d.perihal, d.pengirim, d.tanggal,
                   d.status, d.url, d.disposisi_json, d.detail_disposisi_json,
                   d.feedback_others_json, d.disposisi_others_json,
                   d.pdf_path, d.pdf_pages, d.pdf_extractor, d.llm_reply, d.llm_model, d.updated_at,
                   (SELECT COUNT(*) FROM document_chunks c WHERE c.doc_id = d.id) as chunk_count,
                   (SELECT COUNT(*) FROM document_chunks c WHERE c.doc_id = d.id AND c.embedding_json IS NOT NULL) as vector_count
            FROM documents d
            ORDER BY d.updated_at DESC
            LIMIT ?
        `).all(limit);

        const totals = db.prepare(`
            SELECT COUNT(*) as total_docs,
                   SUM(CASE WHEN status = 'PROCESSED' THEN 1 ELSE 0 END) as processed_docs,
                   SUM(CASE WHEN pdf_path IS NOT NULL AND pdf_path != '' THEN 1 ELSE 0 END) as pdf_docs,
                   SUM(CASE WHEN llm_reply IS NOT NULL AND llm_reply != '' THEN 1 ELSE 0 END) as llm_docs
            FROM documents
        `).get();
        const chunkTotals = db.prepare(`
            SELECT COUNT(*) as total_chunks,
                   SUM(CASE WHEN embedding_json IS NOT NULL THEN 1 ELSE 0 END) as total_vectors
            FROM document_chunks
        `).get();

        return {
            summary: {
                total_docs: totals.total_docs || 0,
                processed_docs: totals.processed_docs || 0,
                pdf_docs: totals.pdf_docs || 0,
                llm_docs: totals.llm_docs || 0,
                total_chunks: chunkTotals.total_chunks || 0,
                total_vectors: chunkTotals.total_vectors || 0
            },
            documents: docs.map(d => ({
                id: d.id,
                account_id: d.account_id,
                menu: d.menu,
                nomor_naskah: d.nomor_naskah,
                perihal: d.perihal,
                pengirim: d.pengirim,
                tanggal: d.tanggal,
                status: d.status,
                url: d.url,
                disposisi: safeJsonParse(d.disposisi_json, {}),
                detail_disposisi_count: (safeJsonParse(d.detail_disposisi_json, []) || []).length,
                feedback_others_count: (safeJsonParse(d.feedback_others_json, []) || []).length,
                disposisi_others_count: (safeJsonParse(d.disposisi_others_json, []) || []).length,
                has_pdf: !!d.pdf_path,
                pdf_pages: d.pdf_pages || 0,
                pdf_extractor: d.pdf_extractor || null,
                llm_reply: d.llm_reply || null,
                llm_model: d.llm_model || null,
                chunk_count: d.chunk_count || 0,
                vector_count: d.vector_count || 0,
                updated_at: d.updated_at
            }))
        };
    } catch {
        return { summary: {}, documents: [] };
    }
}

function getDocumentDetail(docId) {
    const db = getDb();
    if (!db || !docId) return null;
    try {
        const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
        if (!d) return null;
        const chunks = db.prepare('SELECT id, chunk_index, source_type, content, embedding_model, embedding_dim FROM document_chunks WHERE doc_id = ? ORDER BY chunk_index ASC').all(docId);
        return {
            ...d,
            disposisi: safeJsonParse(d.disposisi_json, {}),
            detail_disposisi: safeJsonParse(d.detail_disposisi_json, []),
            feedback_staff_lain: safeJsonParse(d.feedback_others_json, []),
            disposisi_staff_lain: safeJsonParse(d.disposisi_others_json, []),
            telemetry: safeJsonParse(d.telemetry_json, {}),
            graph: safeJsonParse(d.graph_json, null),
            chunks
        };
    } catch {
        return null;
    }
}

function deleteDocuments(docIds = []) {
    const db = getDb();
    if (!db || !Array.isArray(docIds) || docIds.length === 0) return { deleted: 0, filesRemoved: 0 };

    let deleted = 0;
    let filesRemoved = 0;

    for (const rawId of docIds) {
        const docId = String(rawId || '').trim();
        if (!docId) continue;

        const row = db.prepare('SELECT id, account_id, pdf_path FROM documents WHERE id = ?').get(docId);

        // 1. Delete sqlite-vec vectors + document_chunks
        const chunkIds = db.prepare('SELECT id FROM document_chunks WHERE doc_id = ?').all(docId).map(r => r.id);
        if (isVecLoaded() && chunkIds.length > 0) {
            for (const cid of chunkIds) {
                try { db.prepare('DELETE FROM document_vectors WHERE chunk_id = ?').run(cid); } catch {}
            }
        }
        db.prepare('DELETE FROM document_chunks WHERE doc_id = ?').run(docId);

        // 2. Delete thread links, page elements, and document record
        try { db.prepare('DELETE FROM thread_documents WHERE doc_id = ?').run(docId); } catch {}
        try { db.prepare('DELETE FROM doc_elements WHERE doc_id = ?').run(docId); } catch {}
        const info = db.prepare('DELETE FROM documents WHERE id = ?').run(docId);
        if (info.changes > 0) deleted++;

        // 3. Remove physical PDF folder/files safely (strictly confined inside data/pdfs)
        const candidateDirs = new Set();
        const safeDocId = docId.replace(/[^a-zA-Z0-9_-]/g, '');
        if (row && row.pdf_path) {
            candidateDirs.add(path.dirname(path.resolve(row.pdf_path)));
        }
        if (row && row.account_id) {
            candidateDirs.add(path.resolve(PDF_ROOT, String(row.account_id).replace(/[^a-zA-Z0-9_-]/g, ''), safeDocId));
        }
        candidateDirs.add(path.resolve(PDF_ROOT, 'default', safeDocId));
        candidateDirs.add(path.resolve(PDF_ROOT, 'acc_default', safeDocId));

        for (const dir of candidateDirs) {
            if (dir.startsWith(PDF_ROOT + path.sep) && dir !== PDF_ROOT && fs.existsSync(dir)) {
                try {
                    fs.rmSync(dir, { recursive: true, force: true });
                    filesRemoved++;
                } catch {}
            }
        }
    }

    return { deleted, filesRemoved };
}

module.exports = {
    extractDocId,
    isDocumentResolved,
    upsertDocument,
    saveDocumentTelemetry,
    saveDocumentLlmReply,
    markDocumentProcessed,
    markDocumentSkipped,
    recordPageElements,
    getRecentTelemetryFeed,
    getDocumentDetail,
    deleteDocuments
};
