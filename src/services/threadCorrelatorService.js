/**
 * Memo Correlation & Auto-Threading Pipeline
 * Detects related or replying memos via:
 *   1. Reference number matching inside perihal / PDF text / disposisi
 *   2. Normalized subject (perihal) similarity (stripping Re:/Balasan/Tindak Lanjut)
 *   3. Vector cosine similarity (>= 0.78) from sqlite-vec / document_chunks
 */

const { getDb, safeJsonParse } = require('../db/connection');
const {
    createThread,
    updateThread,
    linkDocumentToThread,
    findThreadByDocId
} = require('../repositories/threadRepo');
const { searchDocumentVectors } = require('../repositories/vectorRepo');

function buildHumanReadableTitle(doc) {
    if (!doc) return 'Naskah Dinas Baru';
    const nomor = (doc.nomor_naskah || '').trim();
    const perihal = (doc.perihal || '').trim();
    if (nomor && perihal) return `${nomor} — ${perihal}`.slice(0, 140);
    if (perihal) return perihal.slice(0, 140);
    if (nomor) return nomor.slice(0, 140);

    const disp = safeJsonParse(doc.disposisi_json, {}) || {};
    const detail = safeJsonParse(doc.detail_disposisi_json, []) || [];
    const dari = (disp.dari || (detail[0] && detail[0].dari) || doc.pengirim || '').trim();
    const pesan = (disp.pesan || (detail[0] && detail[0].pesan) || '').replace(/\s*Date\s+\d.*$/i, '').trim();
    const tgl = (doc.tanggal || disp.date || '').trim();

    if (pesan && dari) return `${pesan} — ${dari}${tgl ? ` (${tgl})` : ''}`.slice(0, 140);
    if (pesan) return `Disposisi: ${pesan}${tgl ? ` (${tgl})` : ''}`.slice(0, 140);
    if (dari) return `Naskah dari ${dari}${tgl ? ` (${tgl})` : ''}`.slice(0, 140);
    return `Naskah Masuk${tgl ? ` (${tgl})` : ''}`;
}

function normalizeSubject(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/^(re|fwd|fw|balasan|tindak\s*lanjut|jawaban|konfirmasi|undangan)\s*[:\-]?\s*/gi, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function subjectOverlapScore(a, b) {
    const tokA = new Set(normalizeSubject(a).split(' ').filter(w => w.length >= 3));
    const tokB = new Set(normalizeSubject(b).split(' ').filter(w => w.length >= 3));
    if (tokA.size === 0 || tokB.size === 0) return 0;
    let common = 0;
    for (const w of tokA) if (tokB.has(w)) common++;
    return common / Math.max(tokA.size, tokB.size);
}

/**
 * Correlate a single document against existing documents/threads
 */
function correlateDocumentToThread(docId, queryEmbedding = null) {
    const db = getDb();
    if (!db || !docId) return null;

    const existingThreadId = findThreadByDocId(docId);
    if (existingThreadId) return { threadId: existingThreadId, action: 'already_linked' };

    const doc = db.prepare(`
        SELECT id, nomor_naskah, perihal, pengirim, tanggal, pdf_text, disposisi_json
        FROM documents WHERE id = ?
    `).get(docId);
    if (!doc) return null;

    const haystack = `${doc.perihal || ''} ${doc.pdf_text || ''} ${doc.disposisi_json || ''}`.toLowerCase();
    const isReplyLike = /(balasan|menindaklanjuti|tindak\s*lanjut|merujuk|menjawab|sehubungan\s+dengan)/i.test(haystack);

    let matchedDocId = null;
    let matchedScore = 0;
    let relationType = isReplyLike ? 'reply' : 'related';

    // 1. Check explicit nomor_naskah reference or subject overlap against prior documents
    const others = db.prepare(`
        SELECT id, nomor_naskah, perihal FROM documents
        WHERE id != ? ORDER BY updated_at DESC LIMIT 150
    `).all(docId);

    for (const other of others) {
        if (other.nomor_naskah && other.nomor_naskah.length >= 5 && haystack.includes(other.nomor_naskah.toLowerCase())) {
            matchedDocId = other.id;
            matchedScore = 0.98;
            relationType = 'reply';
            break;
        }
        const subScore = subjectOverlapScore(doc.perihal, other.perihal);
        if (subScore >= 0.65 && subScore > matchedScore) {
            matchedDocId = other.id;
            matchedScore = Number(subScore.toFixed(2));
        }
    }

    // 2. Vector similarity correlation if no strong lexical/reference match yet
    if (!matchedDocId && Array.isArray(queryEmbedding) && queryEmbedding.length > 0) {
        const hits = searchDocumentVectors(queryEmbedding, 5, null, '');
        const best = hits.find(h => h.doc_id && h.doc_id !== docId && h.score >= 0.78);
        if (best) {
            matchedDocId = best.doc_id;
            matchedScore = best.score;
        }
    }

    if (matchedDocId) {
        let targetThreadId = findThreadByDocId(matchedDocId);
        if (!targetThreadId) {
            const parentDoc = db.prepare('SELECT id, nomor_naskah, perihal, pengirim, tanggal, disposisi_json, detail_disposisi_json FROM documents WHERE id = ?').get(matchedDocId);
            const bestTitle = (doc.nomor_naskah || doc.perihal) ? buildHumanReadableTitle(doc) : buildHumanReadableTitle(parentDoc);
            const created = createThread({
                title: bestTitle,
                summary: `Terdeteksi otomatis dari relasi memo (${parentDoc?.nomor_naskah || 'Naskah 1'} ↔ ${doc.nomor_naskah || 'Naskah 2'})`,
                status: 'IN_PROGRESS',
                priority: 'MEDIUM',
                pic: parentDoc?.pengirim || doc.pengirim || ''
            });
            targetThreadId = created.id;
            linkDocumentToThread(targetThreadId, matchedDocId, 'origin', 1.0);
        } else {
            // Upgrade thread title if it currently uses a raw obj_ ID and new doc has human-readable nomor/perihal
            const existingThr = db.prepare('SELECT title FROM case_threads WHERE id = ?').get(targetThreadId);
            if (existingThr && /obj_[a-f0-9]{8,}/i.test(existingThr.title || '') && (doc.nomor_naskah || doc.perihal)) {
                updateThread(targetThreadId, { title: buildHumanReadableTitle(doc) });
            }
        }
        linkDocumentToThread(targetThreadId, docId, relationType, matchedScore);
        return { threadId: targetThreadId, action: 'linked', relationType, score: matchedScore };
    }

    // 3. Create a fresh OPEN thread with a human-readable title
    const created = createThread({
        title: buildHumanReadableTitle(doc),
        summary: `Naskah awal: ${doc.nomor_naskah || doc.tanggal || 'Naskah Masuk'} (${doc.pengirim || '-'})`,
        status: 'OPEN',
        priority: 'MEDIUM',
        pic: doc.pengirim || ''
    });
    linkDocumentToThread(created.id, docId, 'origin', 1.0);
    return { threadId: created.id, action: 'created_new' };
}

/**
 * Batch auto-correlate all unlinked documents in SQLite
 */
function autoCorrelateAllDocuments() {
    const db = getDb();
    if (!db) return { processed: 0, linked: 0, created: 0 };
    const docs = db.prepare('SELECT id FROM documents ORDER BY created_at ASC').all();
    let linked = 0, created = 0;
    for (const d of docs) {
        const res = correlateDocumentToThread(d.id, null);
        if (res && res.action === 'linked') linked++;
        else if (res && res.action === 'created_new') created++;
    }
    return { processed: docs.length, linked, created };
}

module.exports = {
    correlateDocumentToThread,
    autoCorrelateAllDocuments
};
