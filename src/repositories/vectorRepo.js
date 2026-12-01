/**
 * Vector Chunk & Similarity Search Repository (SQLite + sqlite-vec)
 */

const { getDb, isVecLoaded, safeJsonParse } = require('../db/connection');

function cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length || a.length === 0) return -1;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom === 0 ? 0 : dot / denom;
}

function saveDocumentPdfAndChunks(docId, accountId, pdfInfo = {}, chunks = []) {
    if (!docId) return;
    const db = getDb();
    if (!db) return;

    try {
        db.prepare(`
            UPDATE documents
            SET pdf_path = COALESCE(?, pdf_path),
                pdf_sha256 = COALESCE(?, pdf_sha256),
                pdf_pages = COALESCE(?, pdf_pages),
                pdf_extractor = COALESCE(?, pdf_extractor),
                pdf_text = COALESCE(?, pdf_text),
                updated_at = datetime('now')
            WHERE id = ?
        `).run(
            pdfInfo.pdf_path || null,
            pdfInfo.pdf_sha256 || null,
            pdfInfo.pdf_pages || null,
            pdfInfo.pdf_extractor || null,
            pdfInfo.pdf_text || null,
            docId
        );

        if (!Array.isArray(chunks) || chunks.length === 0) return;

        const oldChunkIds = db.prepare('SELECT id FROM document_chunks WHERE doc_id = ?').all(docId).map(r => r.id);
        if (isVecLoaded() && oldChunkIds.length > 0) {
            for (const cid of oldChunkIds) {
                try { db.prepare('DELETE FROM document_vectors WHERE chunk_id = ?').run(cid); } catch {}
            }
        }
        db.prepare('DELETE FROM document_chunks WHERE doc_id = ?').run(docId);

        const insertChunk = db.prepare(`
            INSERT INTO document_chunks (doc_id, account_id, chunk_index, source_type, content, metadata_json, embedding_json, embedding_model, embedding_dim)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const ch of chunks) {
            const emb = Array.isArray(ch.embedding) ? ch.embedding : null;
            const info = insertChunk.run(
                docId,
                accountId || process.env.SIDIA_ACCOUNT_ID || null,
                ch.index !== undefined ? ch.index : 0,
                ch.source_type || 'pdf',
                ch.content || '',
                JSON.stringify(ch.metadata || {}),
                emb ? JSON.stringify(emb) : null,
                ch.embedding_model || null,
                emb ? emb.length : null
            );

            if (isVecLoaded() && emb && emb.length === 768) {
                try {
                    const f32 = new Float32Array(emb);
                    db.prepare('INSERT OR REPLACE INTO document_vectors (chunk_id, embedding) VALUES (?, ?)')
                        .run(BigInt(info.lastInsertRowid), new Uint8Array(f32.buffer));
                } catch {}
            }
        }
    } catch {}
}

function searchDocumentVectors(queryEmbedding, limit = 8, accountId = null, textFallback = '') {
    const db = getDb();
    if (!db) return [];

    if (Array.isArray(queryEmbedding) && queryEmbedding.length > 0) {
        try {
            const baseSql = `
                SELECT c.id, c.doc_id, c.account_id, c.source_type, c.content, c.embedding_json,
                       d.nomor_naskah, d.perihal, d.pengirim, d.tanggal, d.menu, d.llm_reply, d.pdf_path
                FROM document_chunks c
                LEFT JOIN documents d ON d.id = c.doc_id
                WHERE c.embedding_json IS NOT NULL
            `;
            const rows = accountId
                ? db.prepare(`${baseSql} AND c.account_id = ?`).all(accountId)
                : db.prepare(baseSql).all();

            const scored = [];
            for (const row of rows) {
                const emb = safeJsonParse(row.embedding_json, null);
                if (emb && emb.length === queryEmbedding.length) {
                    scored.push({
                        chunk_id: row.id,
                        doc_id: row.doc_id,
                        account_id: row.account_id,
                        source_type: row.source_type,
                        content: row.content,
                        score: Number(cosineSimilarity(queryEmbedding, emb).toFixed(4)),
                        nomor_naskah: row.nomor_naskah,
                        perihal: row.perihal,
                        pengirim: row.pengirim,
                        tanggal: row.tanggal,
                        menu: row.menu,
                        llm_reply: row.llm_reply,
                        has_pdf: !!row.pdf_path
                    });
                }
            }
            scored.sort((a, b) => b.score - a.score);
            if (scored.length > 0) return scored.slice(0, limit);
        } catch {}
    }

    if (textFallback && textFallback.trim()) {
        const q = `%${textFallback.trim()}%`;
        try {
            const rows = db.prepare(`
                SELECT c.id as chunk_id, c.doc_id, c.account_id, c.source_type, c.content,
                       d.nomor_naskah, d.perihal, d.pengirim, d.tanggal, d.menu, d.llm_reply, d.pdf_path
                FROM document_chunks c
                LEFT JOIN documents d ON d.id = c.doc_id
                WHERE c.content LIKE ? OR d.perihal LIKE ? OR d.nomor_naskah LIKE ?
                ORDER BY c.id DESC LIMIT ?
            `).all(q, q, q, limit);
            if (rows.length > 0) return rows.map(r => ({ ...r, score: 0.75, has_pdf: !!r.pdf_path }));

            const docRows = db.prepare(`
                SELECT id as doc_id, account_id, nomor_naskah, perihal, pengirim, tanggal, menu, llm_reply, pdf_path,
                       COALESCE(pdf_text, perihal, nomor_naskah, '') as content
                FROM documents
                WHERE perihal LIKE ? OR nomor_naskah LIKE ? OR pengirim LIKE ? OR pdf_text LIKE ? OR disposisi_json LIKE ?
                ORDER BY updated_at DESC LIMIT ?
            `).all(q, q, q, q, q, limit);
            return docRows.map(r => ({
                chunk_id: null,
                doc_id: r.doc_id,
                account_id: r.account_id,
                source_type: 'document',
                content: String(r.content || '').slice(0, 400),
                score: 0.7,
                nomor_naskah: r.nomor_naskah,
                perihal: r.perihal,
                pengirim: r.pengirim,
                tanggal: r.tanggal,
                menu: r.menu,
                llm_reply: r.llm_reply,
                has_pdf: !!r.pdf_path
            }));
        } catch {}
    }

    return [];
}

module.exports = {
    saveDocumentPdfAndChunks,
    searchDocumentVectors
};
