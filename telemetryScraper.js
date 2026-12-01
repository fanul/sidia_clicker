/**
 * SIDIA Document Telemetry Scraper
 * Extracts structured disposisi naskah, detail disposisi (many),
 * feedback staff lainnya (many), disposisi staff lainnya (many), and metadata.
 */

const chalk = require('chalk');

/**
 * Emit structured telemetry line to stdout for AccountPool & live animation
 */
function emitTelemetry(payload) {
    try {
        console.log('[TELEM] ' + JSON.stringify(payload));
    } catch {}
}

/**
 * Scrape rich document telemetry from the active SIDIA document detail page
 * @param {import('puppeteer').Page} page
 * @returns {Promise<Object>}
 */
async function scrapeDocumentTelemetry(page) {
    const url = page.url();
    const scraped = await page.evaluate(() => {
        const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

        const result = {
            nomor_naskah: '',
            perihal: '',
            pengirim: '',
            tanggal: '',
            disposisi: {
                dari: '',
                kepada: '',
                pesan: '',
                date: ''
            },
            detail_disposisi: [],
            feedback_staff_lain: [],
            disposisi_staff_lain: [],
            raw_sections: []
        };

        // Helper: find value next to label text in cards/rows/tables
        const bodyText = document.body ? document.body.innerText : '';
        const extractByRegex = (patterns) => {
            for (const re of patterns) {
                const m = bodyText.match(re);
                if (m && m[1]) return clean(m[1]).slice(0, 300);
            }
            return '';
        };

        result.nomor_naskah = extractByRegex([
            /Nomor\s*(?:Naskah|Surat)?\s*[:\-]\s*([^\n]+)/i,
            /No\.?\s*(?:Naskah|Surat)\s*[:\-]\s*([^\n]+)/i
        ]);
        result.perihal = extractByRegex([
            /(?:Perihal|Hal)\s*[:\-]\s*([^\n]+)/i
        ]);
        result.pengirim = extractByRegex([
            /(?:Pengirim|Dari)\s*[:\-]\s*([^\n]+)/i
        ]);
        result.tanggal = extractByRegex([
            /(?:Tanggal\s*(?:Naskah|Surat|Diterima)?|Tgl\.?)\s*[:\-]\s*([^\n]+)/i
        ]);

        // Scan Vuetify cards, panels, timelines, and tables
        const cards = Array.from(document.querySelectorAll('.v-card, .v-expansion-panel, .v-timeline-item, .v-list, table'));
        const seenDetail = new Set();
        const seenFeedback = new Set();
        const seenDispOther = new Set();

        for (const el of cards) {
            const headingEl = el.querySelector('.v-card__title, .v-expansion-panel-header, .v-subheader, h1, h2, h3, h4, thead');
            const heading = clean(headingEl ? headingEl.textContent : '');
            const headingLower = heading.toLowerCase();
            const fullText = clean(el.innerText || el.textContent);
            if (!fullText || fullText.length < 5) continue;

            // Parse key-value pairs inside the card/item (supports both "Dari: X" and colon-less "Dari X Kepada Y Pesan Z Date D")
            const parseFields = (txt) => {
                const pick = (re) => {
                    const m = txt.match(re);
                    return m && m[1] ? clean(m[1]).slice(0, 250) : '';
                };
                return {
                    dari: pick(/(?:Dari|Pengirim|Oleh)(?:\s*:\s*|\s+)([^|\n]+?)(?=\s+(?:Kepada|Tujuan|Penerima|Pesan|Catatan|Tanggal|Tgl|Date|Sifat|Status)\b|$)/i),
                    kepada: pick(/(?:Kepada|Tujuan|Penerima)(?:\s*:\s*|\s+)([^|\n]+?)(?=\s+(?:Dari|Pesan|Catatan|Tanggal|Tgl|Date|Sifat|Status)\b|$)/i),
                    pesan: pick(/(?:Pesan|Catatan|Isi\s*Disposisi|Instruksi|Feedback|Umpan\s*Balik|Tanggapan)(?:\s*:\s*|\s+)([^|\n]+?)(?=\s+(?:Tanggal|Tgl|Date|Waktu|Dari|Kepada|Status)\b|$)/i),
                    date: pick(/(?:Tanggal|Tgl|Waktu|Date)(?:\s*:\s*|\s+)([^|\n]+?)(?=\s+(?:Dari|Kepada|Pesan|Status)\b|$)/i)
                        || pick(/(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/)
                        || pick(/(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Ags|Sep|Okt|Nov|Des)[a-z]*\s+\d{4}(?:\s+\d{1,2}:\d{2})?)/i)
                };
            };

            // 1. Main Disposisi Naskah block
            if (headingLower.includes('disposisi') && !headingLower.includes('detail') && !headingLower.includes('staff') && !headingLower.includes('lain')) {
                const f = parseFields(fullText);
                if (!result.disposisi.dari && f.dari) result.disposisi.dari = f.dari;
                if (!result.disposisi.kepada && f.kepada) result.disposisi.kepada = f.kepada;
                if (!result.disposisi.pesan && f.pesan) result.disposisi.pesan = f.pesan;
                if (!result.disposisi.date && f.date) result.disposisi.date = f.date;
            }

            // 2. Detail Disposisi Naskah (many rows/items)
            if (headingLower.includes('detail disposisi') || headingLower.includes('riwayat disposisi') || headingLower.includes('lembar disposisi')) {
                const subItems = el.querySelectorAll('tbody tr, .v-list-item, .v-timeline-item');
                const itemsToParse = subItems.length > 0 ? Array.from(subItems) : [el];
                for (const item of itemsToParse) {
                    const t = clean(item.innerText || item.textContent);
                    if (!t || t.length < 8 || /^informasi\s+disposisi\s+staff\s+lainnya$/i.test(t)) continue;
                    const cols = Array.from(item.querySelectorAll('td')).map(td => clean(td.textContent));
                    const f = cols.length >= 3
                        ? { dari: cols[0] || '', kepada: cols[1] || '', pesan: cols[2] || '', date: cols[3] || '', status: cols[4] || '' }
                        : { ...parseFields(t), raw: t.slice(0, 300) };
                    const sig = `${f.dari}|${f.kepada}|${f.pesan}|${f.date}`;
                    if ((f.dari || f.kepada || f.pesan) && !seenDetail.has(sig)) {
                        seenDetail.add(sig);
                        result.detail_disposisi.push(f);
                    }
                }
            }

            // 3. Feedback Staff Lainnya (many)
            if (headingLower.includes('feedback') || headingLower.includes('umpan balik') || headingLower.includes('tanggapan')) {
                const subItems = el.querySelectorAll('tbody tr, .v-list-item, .v-timeline-item, .v-card');
                const itemsToParse = subItems.length > 0 ? Array.from(subItems) : [el];
                for (const item of itemsToParse) {
                    const t = clean(item.innerText || item.textContent);
                    if (!t || t.length < 6 || /^(feedback\s+staff\s+lainnya|tulis\s+feedback|belum\s+ada\s+feedback)$/i.test(t) || t.toLowerCase().includes('tulis feedback')) continue;
                    const cols = Array.from(item.querySelectorAll('td')).map(td => clean(td.textContent));
                    const f = parseFields(t);
                    const entry = cols.length >= 2
                        ? { nama: cols[0] || '', pesan: cols[1] || '', date: cols[2] || '', raw: t.slice(0, 250) }
                        : { nama: f.dari || '', pesan: f.pesan || t.slice(0, 250), date: f.date || '', raw: t.slice(0, 250) };
                    const sig = `${entry.nama}|${entry.pesan}|${entry.date}`;
                    if (!seenFeedback.has(sig)) {
                        seenFeedback.add(sig);
                        result.feedback_staff_lain.push(entry);
                    }
                }
            }

            // 4. Disposisi Staff Lainnya (many)
            if (headingLower.includes('disposisi staff') || headingLower.includes('disposisi lain') || headingLower.includes('disposisi diteruskan')) {
                const subItems = el.querySelectorAll('tbody tr, .v-list-item, .v-timeline-item');
                const itemsToParse = subItems.length > 0 ? Array.from(subItems) : [el];
                for (const item of itemsToParse) {
                    const t = clean(item.innerText || item.textContent);
                    if (!t || t.length < 8 || /^informasi\s+disposisi\s+staff\s+lainnya$/i.test(t)) continue;
                    const cols = Array.from(item.querySelectorAll('td')).map(td => clean(td.textContent));
                    const f = cols.length >= 3
                        ? { dari: cols[0] || '', kepada: cols[1] || '', pesan: cols[2] || '', date: cols[3] || '' }
                        : { ...parseFields(t), raw: t.slice(0, 250) };
                    const sig = `${f.dari}|${f.kepada}|${f.pesan}|${f.date}`;
                    if (!seenDispOther.has(sig)) {
                        seenDispOther.add(sig);
                        result.disposisi_staff_lain.push(f);
                    }
                }
            }

            // Keep compact section snapshot for flexible NoSQL-like inspection
            if (heading && result.raw_sections.length < 12) {
                result.raw_sections.push({
                    title: heading.slice(0, 120),
                    excerpt: fullText.slice(0, 400)
                });
            }
        }

        // Fallback fill for main disposisi from first detail_disposisi if empty
        if (!result.disposisi.dari && result.detail_disposisi.length > 0) {
            result.disposisi = {
                dari: result.detail_disposisi[0].dari || result.pengirim || '',
                kepada: result.detail_disposisi[0].kepada || '',
                pesan: result.detail_disposisi[0].pesan || '',
                date: result.detail_disposisi[0].date || result.tanggal || ''
            };
        }

        return result;
    });

    scraped.url = url;
    scraped.scraped_at = new Date().toISOString();

    console.log(chalk.cyan(
        `      📊 Telemetri terkumpul: ${scraped.nomor_naskah || '(no-id)'} | ` +
        `Detail Disposisi: ${scraped.detail_disposisi.length} | ` +
        `Feedback Staff: ${scraped.feedback_staff_lain.length} | ` +
        `Disposisi Lain: ${scraped.disposisi_staff_lain.length}`
    ));

    emitTelemetry({
        stage: 'opening_doc',
        stageLabel: 'Crawling Telemetri Naskah',
        detail: `${scraped.nomor_naskah || 'Naskah'} — ${scraped.perihal ? scraped.perihal.slice(0, 45) : 'Metadata diekstrak'}`,
        docInfo: {
            nomor_naskah: scraped.nomor_naskah,
            perihal: scraped.perihal,
            dari: scraped.disposisi.dari || scraped.pengirim,
            kepada: scraped.disposisi.kepada,
            pesan: scraped.disposisi.pesan,
            date: scraped.disposisi.date || scraped.tanggal,
            detail_count: scraped.detail_disposisi.length,
            feedback_count: scraped.feedback_staff_lain.length,
            disposisi_other_count: scraped.disposisi_staff_lain.length
        }
    });

    return scraped;
}

module.exports = {
    emitTelemetry,
    scrapeDocumentTelemetry
};
