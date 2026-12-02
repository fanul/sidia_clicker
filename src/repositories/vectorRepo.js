/**
 * Vector Chunk & Similarity Search Repository (SQLite + sqlite-vec)
 */

const { getDb, isVecLoaded, safeJsonParse } = require('../db/connection');
const {
    extractContextEntities,
    extractParticipantsFromText,
    extractRegulationsFromText,
    extractDynamicKeyphrases
} = require('../services/contextEntityExtractor');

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
    if (sourceType === 'disposisi') return 'Alur Disposisi Naskah';
    if (/lampiran\s+[ivx\d]+|daftar\s+peserta/i.test(clean)) return 'Lampiran Daftar Peserta';

    // 1. Dynamic structural heading detection (BAB, SOP, Pedoman, Juknis, Pasal, Perihal)
    const headingPatterns = [
        /(BAB\s+[IVX\d]+(?:\s*[:\-–]\s*[A-Za-z\s]{3,28})?)/,
        /((?:SOP|Standar Operasional Prosedur|Pedoman|Petunjuk Teknis|Juknis)\s+(?:Nomor|No\.?)?\s*[A-Z0-9\/.\-]{3,22})/i,
        /(Pasal\s+\d+[A-Z]?(?:\s+ayat\s*\(\d+\))?)/i,
        /(?:Perihal|Tentang)\s*[:\-]\s*([A-Za-z0-9\s,&\-]{6,34})/i
    ];
    for (const re of headingPatterns) {
        const m = clean.match(re);
        if (m && m[1]) return m[1].trim().slice(0, 32);
    }

    // 2. Dynamic statistical keyphrase (domain-agnostic for any SOP, rule, contract, or memo)
    const kws = extractDynamicKeyphrases(clean, 1);
    if (kws.length > 0 && kws[0].label) return kws[0].label;

    const words = clean.replace(/[^a-zA-Z0-9\s\-]/g, ' ').split(/\s+/).filter(w => w.length >= 3);
    if (words.length >= 2) return words.slice(0, 4).join(' ').slice(0, 32);
    return `Konteks ${idx + 1}`;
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
               pdf_path, pdf_pages, pdf_text, llm_reply, graph_json
        FROM documents WHERE id = ?
    `).get(docId);
    if (!doc) return { nodes: [], edges: [] };

    const chunks = db.prepare(`
        SELECT id, chunk_index, source_type, content, embedding_json, embedding_model, embedding_dim
        FROM document_chunks WHERE doc_id = ? ORDER BY chunk_index ASC
    `).all(docId);
    const totalChunks = chunks.length;
    const embeddedChunksCount = chunks.filter(c => c.embedding_json && c.embedding_dim > 0).length;
    const allParticipants = extractParticipantsFromText(doc.pdf_text || '');
    const allRegulations = extractRegulationsFromText(doc.pdf_text || '');
    const cachedGraph = safeJsonParse(doc.graph_json, null);
    const hasLlmGraph = !!(cachedGraph && Array.isArray(cachedGraph.nodes) && cachedGraph.nodes.length > 0);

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
            jenis: hasLlmGraph ? `Dokumen Aktif (Hybrid GraphRAG · ${cachedGraph.model || 'LLM'})` : 'Dokumen Aktif',
            nomor_naskah: doc.nomor_naskah || '-',
            perihal: doc.perihal || '-',
            ...(hasLlmGraph && cachedGraph.ringkasan_inti ? { ringkasan_eksekutif_llm: cachedGraph.ringkasan_inti } : {}),
            tanggal: doc.tanggal || '-',
            status: doc.status || '-',
            pdf_pages: doc.pdf_pages || 0,
            cakupan_vector: `${embeddedChunksCount}/${totalChunks} chunk ter-embed`,
            llm_reply: doc.llm_reply || '-',
            pejabat_terlibat: Array.from(centerPeople.values()).map(p => `${p.name} (${Array.from(p.roles).join(', ')})`),
            ...(allRegulations.length > 0 ? { dasar_regulasi_dan_pasal: allRegulations.map(r => r.value) } : {}),
            ...(allParticipants.length > 0 ? { total_peserta_lampiran: `${allParticipants.length} peserta terdeteksi` } : {})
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

    // 3. Hybrid LLM GraphRAG Causal Graph (preferred when cached) OR Fallback Dynamic Chunk Extractor
    let centerVec = null;
    for (const ch of chunks) {
        const emb = safeJsonParse(ch.embedding_json, null);
        if (Array.isArray(emb) && emb.length > 0) { centerVec = emb; break; }
    }
    const seenTopics = new Map();
    const entityNodeByKey = new Map(); // entityKey -> node

    if (hasLlmGraph) {
        const localKeyToId = new Map();
        localKeyToId.set('DOC', centerId);

        cachedGraph.nodes.forEach((kn, ni) => {
            const mappedType = kn.type === 'rule' ? 'entity' : (kn.type === 'actor' ? 'person' : 'context');
            const normUpper = String(kn.label || '').trim().toUpperCase();
            if (mappedType === 'person' && personNodeByKey.has(normUpper)) {
                localKeyToId.set(kn.key, personNodeByKey.get(normUpper));
                return;
            }
            const ang = (ni / Math.max(1, cachedGraph.nodes.length)) * Math.PI * 2;
            const rad = mappedType === 'context' ? 135 : (mappedType === 'entity' ? 195 : 165);
            const yPos = mappedType === 'person' ? 68 : (mappedType === 'entity' ? -72 : ((ni % 3) - 1) * 30);
            const nid = `kg:${kn.key || ni}`;
            const nodeObj = {
                id: nid,
                type: mappedType,
                entity_key: kn.key,
                label: String(kn.label || kn.key).slice(0, 36),
                subtitle: `${kn.category || mappedType} · LLM GraphRAG`,
                details: {
                    jenis: `Hybrid GraphRAG (${kn.category || mappedType})`,
                    poin_penting: kn.detail || '-',
                    kutipan_asli_pdf: kn.quote || '-',
                    dokumen_terhubung: [doc.nomor_naskah || doc.perihal || doc.id]
                },
                x: Number((Math.cos(ang) * rad).toFixed(1)),
                y: Number(yPos.toFixed(1)),
                z: Number((Math.sin(ang) * rad).toFixed(1))
            };
            nodes.push(nodeObj);
            localKeyToId.set(kn.key, nid);
            if (mappedType === 'entity') entityNodeByKey.set(String(kn.label || kn.key).toLowerCase(), nodeObj);
        });

        const connected = new Set([centerId]);
        for (const ke of (cachedGraph.edges || [])) {
            const fid = localKeyToId.get(ke.from);
            const tid = localKeyToId.get(ke.to);
            if (!fid || !tid || fid === tid) continue;
            const target = nodes.find(x => x.id === tid);
            const kind = target ? (target.type === 'person' ? 'person' : (target.type === 'entity' ? 'entity' : 'context')) : 'context';
            edges.push({
                from: fid,
                to: tid,
                weight: 0.88,
                kind,
                edgeLabel: String(ke.label || 'terkait').slice(0, 34)
            });
            connected.add(fid);
            connected.add(tid);
        }
        for (const [k, nid] of localKeyToId.entries()) {
            if (k !== 'DOC' && !connected.has(nid)) {
                const target = nodes.find(x => x.id === nid);
                edges.push({
                    from: centerId,
                    to: nid,
                    weight: 0.78,
                    kind: target?.type === 'entity' ? 'entity' : 'context',
                    edgeLabel: 'memuat poin'
                });
            }
        }

        // Hybrid Table Parser: attach Lampiran participant clusters per Kanwil (0 LLM tokens!)
        if (allParticipants.length > 0) {
            const rawPdf = String(doc.pdf_text || '').replace(/\s+/g, ' ');
            const byKanwil = new Map();
            for (const p of allParticipants) {
                const idx = rawPdf.indexOf(p.npk);
                const seg = idx >= 0 ? rawPdf.slice(idx, idx + 240) : '';
                const km = seg.match(/Kantor\s+Wilayah\s+[A-Za-z\s]{3,30}?(?=\s+(?:Batch|Kamis|Jumat|\d|$))/);
                const bm = seg.match(/(Batch\s+\d)/i);
                const kw = km ? km[0].replace(/^Kantor Wilayah /i, 'Kanwil ').trim() : 'Kantor Pusat';
                const batch = bm ? bm[1] : 'Peserta';
                if (!byKanwil.has(kw)) byKanwil.set(kw, { batch, list: [] });
                byKanwil.get(kw).list.push(p);
            }
            let pIdx = 0;
            for (const [kw, info] of byKanwil.entries()) {
                if (pIdx >= 10) break;
                const rep = info.list[0];
                const ang = (pIdx++ / Math.min(10, byKanwil.size)) * Math.PI * 2 + 0.25;
                const pid = `part:${rep.npk}`;
                nodes.push({
                    id: pid,
                    type: 'participant',
                    label: `${rep.name} (+${info.list.length - 1})`,
                    subtitle: `${info.batch} · ${kw} (${info.list.length} org)`,
                    details: {
                        jenis: 'Peserta Lampiran per Wilayah (Hybrid Table Parser)',
                        kantor_wilayah: kw,
                        batch: info.batch,
                        total_peserta_wilayah: `${info.list.length} orang`,
                        daftar_peserta: info.list.slice(0, 20).map(x => `${x.name} (NPK ${x.npk})`)
                    },
                    x: Number((Math.cos(ang) * 225).toFixed(1)),
                    y: Number((-108 + (pIdx % 2) * 26).toFixed(1)),
                    z: Number((Math.sin(ang) * 225).toFixed(1))
                });
                edges.push({
                    from: centerId,
                    to: pid,
                    weight: 0.82,
                    kind: 'participant',
                    edgeLabel: `peserta ${info.batch} · ${kw.slice(0, 14)}`
                });
            }
        }
    } else {
    chunks.forEach((ch, idx) => {
        const emb = safeJsonParse(ch.embedding_json, null);
        if (!centerVec && Array.isArray(emb) && emb.length > 0) centerVec = emb;

        const baseTopic = extractMeaningfulTopic(ch.content, ch.source_type, idx);
        const count = (seenTopics.get(baseTopic) || 0) + 1;
        seenTopics.set(baseTopic, count);
        if (count > 2) return;
        const topicLabel = count === 1 ? baseTopic : `${baseTopic} (${count})`;

        const angle = (idx / Math.max(1, chunks.length)) * Math.PI * 2;
        const radius = 130;
        const cx = Number((Math.cos(angle) * radius + (emb ? (emb[0] || 0) * 55 : 0)).toFixed(1));
        const cy = Number((-65 + ((idx % 3) - 1) * 24).toFixed(1));
        const cz = Number((Math.sin(angle) * radius + (emb ? (emb[2] || 0) * 55 : 0)).toFixed(1));
        const cid = `ctx:${ch.id}`;

        const isLampiran = baseTopic === 'Lampiran Daftar Peserta';
        const chunkParticipants = isLampiran ? extractParticipantsFromText(ch.content) : [];
        const chunkRegulations = extractRegulationsFromText(ch.content);
        const derivedEntities = extractContextEntities(ch.content, doc.nomor_naskah || '').slice(0, (isLampiran || chunkRegulations.length > 0) ? 6 : 4);

        const ctxDetails = {
            jenis: 'Konteks Semantik (Vector Chunk)',
            topik: topicLabel,
            status_embedding: emb ? `✓ Ter-embed (${ch.embedding_model}, ${ch.embedding_dim} dimensi)` : '⚠ Belum ter-embed (klik Regenerate Vector)',
            cakupan_vector_dokumen: `${embeddedChunksCount}/${totalChunks} chunk ter-embed`,
            sub_faktor_turunan: derivedEntities.map(e => `[${e.category}] ${e.label}`)
        };
        if (chunkRegulations.length > 0) {
            ctxDetails.total_regulasi_dan_pasal = `${allRegulations.length} regulasi/pasal di seluruh dokumen (${chunkRegulations.length} di chunk ini)`;
            ctxDetails.daftar_regulasi_dan_pasal = chunkRegulations.map(r => `[${r.category}] ${r.value}`);
        }
        if (isLampiran && allParticipants.length > 0) {
            ctxDetails.total_peserta_lampiran = `${allParticipants.length} peserta terdeteksi di seluruh lampiran (${chunkParticipants.length} di chunk ini)`;
            ctxDetails.daftar_peserta = (chunkParticipants.length > 0 ? chunkParticipants : allParticipants)
                .slice(0, 40)
                .map(p => `${p.name} (${p.npk})`);
        }
        ctxDetails.isi_konteks = String(ch.content || '').slice(0, 1200);

        nodes.push({
            id: cid,
            type: 'context',
            label: topicLabel,
            subtitle: `${emb ? `✓ Ter-embed (${ch.embedding_dim}d)` : 'Belum ter-embed'} · ${derivedEntities.length} sub-faktor`,
            details: ctxDetails,
            x: cx, y: cy, z: cz
        });
        edges.push({
            from: centerId,
            to: cid,
            weight: emb ? 0.85 : 0.45,
            kind: 'context',
            edgeLabel: ch.source_type === 'disposisi' ? 'Disposisi' : 'Konteks'
        });

        // Derive Sub-Context / Entity / Referenced-Document nodes radially outward from this Context node
        derivedEntities.forEach((ent, eIdx) => {
            if (!entityNodeByKey.has(ent.key) && entityNodeByKey.size < 20) {
                const subAngle = angle + (eIdx - 1.5) * 0.42;
                const subRad = 215 + (eIdx % 2) * 25;
                const eid = `ent:${ent.key}`;
                const entNode = {
                    id: eid,
                    type: 'entity',
                    entity_key: ent.key,
                    label: ent.label,
                    subtitle: `${ent.category} · ${ent.value}`,
                    details: {
                        jenis: `Sub-Konteks (${ent.category})`,
                        entitas: ent.value,
                        kategori: ent.category,
                        ...(ent.snippet ? { kutipan_konteks: ent.snippet } : {}),
                        diturunkan_dari_konteks: [topicLabel],
                        dokumen_terhubung: [doc.nomor_naskah || doc.perihal || doc.id]
                    },
                    x: Number((Math.cos(subAngle) * subRad).toFixed(1)),
                    y: Number((cy - 38 + (eIdx % 2) * 32).toFixed(1)),
                    z: Number((Math.sin(subAngle) * subRad).toFixed(1))
                };
                entityNodeByKey.set(ent.key, entNode);
                nodes.push(entNode);
            } else if (entityNodeByKey.has(ent.key)) {
                const existingEnt = entityNodeByKey.get(ent.key);
                if (!existingEnt.details.diturunkan_dari_konteks.includes(topicLabel)) {
                    existingEnt.details.diturunkan_dari_konteks.push(topicLabel);
                }
            }

            if (entityNodeByKey.has(ent.key)) {
                edges.push({
                    from: cid,
                    to: `ent:${ent.key}`,
                    weight: 0.78,
                    kind: 'entity',
                    edgeLabel: ent.category === 'Referensi Surat' ? 'menyebut' : 'faktor'
                });
            }
        });
    });
    }

    // 4. Related Correspondence Documents (connected by Vector Similarity, Shared People, Shared Sub-Context Entities & Referenced Letters!)
    const otherDocs = db.prepare(`
        SELECT d.id, d.nomor_naskah, d.perihal, d.pengirim, d.tanggal, d.menu, d.status, d.pdf_path, d.pdf_text,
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

        // Cross-match shared Sub-Context Entities / Referenced Document Numbers
        const otherEntities = extractContextEntities(`${od.nomor_naskah || ''} ${od.perihal || ''} ${String(od.pdf_text || '').slice(0, 4000)}`, '');
        const sharedEntities = [];
        for (const oe of otherEntities) {
            if (entityNodeByKey.has(oe.key)) sharedEntities.push(oe);
        }
        // Direct match if center doc explicitly referenced od.nomor_naskah
        if (od.nomor_naskah) {
            const directRefKey = `ref:${od.nomor_naskah.replace(/\s+/g, '').toLowerCase()}`;
            if (entityNodeByKey.has(directRefKey) && !sharedEntities.some(e => e.key === directRefKey)) {
                sharedEntities.push({ key: directRefKey, label: `Surat ${od.nomor_naskah}`, category: 'Referensi Surat' });
            }
        }

        const sameThread = threadPeers.has(od.id);
        const combinedScore = Number(Math.min(1, sim + (sharedPeople.length * 0.14) + (sharedEntities.length * 0.16) + (sameThread ? 0.2 : 0)).toFixed(3));
        related.push({ ...od, sim: Number(sim.toFixed(3)), sharedPeople, sharedEntities, sameThread, combinedScore });
    }
    related.sort((a, b) => b.combinedScore - a.combinedScore);

    related.slice(0, 8).forEach((od, i) => {
        const phi = (i / Math.max(1, Math.min(8, related.length))) * Math.PI * 2 + 0.25;
        const dist = 255 - Math.min(95, od.combinedScore * 100);
        const nid = `rel:${od.id}`;
        const reasons = [];
        if (od.sameThread) reasons.push('1 Thread/Balasan');
        if (od.sharedEntities.length > 0) reasons.push(`${od.sharedEntities.length} Faktor/Ref Sama`);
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
                faktor_konteks_sama: od.sharedEntities.map(e => e.label),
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

        // Cross-connect shared People nodes directly to this Related Document
        for (const sp of od.sharedPeople) {
            const pNodeId = personNodeByKey.get(sp.key);
            if (pNodeId) {
                edges.push({ from: pNodeId, to: nid, weight: 0.8, kind: 'person', edgeLabel: 'korespondensi' });
                const pNode = nodes.find(n => n.id === pNodeId);
                if (pNode && pNode.details && Array.isArray(pNode.details.dokumen_terkait)) {
                    pNode.details.dokumen_terkait.push(od.nomor_naskah || od.perihal || od.id);
                }
            }
        }

        // Cross-connect shared Sub-Context Entity / Regulation / Referenced-Letter nodes to this Related Document!
        for (const se of od.sharedEntities) {
            const entNode = entityNodeByKey.get(se.key);
            if (entNode) {
                edges.push({ from: entNode.id, to: nid, weight: 0.84, kind: 'entity', edgeLabel: 'faktor sama' });
                if (entNode.details && Array.isArray(entNode.details.dokumen_terhubung)) {
                    const docTitle = od.nomor_naskah || od.perihal || od.id;
                    if (!entNode.details.dokumen_terhubung.includes(docTitle)) {
                        entNode.details.dokumen_terhubung.push(docTitle);
                    }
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
