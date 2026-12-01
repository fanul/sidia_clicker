/**
 * Case Threads (Project Management & Linked Memos) + Chat History Repository
 */

const crypto = require('crypto');
const { getDb, safeJsonParse } = require('../db/connection');

const VALID_STATUSES = new Set(['OPEN', 'IN_PROGRESS', 'WAITING_REPLY', 'DONE']);
const VALID_PRIORITIES = new Set(['LOW', 'MEDIUM', 'HIGH', 'URGENT']);

function listThreads(statusFilter = null) {
    const db = getDb();
    if (!db) return [];
    const sql = statusFilter && VALID_STATUSES.has(statusFilter)
        ? 'SELECT * FROM case_threads WHERE status = ? ORDER BY updated_at DESC'
        : `SELECT * FROM case_threads ORDER BY CASE status WHEN 'OPEN' THEN 1 WHEN 'IN_PROGRESS' THEN 2 WHEN 'WAITING_REPLY' THEN 3 ELSE 4 END, updated_at DESC`;
    const threads = statusFilter && VALID_STATUSES.has(statusFilter)
        ? db.prepare(sql).all(statusFilter)
        : db.prepare(sql).all();

    const docStmt = db.prepare(`
        SELECT td.id as link_id, td.doc_id, td.relation_type, td.similarity_score, td.added_at,
               d.nomor_naskah, d.perihal, d.pengirim, d.tanggal, d.menu, d.status as doc_status,
               d.disposisi_json, d.llm_reply, d.pdf_path
        FROM thread_documents td
        LEFT JOIN documents d ON d.id = td.doc_id
        WHERE td.thread_id = ?
        ORDER BY COALESCE(d.tanggal, td.added_at) ASC, td.id ASC
    `);

    return threads.map(t => {
        const docs = docStmt.all(t.id).map(d => ({
            ...d,
            disposisi: safeJsonParse(d.disposisi_json, {}),
            has_pdf: !!d.pdf_path
        }));
        return { ...t, documents: docs, doc_count: docs.length };
    });
}

function getThread(id) {
    if (!id) return null;
    const all = listThreads();
    return all.find(t => t.id === id) || null;
}

function createThread(data = {}) {
    const db = getDb();
    if (!db) throw new Error('Database not initialized');
    const title = String(data.title || '').trim();
    if (!title) throw new Error('Judul permasalahan/proyek wajib diisi');

    const id = data.id || ('thr_' + crypto.randomBytes(4).toString('hex'));
    const status = VALID_STATUSES.has(data.status) ? data.status : 'OPEN';
    const priority = VALID_PRIORITIES.has(data.priority) ? data.priority : 'MEDIUM';

    db.prepare(`
        INSERT INTO case_threads (id, title, summary, status, priority, pic, due_date, action_notes, ai_conclusion)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        id,
        title,
        data.summary || null,
        status,
        priority,
        data.pic || null,
        data.due_date || null,
        data.action_notes || null,
        data.ai_conclusion || null
    );

    if (Array.isArray(data.doc_ids)) {
        data.doc_ids.forEach((docId, i) => linkDocumentToThread(id, docId, i === 0 ? 'origin' : 'related', null));
    }
    return getThread(id);
}

function updateThread(id, data = {}) {
    const db = getDb();
    if (!db) throw new Error('Database not initialized');
    const existing = db.prepare('SELECT * FROM case_threads WHERE id = ?').get(id);
    if (!existing) throw new Error('Thread tidak ditemukan');

    const title = data.title !== undefined ? String(data.title).trim() : existing.title;
    const summary = data.summary !== undefined ? String(data.summary) : existing.summary;
    const status = (data.status && VALID_STATUSES.has(data.status)) ? data.status : existing.status;
    const priority = (data.priority && VALID_PRIORITIES.has(data.priority)) ? data.priority : existing.priority;
    const pic = data.pic !== undefined ? String(data.pic) : existing.pic;
    const dueDate = data.due_date !== undefined ? String(data.due_date) : existing.due_date;
    const actionNotes = data.action_notes !== undefined ? String(data.action_notes) : existing.action_notes;
    const aiConclusion = data.ai_conclusion !== undefined ? String(data.ai_conclusion) : existing.ai_conclusion;

    db.prepare(`
        UPDATE case_threads
        SET title = ?, summary = ?, status = ?, priority = ?, pic = ?, due_date = ?,
            action_notes = ?, ai_conclusion = ?, updated_at = datetime('now')
        WHERE id = ?
    `).run(title, summary, status, priority, pic, dueDate, actionNotes, aiConclusion, id);

    return getThread(id);
}

function deleteThread(id) {
    const db = getDb();
    if (!db) return false;
    db.prepare('DELETE FROM thread_documents WHERE thread_id = ?').run(id);
    db.prepare('DELETE FROM case_threads WHERE id = ?').run(id);
    return true;
}

function linkDocumentToThread(threadId, docId, relationType = 'related', similarityScore = null) {
    const db = getDb();
    if (!db || !threadId || !docId) return false;
    const exists = db.prepare('SELECT id FROM thread_documents WHERE thread_id = ? AND doc_id = ?').get(threadId, docId);
    if (exists) return false;
    db.prepare(`
        INSERT INTO thread_documents (thread_id, doc_id, relation_type, similarity_score)
        VALUES (?, ?, ?, ?)
    `).run(threadId, docId, relationType, similarityScore);
    db.prepare(`UPDATE case_threads SET updated_at = datetime('now') WHERE id = ?`).run(threadId);
    return true;
}

function unlinkDocumentFromThread(threadId, docId) {
    const db = getDb();
    if (!db) return false;
    db.prepare('DELETE FROM thread_documents WHERE thread_id = ? AND doc_id = ?').run(threadId, docId);
    return true;
}

function findThreadByDocId(docId) {
    const db = getDb();
    if (!db || !docId) return null;
    const row = db.prepare('SELECT thread_id FROM thread_documents WHERE doc_id = ? LIMIT 1').get(docId);
    return row ? row.thread_id : null;
}

function saveChatMessage(role, content, citations = [], sessionId = 'default') {
    const db = getDb();
    if (!db) return null;
    const info = db.prepare(`
        INSERT INTO chat_messages (session_id, role, content, citations_json)
        VALUES (?, ?, ?, ?)
    `).run(sessionId, role, content, JSON.stringify(citations || []));
    return info.lastInsertRowid;
}

function getChatHistory(sessionId = 'default', limit = 40) {
    const db = getDb();
    if (!db) return [];
    const rows = db.prepare(`
        SELECT id, role, content, citations_json, created_at
        FROM chat_messages
        WHERE session_id = ?
        ORDER BY id DESC LIMIT ?
    `).all(sessionId, limit).reverse();
    return rows.map(r => ({
        id: r.id,
        role: r.role,
        content: r.content,
        citations: safeJsonParse(r.citations_json, []),
        created_at: r.created_at
    }));
}

function clearChatHistory(sessionId = 'default') {
    const db = getDb();
    if (!db) return;
    db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(sessionId);
}

module.exports = {
    listThreads,
    getThread,
    createThread,
    updateThread,
    deleteThread,
    linkDocumentToThread,
    unlinkDocumentFromThread,
    findThreadByDocId,
    saveChatMessage,
    getChatHistory,
    clearChatHistory
};
