/**
 * Personal & Multi-User AI Work Planner + Workload Status Service (v2)
 * - Strictly filters to tasks genuinely assigned to the user (excludes broadcast/FYI docs like SPRIN AI).
 * - Produces ultra-concise 1-line actionable steps & clear PIC to contact.
 * - Computes live workload / busyness status per user (Sangat Sibuk / Sibuk / Moderat / Longgar).
 */

const { getDb, safeJsonParse } = require('../db/connection');
const { getAppSettings } = require('../repositories/settingsRepo');
const { callChatCompletion } = require('../../llmService');

const SCHEDULE_KEY = 'personal_ai_schedule_json';

function extractJsonObject(raw) {
    const txt = String(raw || '').trim();
    const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const body = fenced ? fenced[1].trim() : txt;
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) return safeJsonParse(body.slice(start, end + 1), null);
    return safeJsonParse(body, null);
}

function cleanPersonName(raw) {
    const s = String(raw || '')
        .replace(/^\d{5,12}\s*[-–]\s*/, '')
        .replace(/\b(PPS|PLH|PLT)\s+DEPUTI.*$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s || s.length < 3 || /^(-|null|undefined|feedback|informasi)/i.test(s)) return '';
    return s.toUpperCase();
}

function parseHours(estStr) {
    const s = String(estStr || '').toLowerCase();
    const h = s.match(/(\d+(?:\.\d+)?)\s*jam/);
    if (h) return parseFloat(h[1]);
    const m = s.match(/(\d+)\s*(?:mnt|menit)/);
    if (m) return Number((parseInt(m[1], 10) / 60).toFixed(2));
    return 0.5;
}

function enrichTasksWithDocLinks(sched) {
    if (!sched || !Array.isArray(sched.tasks)) return sched;
    const db = getDb();
    if (!db) return sched;
    try {
        const docs = db.prepare('SELECT id, nomor_naskah, perihal, pdf_path FROM documents').all();
        for (const t of sched.tasks) {
            const hay = `${t.nomor_naskah || ''} ${t.judul || ''}`.toLowerCase();
            const match = docs.find(d => {
                const no = String(d.nomor_naskah || '').trim().toLowerCase();
                if (no && no.length >= 4 && hay.includes(no)) return true;
                const per = String(d.perihal || '').trim().toLowerCase();
                if (per && per.length >= 10 && hay.includes(per.slice(0, 18))) return true;
                return false;
            });
            if (match) {
                t.doc_id = match.id;
                t.has_pdf = !!match.pdf_path;
            }
        }
    } catch {}
    return sched;
}

function getSavedPersonalSchedule() {
    const db = getDb();
    if (!db) return null;
    try {
        const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(SCHEDULE_KEY);
        return row ? enrichTasksWithDocLinks(safeJsonParse(row.value, null)) : null;
    } catch {
        return null;
    }
}

function savePersonalSchedule(scheduleObj) {
    const db = getDb();
    if (!db || !scheduleObj) return false;
    try {
        db.prepare(`
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
        `).run(SCHEDULE_KEY, JSON.stringify(scheduleObj));
        return true;
    } catch {
        return false;
    }
}

function toggleScheduleItemDone(itemId, done) {
    const sched = getSavedPersonalSchedule();
    if (!sched || !Array.isArray(sched.tasks)) return null;
    const target = sched.tasks.find(t => t.id === itemId);
    if (!target) return null;
    target.done = !!done;
    savePersonalSchedule(sched);
    return sched;
}

const DAILY_CAPACITY_HOURS = 8;

function classifyDailyLoad(hours) {
    const pct = Math.min(100, Math.round((hours / DAILY_CAPACITY_HOURS) * 100));
    if (hours >= 7) return { loadPct: pct, busyStatus: 'Sangat Sibuk', busyLevel: 'urgent' };
    if (hours >= 5) return { loadPct: pct, busyStatus: 'Sibuk', busyLevel: 'high' };
    if (hours >= 2) return { loadPct: pct, busyStatus: 'Moderat', busyLevel: 'medium' };
    return { loadPct: pct, busyStatus: 'Longgar', busyLevel: 'low' };
}

/**
 * Compute live workload / busyness status per user based on an 8-hour workday.
 * @param {string|null} targetDate - 'YYYY-MM-DD' for specific day, or 'ALL'/null for all scheduled days
 */
function getUsersWorkloadSummary(targetDate = null) {
    const db = getDb();
    const sched = getSavedPersonalSchedule();
    const isSpecificDay = !!(targetDate && /^\d{4}-\d{2}-\d{2}$/.test(String(targetDate)));
    const users = new Map();

    const ensureUser = (rawName) => {
        const key = cleanPersonName(rawName);
        if (!key) return null;
        if (!users.has(key)) {
            users.set(key, {
                id: key,
                name: key.replace(/\b\w+/g, w => w[0] + w.slice(1).toLowerCase()),
                activeTasks: 0,
                doneTasks: 0,
                urgentCount: 0,
                estHours: 0,
                capacityHours: DAILY_CAPACITY_HOURS,
                docsCount: 0,
                dailyHours: {} // YYYY-MM-DD -> hours
            });
        }
        return users.get(key);
    };

    ensureUser('MOHAMMAD AFWANUL HAKIM');

    if (db) {
        const docs = db.prepare('SELECT disposisi_json, detail_disposisi_json FROM documents ORDER BY updated_at DESC LIMIT 40').all();
        for (const d of docs) {
            const seenInDoc = new Set();
            const addDocUser = (raw) => {
                const u = ensureUser(raw);
                if (u && !seenInDoc.has(u.id)) {
                    seenInDoc.add(u.id);
                    u.docsCount++;
                }
            };
            const disp = safeJsonParse(d.disposisi_json, {}) || {};
            const details = safeJsonParse(d.detail_disposisi_json, []) || [];
            addDocUser(disp.dari);
            addDocUser(disp.kepada);
            for (const item of details) {
                addDocUser(item.dari);
                addDocUser(item.kepada);
            }
        }
    }

    if (sched && Array.isArray(sched.tasks)) {
        for (const t of sched.tasks) {
            const owner = ensureUser(t.owner_user || 'MOHAMMAD AFWANUL HAKIM');
            if (!owner) continue;
            const hrs = parseHours(t.estimasi);
            if (!t.done && t.tanggal) {
                owner.dailyHours[t.tanggal] = Number(((owner.dailyHours[t.tanggal] || 0) + hrs).toFixed(1));
            }
            if (isSpecificDay && t.tanggal !== targetDate) continue;
            if (t.done) {
                owner.doneTasks++;
            } else {
                owner.activeTasks++;
                if (t.prioritas === 'URGENT' || t.prioritas === 'HIGH') owner.urgentCount++;
                owner.estHours = Number((owner.estHours + hrs).toFixed(1));
            }
        }
    }

    return Array.from(users.values()).map(u => {
        // When 'ALL' is chosen, evaluate busyness against peak day (out of 8h) or total if single day
        const dayVals = Object.values(u.dailyHours);
        const peakDayHours = dayVals.length ? Math.max(...dayVals) : 0;
        const evalHours = isSpecificDay ? u.estHours : peakDayHours;
        const { loadPct, busyStatus, busyLevel } = classifyDailyLoad(evalHours);
        const remainingHours = Math.max(0, Number((DAILY_CAPACITY_HOURS - evalHours).toFixed(1)));
        return {
            ...u,
            dateScope: isSpecificDay ? targetDate : 'ALL',
            peakDayHours,
            remainingHours,
            loadPct,
            busyStatus,
            busyLevel
        };
    }).sort((a, b) => b.estHours - a.estHours || b.activeTasks - a.activeTasks || b.docsCount - a.docsCount);
}

async function generatePersonalSchedule(userLabel = 'Mohammad Afwanul Hakim') {
    const db = getDb();
    const settings = getAppSettings();
    if (!db) throw new Error('Database belum siap');

    const docs = db.prepare(`
        SELECT id, nomor_naskah, perihal, pengirim, tanggal, status, disposisi_json, detail_disposisi_json, llm_reply, graph_json, substr(pdf_text, 1, 800) as pdf_preview
        FROM documents
        WHERE (nomor_naskah IS NOT NULL AND length(nomor_naskah) > 0) OR (llm_reply IS NOT NULL AND length(llm_reply) > 0)
        ORDER BY updated_at DESC LIMIT 20
    `).all();

    if (docs.length === 0) throw new Error('Belum ada dokumen untuk disusun jadwalnya.');

    const today = new Date();
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const docBriefs = docs.map((d, i) => {
        const g = safeJsonParse(d.graph_json, null);
        const disp = safeJsonParse(d.disposisi_json, {}) || {};
        const details = safeJsonParse(d.detail_disposisi_json, []) || [];
        const dispChain = details.map(x => `${x.dari || '?'} -> ${x.kepada || '?'}: ${x.pesan || ''}`).join(' | ');
        const cleanTitle = (d.nomor_naskah && !/^(inbox_|obj_)/i.test(d.nomor_naskah)) ? d.nomor_naskah : (d.perihal || 'Disposisi');
        return `${i + 1}. [${cleanTitle}] Perihal: ${d.perihal || '-'} | Tgl: ${d.tanggal || '-'}
   Disposisi: ${disp.dari || '-'} -> ${disp.kepada || '-'} (${disp.pesan || '-'}) ${dispChain ? '| Rantai: ' + dispChain : ''}
   Ringkasan: ${g?.ringkasan_inti || (d.pdf_preview || '').replace(/\s+/g, ' ').slice(0, 220)}
   Balasan: ${d.llm_reply || '-'}`;
    }).join('\n');

    const systemPrompt = `Anda adalah Asisten Perencana Kerja untuk tim (pengguna utama: ${userLabel}) di BPJS Ketenagakerjaan.
Susun HANYA JSON valid berisi jadwal tugas yang SANGAT RINGKAS (concise), konkret, dan HANYA memasukkan tugas yang benar-benar relevan sebagai pekerjaan aktif.

ATURAN KETAT:
1. JANGAN masukkan surat pengumuman/broadcast/FYI yang tidak memberi tugas nyata ke user (misalnya Surat Perintah pelatihan massal seperti SPRIN AI for Beginner jika tidak menugaskan user secara spesifik).
2. Setiap tugas WAJIB punya:
   - "owner_user": nama orang yang bertanggung jawab (gunakan "Mohammad Afwanul Hakim" untuk tugas yang didisposisikan ke dia, atau nama pejabat/staf lain jika memang penugasan ke orang lain seperti "Irfansyah" / "Honggy Dwinanda Hariawan").
   - "rekomendasi_aksi": 1 kalimat super padat & langsung aksi (maks 16 kata, tanpa basa-basi!).
   - "koordinasi_dengan": PIC / unit spesifik yang harus dihubungi (contoh: "PIC OKL", "PIC KSI", "PIC ASP Kanwil Jabar", "Sdr. Irfansyah").
   - "nomor_naskah": nama surat yang manusiawi (DILARANG keras pakai kode "inbox_..." atau "obj_...").
3. Sebar jadwal realistis mulai hari ini (${todayIso}) hingga 5-7 hari ke depan (maksimal 6-9 tugas paling penting).

Skema JSON WAJIB:
{
  "ringkasan_eksekutif": "1-2 kalimat ringkas fokus kerja prioritas utama",
  "tasks": [
    {
      "id": "tsk_1",
      "owner_user": "Mohammad Afwanul Hakim",
      "tanggal": "YYYY-MM-DD",
      "hari_label": "Hari Ini | Besok | Lusa | Minggu Ini",
      "prioritas": "URGENT | HIGH | MEDIUM | LOW",
      "judul": "Judul tugas ringkas (maks 48 char)",
      "nomor_naskah": "Nomor / nama surat manusiawi",
      "rekomendasi_aksi": "Langkah konkret 1 kalimat pendek",
      "koordinasi_dengan": "PIC / Unit spesifik",
      "estimasi": "30 mnt | 1 jam | 2 jam",
      "alasan_prioritas": "Dampak singkat (maks 8 kata)"
    }
  ]
}`;

    const res = await callChatCompletion(systemPrompt, `TANGGAL HARI INI: ${todayIso}\nPENGGUNA UTAMA: ${userLabel}\n\nDAFTAR SURAT:\n${docBriefs}`, settings, 2200);
    const parsed = extractJsonObject(res.text);
    if (!parsed || !Array.isArray(parsed.tasks)) {
        throw new Error('LLM tidak mengembalikan format jadwal JSON yang valid');
    }

    const scheduleObj = {
        generated_at: new Date().toISOString(),
        today: todayIso,
        user_label: userLabel,
        model: res.model || settings.llm_model,
        ringkasan_eksekutif: String(parsed.ringkasan_eksekutif || '').trim(),
        tasks: parsed.tasks.map((t, idx) => ({
            id: String(t.id || `tsk_${idx + 1}`),
            owner_user: String(t.owner_user || userLabel).trim(),
            tanggal: String(t.tanggal || todayIso),
            hari_label: String(t.hari_label || 'Minggu Ini'),
            prioritas: ['URGENT', 'HIGH', 'MEDIUM', 'LOW'].includes(String(t.prioritas || '').toUpperCase())
                ? String(t.prioritas).toUpperCase()
                : 'MEDIUM',
            judul: String(t.judul || 'Tindak Lanjut').slice(0, 70),
            nomor_naskah: String(t.nomor_naskah || 'Disposisi').replace(/^(inbox_|obj_)[A-Za-z0-9_-]+/i, 'Disposisi Naskah'),
            rekomendasi_aksi: String(t.rekomendasi_aksi || '-'),
            koordinasi_dengan: String(t.koordinasi_dengan || '-'),
            estimasi: String(t.estimasi || '30 mnt'),
            alasan_prioritas: String(t.alasan_prioritas || '-'),
            done: false
        }))
    };

    savePersonalSchedule(scheduleObj);
    return scheduleObj;
}

module.exports = {
    getSavedPersonalSchedule,
    generatePersonalSchedule,
    toggleScheduleItemDone,
    getUsersWorkloadSummary
};
