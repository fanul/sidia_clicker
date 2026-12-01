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

function extractMeaningfulTopic(content, sourceType, idx) {
    const clean = String(content || '')
        .replace(/\[Halaman\s+\d+\]/gi, '')
        .replace(/Dokumen ID:\s*\S+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean) return sourceType === 'disposisi' ? 'Ringkasan Disposisi' : `Bagian Konteks ${idx + 1}`;

    const knownTopics = [
        [/surat\s+perintah/i, 'Surat Perintah & Dasar'],
        [/memerintahkan|jadwal|batch\s+\d|zoom\s+meeting/i, 'Jadwal & Instruksi Pelaksanaan'],
        [/daftar\s+peserta|lampiran/i, 'Lampiran Daftar Peserta'],
        [/rekomendasi|kap\s+|audit|kaai/i, 'Rekomendasi & Audit'],
        [/rapat|undangan|menghadiri/i, 'Undangan & Kehadiran'],
        [/anggaran|biaya|pembayaran|invoice/i, 'Anggaran & Keuangan'],
        [/ditandatangani\s+secara\s+elektronik|keterangan\s*:/i, 'Ketentuan & Pengesahan'],
        [/disposisi\s+dari/i, 'Alur Disposisi Naskah']
    ];
    for (const [re, label] of knownTopics) {
        if (re.test(clean)) return label;
    }

    // Fallback: extract first meaningful phrase (up to 4 words)
    const words = clean.replace(/[^a-zA-Z0-9\s\-]/g, ' ').split(/\s+/).filter(w => w.length >= 3);
    if (words.length >= 2) return words.slice(0, 4).join(' ').slice(0, 32);
    return sourceType === 'disposisi' ? 'Ringkasan Disposisi' : `Konteks Surat ${idx + 1}`;
}

function normalizePersonName(raw) {
    const cleaned = String(raw || '')
        .replace(/^\d{5,12}\s*[-–]\s*/, '') // strip NPK prefix like "137650273 - "
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned || cleaned.length < 3 || /^(-|null|undefined|feedback|informasi)/i.test(cleaned)) return '';
    return cleaned.slice(0, 40);
}

function extractDocumentPeople(doc) {
    const people = new Map(); // normalizedUpper -> { name, roles: Set }
    const add = (raw, role) => {
        const name = normalizePersonName(raw);
        if (!name) return;
        const key = name.toUpperCase();
        if (!people.has(key)) people.set(key, { name, roles: new Set() });
        people.get(key).roles.add(role);
    };

    const disp = safeJsonParse(doc.disposisi_json, {}) || {};
    const detail = safeJsonParse(doc.detail_disposisi_json, []) || [];
    const fb = safeJsonParse(doc.feedback_others_json, []) || [];
    const dispOther = safeJsonParse(doc.disposisi_others_json, []) || [];

    add(doc.pengirim, 'Pengirim');
    add(disp.dari, 'Pengirim Disposisi');
    add(disp.kepada, 'Penerima Disposisi');

    for (const item of detail) {
        add(item.dari, 'Pengirim Disposisi');
        add(item.kepada, 'Penerima Disposisi');
        if ((!item.dari || !item.kepada) && item.raw) {
            const mDari = item.raw.match(/Dari\s+(.+?)\s+Kepada/i);
            const mKepada = item.raw.match(/Kepada\s+(.+?)\s+(?:Pesan|Date|Tanggal)/i);
            if (mDari) add(mDari[1], 'Pengirim Disposisi');
            if (mKepada) add(mKepada[1], 'Penerima Disposisi');
        }
    }
    for (const f of fb) add(f.nama, 'Feedback Staff');
    for (const o of dispOther) {
        add(o.dari, 'Disposisi Lain (Dari)');
        add(o.kepada, 'Disposisi Lain (Kepada)');
    }
    return people;
}

function getDocumentVectorGraph(docId) {
    const db = getDb();
    if (!db || !docId) return { nodes: [], edges: [] };

    const doc = db.prepare(`
        SELECT id, nomor_naskah, perihal, pengirim, tanggal, menu, status,
               disposisi_json, detail_disposisi_json, feedback_others_json, disposisi_others_json,
               pdf_path, pdf_pages, llm_reply
        FROM documents WHERE id = ?
    `).get(docId);
    if (!doc) return { nodes: [], edges: [] };

    const chunks = db.prepare(`
        SELECT id, chunk_index, source_type, content, embedding_json, embedding_model, embedding_dim
        FROM document_chunks WHERE doc_id = ? ORDER BY chunk_index ASC LIMIT 12
    `).all(docId);

    const nodes = [];
    const edges = [];
    const centerId = `doc:${doc.id}`;
    const centerPeople = extractDocumentPeople(doc);

    // 1. Center Document Node
    nodes.push({
        id: centerId,
        type: 'center',
        doc_id: doc.id,
        has_pdf: !!doc.pdf_path,
        label: doc.nomor_naskah || (doc.perihal ? doc.perihal.slice(0, 26) : doc.id.slice(0, 14)),
        subtitle: doc.perihal || doc.menu || 'Dokumen Aktif',
        details: {
            jenis: 'Dokumen Aktif',
            nomor_naskah: doc.nomor_naskah || '-',
            perihal: doc.perihal || '-',
            tanggal: doc.tanggal || '-',
            status: doc.status || '-',
            pdf_pages: doc.pdf_pages || 0,
            llm_reply: doc.llm_reply || '-',
            pejabat_terlibat: Array.from(centerPeople.values()).map(p => `${p.name} (${Array.from(p.roles).join(', ')})`)
        },
        x: 0, y: 0, z: 0
    });

    // 2. Correspondence People Nodes (Pejabat / Aktor yang terlibat dalam disposisi)
    const peopleArr = Array.from(centerPeople.entries()).slice(0, 8);
    const personNodeByKey = new Map();
    peopleArr.forEach(([key, p], i) => {
        const angle = (i / Math.max(1, peopleArr.length)) * Math.PI * 2 + 0.4;
        const radius = 155;
        const pid = `person:${key}`;
        personNodeByKey.set(key, pid);
        const rolesArr = Array.from(p.roles);
        nodes.push({
            id: pid,
            type: 'person',
            label: p.name,
            subtitle: rolesArr.join(' · '),
            details: {
                jenis: 'Aktor Korespondensi',
                nama: p.name,
                peran: rolesArr.join(', '),
                dokumen_terkait: [doc.nomor_naskah || doc.perihal || doc.id]
            },
            x: Number((Math.cos(angle) * radius).toFixed(1)),
            y: Number((75 + (i % 2 === 0 ? 25 : -15)).toFixed(1)),
            z: Number((Math.sin(angle) * radius).toFixed(1))
        });
        edges.push({
            from: pid,
            to: centerId,
            weight: 0.92,
            kind: 'person',
            edgeLabel: rolesArr[0] || 'Korespondensi'
        });
    });

    // 3. Meaningful Semantic Context / Topic Nodes (deduplicated by topic label, NEVER "#pdf#3")
    let centerVec = null;
    const seenTopics = new Map();
    chunks.forEach((ch, idx) => {
        const emb = safeJsonParse(ch.embedding_json, null);
        if (!centerVec && Array.isArray(emb) && emb.length > 0) centerVec = emb;

        const baseTopic = extractMeaningfulTopic(ch.content, ch.source_type, idx);
        const count = (seenTopics.get(baseTopic) || 0) + 1;
        seenTopics.set(baseTopic, count);
        if (count > 2) return; // keep graph clean, max 2 nodes per topic
        const topicLabel = count === 1 ? baseTopic : `${baseTopic} (${count})`;

        const angle = (idx / Math.max(1, chunks.length)) * Math.PI * 2;
        const radius = 130;
        const cid = `ctx:${ch.id}`;
        nodes.push({
            id: cid,
            type: 'context',
            label: topicLabel,
            subtitle: `${ch.embedding_dim ? ch.embedding_dim + 'd vector' : 'teks'} · ${String(ch.content || '').slice(0, 80)}`,
            details: {
                jenis: 'Konteks Semantik (Vector Chunk)',
                topik: topicLabel,
                sumber: ch.source_type,
                embedding_model: ch.embedding_model || '-',
                embedding_dim: ch.embedding_dim || 0,
                isi_konteks: String(ch.content || '').slice(0, 1200)
            },
            x: Number((Math.cos(angle) * radius + (emb ? (emb[0] || 0) * 60 : 0)).toFixed(1)),
            y: Number((-75 + ((idx % 3) - 1) * 26).toFixed(1)),
            z: Number((Math.sin(angle) * radius + (emb ? (emb[2] || 0) * 60 : 0)).toFixed(1))
        });
        edges.push({
            from: centerId,
            to: cid,
            weight: emb ? 0.85 : 0.45,
            kind: 'context',
            edgeLabel: ch.source_type === 'disposisi' ? 'Disposisi' : 'Konteks'
        });
    });

    // 4. Related Correspondence Documents (connected by BOTH Vector Cosine Similarity AND Shared People / Threads!)
    const otherDocs = db.prepare(`
        SELECT d.id, d.nomor_naskah, d.perihal, d.pengirim, d.tanggal, d.menu, d.status, d.pdf_path,
               d.disposisi_json, d.detail_disposisi_json, d.feedback_others_json, d.disposisi_others_json, d.llm_reply,
               (SELECT c.embedding_json FROM document_chunks c WHERE c.doc_id = d.id AND c.embedding_json IS NOT NULL LIMIT 1) as emb_json
        FROM documents d
        WHERE d.id != ?
        ORDER BY d.updated_at DESC
        LIMIT 25
    `).all(docId);

    // Check shared thread links
    const threadPeers = new Set();
    try {
        const peerRows = db.prepare(`
            SELECT td2.doc_id FROM thread_documents td1
            JOIN thread_documents td2 ON td1.thread_id = td2.thread_id
            WHERE td1.doc_id = ? AND td2.doc_id != ?
        `).all(docId, docId);
        peerRows.forEach(r => threadPeers.add(r.doc_id));
    } catch {}

    const related = [];
    for (const od of otherDocs) {
        const oEmb = safeJsonParse(od.emb_json, null);
        let sim = 0;
        if (centerVec && oEmb && centerVec.length === oEmb.length) {
            sim = Math.max(0, cosineSimilarity(centerVec, oEmb));
        }
        const oPeople = extractDocumentPeople(od);
        const sharedPeople = [];
        for (const [k, p] of oPeople.entries()) {
            if (centerPeople.has(k)) sharedPeople.push({ key: k, name: p.name });
        }
        const sameThread = threadPeers.has(od.id);
        const combinedScore = Number(Math.min(1, sim + (sharedPeople.length * 0.15) + (sameThread ? 0.2 : 0)).toFixed(3));
        related.push({ ...od, sim: Number(sim.toFixed(3)), sharedPeople, sameThread, combinedScore });
    }
    related.sort((a, b) => b.combinedScore - a.combinedScore);

    related.slice(0, 8).forEach((od, i) => {
        const phi = (i / Math.max(1, Math.min(8, related.length))) * Math.PI * 2 + 0.25;
        const dist = 255 - Math.min(95, od.combinedScore * 100);
        const nid = `rel:${od.id}`;
        const reasons = [];
        if (od.sameThread) reasons.push('1 Thread/Balasan');
        if (od.sharedPeople.length > 0) reasons.push(`${od.sharedPeople.length} Pejabat Sama`);
        if (od.sim > 0) reasons.push(`Vector Sim ${od.sim}`);

        nodes.push({
            id: nid,
            type: 'related_doc',
            doc_id: od.id,
            has_pdf: !!od.pdf_path,
            label: od.nomor_naskah || (od.perihal ? od.perihal.slice(0, 26) : od.id.slice(0, 14)),
            subtitle: `${od.perihal || od.menu || 'Dokumen Korespondensi'} · ${reasons.join(' · ') || 'Arsip'}`,
            similarity: od.sim,
            details: {
                jenis: 'Dokumen Korespondensi Terkait',
                doc_id: od.id,
                nomor_naskah: od.nomor_naskah || '-',
                perihal: od.perihal || '-',
                tanggal: od.tanggal || '-',
                status: od.status || '-',
                cosine_similarity: od.sim,
                pejabat_sama: od.sharedPeople.map(p => p.name),
                satu_thread_balasan: od.sameThread,
                alasan_koneksi: reasons.join(', ') || 'Konteks Arsip',
                balasan_llm: od.llm_reply || '-'
            },
            x: Number((Math.cos(phi) * dist).toFixed(1)),
            y: Number((((i % 3) - 1) * 65).toFixed(1)),
            z: Number((Math.sin(phi) * dist).toFixed(1))
        });

        edges.push({
            from: centerId,
            to: nid,
            weight: Math.max(0.35, od.combinedScore),
            kind: 'similarity',
            edgeLabel: od.sim > 0 ? `sim ${od.sim}` : (od.sameThread ? 'balasan' : 'terkait')
        });

        // Cross-connect shared People nodes directly to this Related Document (true correspondence graph!)
        for (const sp of od.sharedPeople) {
            const pNodeId = personNodeByKey.get(sp.key);
            if (pNodeId) {
                edges.push({
                    from: pNodeId,
                    to: nid,
                    weight: 0.8,
                    kind: 'person',
                    edgeLabel: 'korespondensi'
                });
                const pNode = nodes.find(n => n.id === pNodeId);
                if (pNode && pNode.details && Array.isArray(pNode.details.dokumen_terkait)) {
                    pNode.details.dokumen_terkait.push(od.nomor_naskah || od.perihal || od.id);
                }
            }
        }
    });

    return {
        doc_id: doc.id,
        model: chunks.find(c => c.embedding_model)?.embedding_model || null,
        dim: chunks.find(c => c.embedding_dim)?.embedding_dim || 0,
        nodes,
        edges
    };
}

module.exports = {
    saveDocumentPdfAndChunks,
    searchDocumentVectors,
    getDocumentVectorGraph
};
