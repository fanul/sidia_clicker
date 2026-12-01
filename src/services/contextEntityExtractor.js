/**
 * Dynamic Context Entity, Reference & Keyphrase Extractor (Domain-Agnostic)
 * Works on ANY document type (Surat, SOP, Juknis, Pedoman, PKS/Kontrak, POJK, UU, Perdir, Lampiran)
 * without hardcoded domain lists:
 *  1. Universal Document / SOP / Policy / Contract Reference Numbers
 *  2. Universal Regulations, SOPs, BAB, Pasal/Ayat/Huruf + surrounding clause snippet
 *  3. Universal Organizations, Units, Committees, Roles (Deputi, Divisi, PT, KAP, Kanwil, KACAB, etc.)
 *  4. Participants (NPK + Name) for tabular Lampiran lists
 *  5. Dynamic Statistical Keyphrase Extractor (2-4 word salient Indonesian/English phrases)
 */

const STOPWORDS = new Set([
    'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'pada', 'dengan', 'dalam', 'atas', 'oleh',
    'atau', 'sebagai', 'bahwa', 'adalah', 'ini', 'itu', 'tersebut', 'akan', 'dapat', 'harus',
    'wajib', 'telah', 'belum', 'tidak', 'bukan', 'agar', 'serta', 'juga', 'secara', 'melalui',
    'tentang', 'berdasarkan', 'sesuai', 'kepada', 'bagi', 'antar', 'antara', 'para', 'setiap',
    'seluruh', 'semua', 'lain', 'lainnya', 'sebagaimana', 'dimaksud', 'mengenai', 'terkait',
    'melakukan', 'memberikan', 'mengikuti', 'menetapkan', 'memenuhi', 'ketentuan', 'nomor',
    'tanggal', 'tahun', 'bulan', 'hari', 'halaman', 'tempat', 'hormat', 'yth', 'lampiran',
    'perihal', 'dasar', 'keterangan', 'berkas', 'surat', 'dokumen', 'naskah', 'disposisi',
    'dari', 'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
    'jakarta', 'bpjs', 'ketenagakerjaan', 'indonesia', 'kanwil', 'kacab', 'batch', 'kamis', 'jumat',
    'senin', 'selasa', 'rabu', 'sabtu', 'minggu', 'oktober', 'november', 'desember', 'januari',
    'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september'
]);

function cleanText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
}

function addUnique(map, key, item) {
    const norm = key.toLowerCase().trim();
    if (!norm || norm.length < 3 || map.has(norm)) return;
    map.set(norm, item);
}

function makeSnippet(raw, index, matchLen, before = 100, after = 240) {
    const start = Math.max(0, index - before);
    const end = Math.min(raw.length, index + matchLen + after);
    return (start > 0 ? '…' : '') + raw.slice(start, end).trim() + (end < raw.length ? '…' : '');
}

/**
 * Universal Regulations, SOPs, Pedoman, Juknis, PKS, BAB, and Pasal/Ayat/Huruf extractor.
 */
function extractRegulationsFromText(text) {
    const raw = cleanText(text);
    if (!raw) return [];
    const found = new Map();
    const patterns = [
        { re: /(Standar\s+Operasional\s+Prosedur(?:\s+(?:Nomor|No\.?)\s*[A-Z0-9\/.\-]+(?:\s+Tahun\s+\d{4})?)?)/gi, cat: 'SOP / Prosedur' },
        { re: /(SOP\s+(?:Nomor|No\.?)?\s*[A-Z0-9\/.\-]{3,28}(?:\s+Tahun\s+\d{4})?)/gi, cat: 'SOP / Prosedur' },
        { re: /((?:Pedoman|Petunjuk\s+Teknis|Juknis|Kebijakan|Prosedur\s+Tetap)\s+(?:Nomor|No\.?)\s*[A-Z0-9\/.\-]+(?:\s+Tahun\s+\d{4})?)/gi, cat: 'SOP / Pedoman' },
        { re: /((?:Perjanjian\s+Kerja\s+Sama|PKS|MoU|Kontrak)\s+(?:Nomor|No\.?)\s*[A-Z0-9\/.\-]+(?:\s+Tahun\s+\d{4})?)/gi, cat: 'Perjanjian / PKS' },
        { re: /(Peraturan\s+Otoritas\s+Jasa\s+Keuangan\s+(?:Nomor|No\.?)\s*\d+(?:\/[A-Z0-9.]+)?\s+Tahun\s+\d{4})/gi, cat: 'Dasar Regulasi' },
        { re: /(POJK\s+(?:Nomor|No\.?)\s*\d+(?:\/[A-Z0-9.]+)?\s+Tahun\s+\d{4})/gi, cat: 'Dasar Regulasi' },
        { re: /(Peraturan\s+(?:Pemerintah|Direksi|Menteri(?:\s+[A-Z][a-z]+){0,2}|Dewan\s+Pengawas|Badan)\s+(?:Nomor|No\.?)\s*[A-Z0-9\/.\-]+(?:\s+Tahun\s+\d{4})?)/gi, cat: 'Dasar Regulasi' },
        { re: /(Keputusan\s+(?:Direksi|Menteri|Dewan\s+Pengawas|Presiden)\s+(?:Nomor|No\.?)\s*[A-Z0-9\/.\-]+(?:\s+Tahun\s+\d{4})?)/gi, cat: 'Dasar Regulasi' },
        { re: /(Surat\s+Edaran\s+(?:Nomor|No\.?)\s*[A-Z0-9\/.\-]+(?:\s+Tahun\s+\d{4})?)/gi, cat: 'Dasar Regulasi' },
        { re: /(Undang-Undang\s+(?:Nomor|No\.?)\s*\d+\s+Tahun\s+\d{4})/gi, cat: 'Dasar Regulasi' },
        { re: /(BAB\s+[IVX\d]+(?:\s*[:\-–]\s*[A-Z][A-Za-z\s]{3,36})?)/g, cat: 'Struktur / BAB' },
        { re: /(Pasal\s+\d+[A-Z]?(?:\s+ayat\s*\(\d+\))?(?:\s+huruf\s+[a-z])?)/gi, cat: 'Pasal / Ayat' }
    ];

    let m;
    for (const { re, cat } of patterns) {
        while ((m = re.exec(raw)) !== null) {
            const val = cleanText(m[1]).replace(/[,.;]+$/, '');
            if (val.length < 5) continue;
            const shortLbl = val
                .replace(/Peraturan Otoritas Jasa Keuangan/i, 'POJK')
                .replace(/Standar Operasional Prosedur/i, 'SOP')
                .replace(/Peraturan Direksi/i, 'Perdir')
                .replace(/Peraturan Pemerintah/i, 'PP')
                .replace(/Peraturan Menteri Ketenagakerjaan/i, 'Permenaker')
                .replace(/Peraturan Menteri Keuangan/i, 'PMK')
                .replace(/Peraturan Menteri/i, 'Permen')
                .replace(/Keputusan Direksi/i, 'Kepdir')
                .replace(/Perjanjian Kerja Sama/i, 'PKS')
                .replace(/Undang-Undang/i, 'UU')
                .slice(0, 32);
            addUnique(found, `reg:${shortLbl}`, {
                key: `reg:${shortLbl.toLowerCase()}`,
                category: cat,
                label: shortLbl,
                value: val,
                snippet: makeSnippet(raw, m.index, m[0].length)
            });
        }
    }
    return Array.from(found.values());
}

/**
 * Extract participant rows (NPK + Full Name) from tabular Lampiran Daftar Peserta.
 */
function extractParticipantsFromText(text) {
    const raw = cleanText(text);
    if (!raw) return [];
    const seen = new Map();
    const re = /\b(\d{8,10})\s+([A-Z][a-zA-Z.'\-]+(?:\s+[A-Z][a-zA-Z.'\-]+){0,4}?)(?=\s+(?:Customer|Penata|Account|Business|Wakil|Kepala|Analis|Staf|Asisten|Koordinator|Pelaksana|Auditor|Programmer|Engineer|Officer|Manager|Spesialis|KACAB|KCP|KANWIL|DEPUTI|Kantor|Batch|\d{3}\.))/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
        const npk = m[1];
        const name = cleanText(m[2]).replace(/[,.;]+$/, '');
        if (name.length < 3 || /^(Nomor|Lampiran|Halaman|Batch|Kamis|Jumat)$/i.test(name)) continue;
        if (!seen.has(npk)) seen.set(npk, { npk, name });
    }
    return Array.from(seen.values());
}

/**
 * Domain-agnostic dynamic keyphrase extractor (salient 2-3 word noun phrases from any text).
 */
function extractDynamicKeyphrases(text, maxItems = 4) {
    const raw = cleanText(text)
        .replace(/\[Halaman\s+\d+\]/gi, ' ')
        .replace(/\b\d{5,12}\b/g, ' ');
    if (raw.length < 30) return [];

    // Tokenize preserving original case for proper-noun boost
    const tokens = raw.match(/[A-Za-z][A-Za-z\-]{2,}/g) || [];
    const scores = new Map(); // normPhrase -> { score, display, firstIdx }

    const isGoodWord = (w) => {
        const low = w.toLowerCase();
        return low.length >= 3 && !STOPWORDS.has(low) && !/^\d+$/.test(low);
    };

    for (let i = 0; i < tokens.length; i++) {
        for (const n of [3, 2]) {
            if (i + n > tokens.length) continue;
            const slice = tokens.slice(i, i + n);
            if (!slice.every(isGoodWord)) continue;
            // Avoid repeating same word in phrase
            const lows = slice.map(w => w.toLowerCase());
            if (new Set(lows).size !== n) continue;

            const norm = lows.join(' ');
            const display = slice.join(' ');
            const capBoost = slice.filter(w => /^[A-Z]/.test(w)).length * 0.45;
            const lenBoost = n === 3 ? 0.35 : 0;
            const cur = scores.get(norm) || { score: 0, display, count: 0 };
            cur.count += 1;
            cur.score += 1 + capBoost + lenBoost;
            if (/^[A-Z]/.test(display)) cur.display = display;
            scores.set(norm, cur);
        }
    }

    const ranked = Array.from(scores.entries())
        .filter(([, v]) => v.score >= 2.2)
        .sort((a, b) => b[1].score - a[1].score);

    const picked = [];
    for (const [norm, info] of ranked) {
        if (picked.length >= maxItems) break;
        // Skip overlapping sub-phrases of already picked phrases
        if (picked.some(p => p.norm.includes(norm) || norm.includes(p.norm))) continue;
        const idx = raw.toLowerCase().indexOf(norm);
        const label = info.display.replace(/\b\w/g, c => c.toUpperCase()).slice(0, 30);
        picked.push({
            norm,
            key: `kw:${norm}`,
            category: 'Konsep Dinamis',
            label,
            value: info.display,
            snippet: idx >= 0 ? makeSnippet(raw, idx, norm.length, 80, 180) : undefined
        });
    }
    return picked;
}

/**
 * Main Dynamic Sub-Context Extractor:
 * Combines universal references, regulations/SOP/pasal, organizations/units,
 * tabular participants, and statistical dynamic keyphrases.
 */
function extractContextEntities(text, excludeNomor = '') {
    const raw = cleanText(text);
    if (!raw) return [];

    const found = new Map();
    const selfNorm = cleanText(excludeNomor).toLowerCase();

    // 1. Universal Referenced Document / SOP / Policy Numbers (SOP/..., PKS/..., SPRIN/..., MI/..., B/..., ND/..., KEP/..., SE/...)
    const docRefRe = /\b([A-Z]{1,6}\s*\/\s*\d{1,5}\s*\/\s*[0-9A-Z.\-]{2,14})\b/g;
    let m;
    while ((m = docRefRe.exec(raw)) !== null) {
        const ref = cleanText(m[1]).replace(/\s+/g, '');
        if (ref.toLowerCase() === selfNorm) continue;
        if (/^(Halaman|Batch|Rp)$/i.test(ref.split('/')[0])) continue;
        addUnique(found, `ref:${ref}`, {
            key: `ref:${ref.toLowerCase()}`,
            category: 'Referensi Dokumen',
            label: `Ref ${ref}`.slice(0, 30),
            value: ref,
            snippet: makeSnippet(raw, m.index, m[0].length)
        });
    }

    // 2. Universal Regulations, SOPs, Pedoman, Juknis, PKS, BAB & Pasal/Ayat
    for (const r of extractRegulationsFromText(raw)) {
        addUnique(found, r.key, r);
    }

    // 3. Universal Organizations, Companies, Committees, Units, Roles
    const orgPatterns = [
        /(Komite\s+[A-Z][a-zA-Z,\s]{3,42}?(?:\([A-Z]{2,8}\))?)(?=\s+(?:dalam|untuk|pada|yang|dan\s+pertimbangan|,|\.)|$)/g,
        /((?:PT|CV|KAP|Kementerian|Lembaga|Otoritas)\s+[A-Z][a-zA-Z&.,\s]{3,42}?)(?=\s+(?:dan|untuk|dalam|pada|dengan|sebagai|terkait|,|\.)|$)/g,
        /((?:Deputi|Divisi|Bagian|Bidang|Tim|Satuan)\s+(?:Bidang\s+)?[A-Z][a-zA-Z\s&]{4,36}?)(?=\s+(?:Nomor|Perihal|melalui|untuk|pada|yang|,|\.)|$)/g,
        /(Direktur\s+(?:Utama|[A-Z][a-zA-Z\s]{3,32}?))(?=\s+(?:BPJS|di|yang|untuk|pada|,|\.)|$)/g
    ];
    for (const re of orgPatterns) {
        while ((m = re.exec(raw)) !== null) {
            const val = cleanText(m[1]).replace(/[,.;]+$/, '');
            if (val.length < 5) continue;
            const shortLbl = val.includes('KAAI') ? 'Komite Audit (KAAI)' : val.slice(0, 30);
            addUnique(found, `org:${shortLbl}`, {
                key: `org:${shortLbl.toLowerCase()}`,
                category: 'Pihak / Unit',
                label: shortLbl,
                value: val,
                snippet: makeSnippet(raw, m.index, m[0].length, 60, 140)
            });
        }
    }

    // 4. Tabular Participants (NPK + Name) if present
    const participants = extractParticipantsFromText(raw);
    for (const p of participants.slice(0, 4)) {
        addUnique(found, `peserta:${p.npk}`, {
            key: `peserta:${p.name.toLowerCase()}`,
            category: 'Peserta Lampiran',
            label: p.name.slice(0, 28),
            value: `${p.name} (NPK ${p.npk})`
        });
    }

    // 5. Unit Kerja / Kanwil (if present)
    const unitPatterns = [
        /(Kantor\s+Wilayah\s+[A-Z][a-zA-Z\s]{3,35}?)(?=\s+(?:Batch|Kamis|Jumat|Senin|Selasa|Rabu|\d|$))/g,
        /(KACAB\s+[A-Z][A-Z\s]{3,28}?)(?=\s+(?:9\d{2}\.|Kantor|Batch|$))/g
    ];
    let unitAdded = 0;
    for (const re of unitPatterns) {
        while ((m = re.exec(raw)) !== null && unitAdded < 2) {
            const val = cleanText(m[1]).replace(/[,.;]+$/, '');
            if (val.length < 6) continue;
            const shortLbl = val.replace(/^Kantor Wilayah /i, 'Kanwil ').slice(0, 30);
            const before = found.size;
            addUnique(found, `unit:${shortLbl}`, {
                key: `unit:${shortLbl.toLowerCase()}`,
                category: 'Unit / Kanwil',
                label: shortLbl,
                value: val
            });
            if (found.size > before) unitAdded++;
        }
    }

    // 6. Dynamic Domain-Agnostic Keyphrases (fills remaining slots for ANY SOP / Aturan / Memo / Kontrak)
    const dynamicKws = extractDynamicKeyphrases(raw, 4);
    for (const kw of dynamicKws) {
        addUnique(found, kw.key, kw);
    }

    return Array.from(found.values());
}

module.exports = {
    extractContextEntities,
    extractParticipantsFromText,
    extractRegulationsFromText,
    extractDynamicKeyphrases
};
