/**
 * Document Processor Module
 * Handles processing of individual documents with comprehensive verification
 */

const chalk = require('chalk');
const { sleep } = require('./utils');
const { clickAndVerify } = require('./verification');
const {
    extractDocId,
    isDocumentResolved,
    upsertDocument,
    markDocumentProcessed,
    markDocumentSkipped,
    recordPageElements
} = require('./db');
const { enrichDocumentBeforeFeedback, resolveFeedbackMessage } = require('./src/services/documentEnrichmentService');

/**
 * Smart button finder - searches for buttons using multiple strategies
 * @param {Page} page - Puppeteer page instance
 * @param {Object} options - Search options
 * @returns {Promise<Object>} Button finding result
 */
async function findButtonSmart(page, options) {
    const {
        buttonText,           // Text to search for (exact or includes)
        searchType = 'includes', // 'exact' or 'includes'
        mustBeEnabled = true,  // Button must be enabled
        mustBeVisible = true,  // Button must be visible
        timeout = 8000,        // How long to wait for button to appear
        searchScope = null     // CSS selector for search scope (null = entire page)
    } = options;

    console.log(chalk.gray(`🔍 Smart find: "${buttonText}" (${searchType})...`));

    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
        try {
            const searchResult = await page.evaluate((searchOptions) => {
                const {
                    buttonText,
                    searchType,
                    mustBeEnabled,
                    mustBeVisible,
                    searchScope
                } = searchOptions;

                // Determine search scope
                const scope = searchScope ? document.querySelector(searchScope) : document;
                if (!scope) return { found: false, reason: 'scope_not_found' };

                // Find all buttons
                const buttons = Array.from(scope.querySelectorAll('button, .v-btn, [type="button"], [role="button"]'));

                for (const btn of buttons) {
                    const text = (btn.textContent || '').trim();
                    const isVisible = btn.offsetParent !== null;
                    const isEnabled = !btn.disabled && !btn.classList.contains('v-btn--disabled');

                    // Check visibility and enabled requirements
                    if (mustBeVisible && !isVisible) continue;
                    if (mustBeEnabled && !isEnabled) continue;

                    // Check text match (hindari 'Feedback Staff Lainnya' jika mencari 'Feedback')
                    const lowerText = text.toLowerCase();
                    let textMatches = false;
                    if (buttonText === 'Feedback' && (lowerText.includes('staff lainnya') || lowerText.includes('staf lainnya'))) {
                        textMatches = false;
                    } else if (searchType === 'exact') {
                        textMatches = text === buttonText;
                    } else {
                        textMatches = text.includes(buttonText);
                    }

                    if (textMatches) {
                        return {
                            found: true,
                            text: text,
                            isVisible: isVisible,
                            isEnabled: isEnabled
                        };
                    }
                }

                return { found: false, reason: 'no_match' };
            }, { buttonText, searchType, mustBeEnabled, mustBeVisible, searchScope });

            if (searchResult.found) {
                console.log(chalk.green(`✅ Found button: "${searchResult.text}"`));
                return searchResult;
            }

            // Wait a bit before retrying
            await sleep(500);

        } catch (error) {
            console.log(chalk.yellow(`⚠ Search attempt failed: ${error.message}, retrying...`));
            await sleep(1000);
        }
    }

    console.log(chalk.yellow(`⚠ Button "${buttonText}" not found after ${timeout}ms`));
    return { found: false, reason: 'timeout' };
}

/**
 * Process a single document - Using comprehensive verification for every operation
 * @param {Page} page - Puppeteer page instance
 * @param {Object} config - Configuration object
 * @returns {Promise<boolean>} True if processed successfully
 */
async function processSingleDocument(page, config, targetIndex = 0) {
    try {
        console.log(chalk.gray(`      📄 Processing document (baris: ${targetIndex + 1})...`));

        // STEP 1: Click "Lihat" button
        const lihatResult = await clickLihatButton(page, targetIndex);
        if (!lihatResult.success) {
            return false;
        }

        console.log(chalk.green('      ✓ Lihat button clicked successfully'));

        // STEP 2: Wait for detail page navigation & AJAX content to actually finish rendering
        console.log(chalk.gray('      → Waiting for detail page & AJAX content to render...'));
        let detailReady = false;
        let reloadedOnce = false;
        for (let w = 1; w <= 14; w++) {
            await sleep(1000);
            const state = await page.evaluate(() => {
                const url = window.location.href || '';
                const isDetailUrl = /[?&]obj=/.test(url) || /\/inbox\/[A-Za-z0-9_-]+/.test(url);
                const hasLoading = document.querySelector('.v-progress-linear, .v-progress-circular, [role="progressbar"]') !== null;
                const btns = Array.from(document.querySelectorAll('button, .v-btn, [type="button"]'))
                    .filter(b => b.offsetParent !== null)
                    .map(b => (b.textContent || '').trim().toUpperCase());
                const hasKembali = btns.some(t => t.includes('KEMBALI') || t.includes('BACK'));
                const hasFullPdf = btns.some(t => t.includes('FULL PDF') || t.includes('UNDUH') || t.includes('PDF'));
                const hasFeedback = btns.some(t => t.includes('FEEDBACK'));
                const bodyLen = (document.body?.innerText || '').trim().length;
                return { isDetailUrl, hasLoading, hasKembali, hasFullPdf, hasFeedback, visibleBtnCount: btns.length, bodyLen };
            });
            if (state.isDetailUrl && !state.hasLoading && (state.hasKembali || state.hasFullPdf || state.hasFeedback)) {
                detailReady = true;
                break;
            }
            if (w >= 5 && state.isDetailUrl && (state.hasKembali || state.hasFullPdf || state.hasFeedback)) {
                detailReady = true;
                break;
            }
            // If Vue SPA navigated to detail URL but rendered blank after 6s, reload once cleanly!
            if (w === 6 && !reloadedOnce && state.isDetailUrl && !state.hasKembali && !state.hasFullPdf && !state.hasFeedback) {
                reloadedOnce = true;
                console.log(chalk.yellow('      → Halaman detail Vue SPA tampak kosong, melakukan reload 1x...'));
                await page.reload({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
            }
        }

        // Check current URL to confirm navigation
        const currentUrl = page.url();
        console.log(chalk.gray(`      → Current URL: ${currentUrl} (detailReady: ${detailReady})`));
        const docId = extractDocId(currentUrl);

        if (!detailReady) {
            console.log(chalk.yellow(`      ⚠ Halaman detail belum selesai termuat (AJAX lambat/kosong) — batal simpan cache agar tidak merusak data, akan dicoba ulang.`));
            return false;
        }

        if (docId) {
            const cached = isDocumentResolved(docId);
            if (cached.resolved) {
                console.log(chalk.yellow(`      ⚡ [SQLite Cache] Dokumen ${docId} berstatus ${cached.status} (${cached.reason}). Melewati langsung (0ms)!`));
                return false;
            }
        }

        // STEP 2.5 (v2): Delegate Telemetry Crawling + Full PDF + Vector Embedding to Enrichment Service
        const enrichment = await enrichDocumentBeforeFeedback(page, currentUrl, docId, targetIndex, config);

        // STEP 3: Wait for and click Feedback button with DB Decoupling & Fast Exit
        console.log(chalk.gray('      → Checking for Feedback button (optimized with SQLite metadata)...'));

        let feedbackButtonFound = false;
        let feedbackAttempts = 0;
        const maxFeedbackAttempts = 6; // Max 6 seconds instead of 30 seconds
        let lastCheck = null;

        while (!feedbackButtonFound && feedbackAttempts < maxFeedbackAttempts) {
            feedbackAttempts++;

            lastCheck = await page.evaluate(() => {
                const buttons = Array.from(document.querySelectorAll('button, .v-btn, [type="button"]'));
                const feedbackBtn = buttons.find(btn => {
                    const text = (btn.textContent || '').trim();
                    const lower = text.toLowerCase();
                    const isOtherStaff = lower.includes('staff lainnya') || lower.includes('staf lainnya');
                    return !isOtherStaff && (lower === 'feedback' || lower === 'beri feedback' || lower.startsWith('feedback')) && btn.offsetParent !== null && !btn.disabled;
                });

                const rawElements = buttons.map(b => ({
                    tag: b.tagName,
                    text: (b.textContent || '').trim(),
                    classes: b.className || '',
                    is_visible: b.offsetParent !== null
                }));

                const buttonTexts = buttons.map(btn => (btn.textContent || '').trim());
                const hasLoading = document.querySelector('.v-progress-linear, .loading, [role="progressbar"]') !== null;

                if (feedbackBtn) {
                    const rect = feedbackBtn.getBoundingClientRect();
                    return {
                        found: true,
                        text: (feedbackBtn.textContent || '').trim(),
                        visible: feedbackBtn.offsetParent !== null,
                        enabled: !feedbackBtn.disabled,
                        position: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                        totalButtons: buttons.length,
                        buttonTexts,
                        hasLoading,
                        rawElements
                    };
                }

                return {
                    found: false,
                    totalButtons: buttons.length,
                    buttonTexts,
                    hasLoading,
                    rawElements
                };
            });

            if (lastCheck.found) {
                feedbackButtonFound = true;
                console.log(chalk.green(`      ✓ Feedback button found: "${lastCheck.text}"`));
                break;
            }

            // Fast Detection: If page finished loading and has staff-only feedback or no action button
            if (!lastCheck.hasLoading && lastCheck.totalButtons >= 4 && feedbackAttempts >= 2) {
                const hasStaffFeedbackOnly = lastCheck.buttonTexts.some(t => t.toLowerCase().includes('staff lainnya'));
                if (hasStaffFeedbackOnly) {
                    console.log(chalk.yellow(`      ℹ [SQLite Decoupling] Terdeteksi dokumen hanya untuk "Feedback Staff Lainnya" (tidak ada form untuk akun ini).`));
                    if (docId) {
                        markDocumentSkipped(docId, 'STAFF_FEEDBACK_ONLY', lastCheck.buttonTexts);
                        recordPageElements(docId, lastCheck.rawElements);
                    }
                    return false;
                }
            }

            await sleep(1000);
        }

        if (!feedbackButtonFound) {
            console.log(chalk.red('      ✗ Feedback button tidak ditemukan pada dokumen ini'));
            if (docId && lastCheck) {
                markDocumentSkipped(docId, 'NO_FEEDBACK_BUTTON', lastCheck.buttonTexts);
                recordPageElements(docId, lastCheck.rawElements);
            }
            return false;
        }

        console.log(chalk.green('      ✓ Feedback button found, clicking...'));

        // Click the feedback button with enhanced Vue.js handling
        console.log(chalk.gray('      → Clicking Feedback button with Vue.js events...'));

        const feedbackClickResult = await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button, .v-btn'));
            for (const btn of buttons) {
                const btnText = (btn.textContent || '').trim();
                const lower = btnText.toLowerCase();
                const isOtherStaff = lower.includes('staff lainnya') || lower.includes('staf lainnya');
                if (!isOtherStaff && (lower === 'feedback' || lower === 'beri feedback' || lower.startsWith('feedback')) && btn.offsetParent !== null && !btn.disabled) {
                    // Get button position for Vue.js events
                    const rect = btn.getBoundingClientRect();

                    // Multiple click approaches for Vue.js
                    // 1. Native click
                    btn.click();

                    // 2. Mouse events with coordinates
                    const events = ['mousedown', 'mouseup', 'click', 'focus'];
                    events.forEach(eventType => {
                        const event = new MouseEvent(eventType, {
                            bubbles: true,
                            cancelable: true,
                            view: window,
                            clientX: rect.x + rect.width / 2,
                            clientY: rect.y + rect.height / 2
                        });
                        btn.dispatchEvent(event);
                    });

                    // 3. Additional Vue-specific events
                    btn.dispatchEvent(new Event('input', { bubbles: true }));
                    btn.dispatchEvent(new Event('change', { bubbles: true }));

                    return { clicked: true };
                }
            }
            return { clicked: false };
        });

        if (!feedbackClickResult.clicked) {
            console.log(chalk.red('      ✗ Failed to click Feedback button'));
            return false;
        }

        console.log(chalk.green('      ✓ Feedback button clicked successfully'));

        // Wait for AJAX to load the feedback section with textarea
        console.log(chalk.gray('      → Waiting for feedback AJAX to load textarea...'));

        // Wait for textarea to appear with longer retry time for AJAX
        let textareaFound = false;
        let textareaAttempts = 0;
        const maxTextareaAttempts = 20; // Increased from 10 to 20 (up to 20 seconds)

        while (!textareaFound && textareaAttempts < maxTextareaAttempts) {
            textareaAttempts++;
            console.log(chalk.gray(`      → Textarea search attempt ${textareaAttempts}/${maxTextareaAttempts}...`));

            const textareaCheck = await page.evaluate(() => {
                const textarea = document.querySelector('textarea');
                if (!textarea) return { found: false };

                return {
                    found: true,
                    visible: textarea.offsetParent !== null,
                    id: textarea.id,
                    name: textarea.name,
                    placeholder: textarea.placeholder,
                    value: textarea.value
                };
            });

            if (textareaCheck.found && textareaCheck.visible) {
                textareaFound = true;
                console.log(chalk.green(`      ✓ Textarea found: ${textareaCheck.id || textareaCheck.name}`));

                // Determine feedback text (LLM contextual reply if toggle ON, otherwise default)
                const feedbackText = await resolveFeedbackMessage(enrichment, config);
                console.log(chalk.gray(`      → Filling textarea with: "${feedbackText}"`));

                // First, focus the textarea using JavaScript
                await page.evaluate(() => {
                    const textarea = document.querySelector('textarea');
                    if (textarea) {
                        textarea.click();
                        textarea.focus();
                    }
                });

                await sleep(500);

                // Use Puppeteer's type method for more reliable Vue.js reactivity
                try {
                    // Clear any existing content first
                    await page.evaluate(() => {
                        const textarea = document.querySelector('textarea');
                        if (textarea) {
                            textarea.value = '';
                            textarea.dispatchEvent(new Event('input', { bubbles: true }));
                        }
                    });

                    await sleep(200);

                    // Type the text character by character using Puppeteer
                    await page.type('textarea', feedbackText, { delay: 50 });

                    console.log(chalk.green('      ✓ Textarea filled using Puppeteer type method'));

                } catch (typeError) {
                    console.log(chalk.yellow(`      ⚠ Puppeteer type failed, trying JavaScript method: ${typeError.message}`));

                    // Fallback to JavaScript method
                    await page.evaluate((text) => {
                        const textarea = document.querySelector('textarea');
                        if (textarea) {
                            textarea.click();
                            textarea.focus();
                            textarea.value = '';
                            textarea.value = text;

                            // Trigger comprehensive Vue.js events
                            const events = ['input', 'change', 'blur', 'keydown', 'keyup', 'keypress'];
                            events.forEach(eventName => {
                                textarea.dispatchEvent(new Event(eventName, { bubbles: true }));
                            });

                            return { filled: true, value: textarea.value };
                        }
                        return { filled: false };
                    }, feedbackText);
                }

                await sleep(1000);

                // Verify the text was filled
                const verifyFill = await page.evaluate(() => {
                    const textarea = document.querySelector('textarea');
                    return textarea ? textarea.value : '';
                });

                if (verifyFill.includes(feedbackText)) {
                    console.log(chalk.green(`      ✓ Textarea verified with: "${verifyFill}"`));
                } else {
                    console.log(chalk.yellow(`      ⚠ Textarea value: "${verifyFill}" (expected: "${feedbackText}")`));

                    // Try one more time with direct value setting
                    console.log(chalk.gray('      → Attempting direct value setting...'));
                    await page.evaluate((text) => {
                        const textarea = document.querySelector('textarea');
                        if (textarea) {
                            textarea.value = text;
                            textarea.dispatchEvent(new Event('input', { bubbles: true }));
                            textarea.dispatchEvent(new Event('change', { bubbles: true }));
                            textarea.dispatchEvent(new Event('blur', { bubbles: true }));

                            // Also try triggering on parent elements
                            let parent = textarea.parentElement;
                            while (parent) {
                                parent.dispatchEvent(new Event('input', { bubbles: true }));
                                parent = parent.parentElement;
                            }
                        }
                    }, feedbackText);

                    await sleep(500);

                    // Final verification
                    const finalVerify = await page.evaluate(() => {
                        const textarea = document.querySelector('textarea');
                        return textarea ? textarea.value : '';
                    });

                    console.log(chalk.gray(`      → Final textarea value: "${finalVerify}"`));
                }

                break;
            } else {
                console.log(chalk.yellow(`      → Textarea not visible yet, waiting...`));
                await sleep(1000); // Wait 1 second between attempts (increased from 500ms)

                // On every 5th attempt, provide more detailed debugging
                if (textareaAttempts % 5 === 0) {
                    const debugInfo = await page.evaluate(() => {
                        const textarea = document.querySelector('textarea');
                        const dialogs = document.querySelectorAll('[role="dialog"], .v-dialog, .v-card');
                        const forms = document.querySelectorAll('form, .v-form');
                        const inputFields = document.querySelectorAll('input, textarea, .v-input');

                        return {
                            hasTextarea: textarea !== null,
                            textareaVisible: textarea ? textarea.offsetParent !== null : false,
                            dialogCount: dialogs.length,
                            formCount: forms.length,
                            inputCount: inputFields.length,
                            // Check if there's a loading indicator
                            hasLoading: document.querySelector('.v-progress-linear, .loading, [role="progressbar"]') !== null
                        };
                    });

                    console.log(chalk.gray(`      → Debug: Textarea=${debugInfo.hasTextarea}, Visible=${debugInfo.textareaVisible}, Dialogs=${debugInfo.dialogCount}, Forms=${debugInfo.formCount}, Loading=${debugInfo.hasLoading}`));
                }
            }
        }

        if (!textareaFound) {
            console.log(chalk.red(`      ✗ Textarea not found after ${maxTextareaAttempts} attempts`));
            console.log(chalk.yellow('      → Feedback section may not have loaded properly, or Feedback button click failed'));

            // Final debug info
            const finalDebug = await page.evaluate(() => {
                const buttons = Array.from(document.querySelectorAll('button, .v-btn'));
                return {
                    totalButtons: buttons.length,
                    buttonTexts: buttons.slice(0, 15).map(btn => (btn.textContent || '').trim()),
                    hasTextarea: document.querySelector('textarea') !== null,
                    hasForms: document.querySelectorAll('form, .v-form').length > 0,
                    url: window.location.href
                };
            });

            console.log(chalk.gray('      → Final state:', JSON.stringify(finalDebug, null, 2)));
            return false;
        }

        // STEP 5: Wait a moment for Simpan button to become available
        console.log(chalk.gray('      → Waiting for Simpan button to become available...'));
        await sleep(3000);

        // Add debugging to check current page state
        const pageState = await page.evaluate(() => {
            const textarea = document.querySelector('textarea');
            const allButtons = Array.from(document.querySelectorAll('button, .v-btn, [type="button"]'));
            const simpanButtons = allButtons.filter(btn => {
                const text = (btn.textContent || '').trim();
                return text.includes('Simpan') || text.includes('SIMPAN');
            });

            return {
                textareaValue: textarea ? textarea.value : null,
                textareaDisabled: textarea ? textarea.disabled : null,
                totalButtons: allButtons.length,
                simpanButtonsFound: simpanButtons.length,
                simpanButtonDetails: simpanButtons.map(btn => ({
                    text: (btn.textContent || '').trim(),
                    disabled: btn.disabled,
                    visible: btn.offsetParent !== null,
                    classes: Array.from(btn.classList)
                }))
            };
        });

        // Production: Minimal logging
        console.log(chalk.gray(`      → Textarea: "${pageState.textareaValue}", Simpan buttons: ${pageState.simpanButtonsFound}`));

        // STEP 6: Click Simpan button
        console.log(chalk.gray('      → Looking for Simpan button...'));

        const simpanResult = await clickButtonSmart('Simpan', page);
        if (!simpanResult.success) {
            console.log(chalk.red('      ✗ Simpan button not found/clicked'));
            console.log(chalk.gray('      → This might mean the textarea filling did not trigger Vue.js reactivity'));
            // DEBUGGING: Screenshots disabled by default, enable via ENABLE_SCREENSHOTS=true
            // console.log(chalk.gray('      → Taking screenshot for debugging...'));
            //
            // try {
            //     await page.screenshot({
            //         path: 'screenshots/simpan_button_not_found.png',
            //         fullPage: true
            //     });
            //     console.log(chalk.gray('      → Screenshot saved: screenshots/simpan_button_not_found.png'));
            // } catch (e) {
            //     console.log(chalk.gray('      → Could not save screenshot'));
            // }

            return false;
        }

        console.log(chalk.green('      ✓ Simpan button clicked successfully'));

        // STEP 7: Click OK button
        console.log(chalk.gray('      → Looking for OK button...'));

        const okResult = await clickButtonSmart('OK', page);
        if (!okResult.success) {
            return false;
        }

        console.log(chalk.green('      ✓ OK button clicked successfully'));

        // Wait for confirmation dialog to close and Kembali button to appear
        console.log(chalk.gray('      → Waiting for confirmation dialog to close...'));
        let dialogClosed = false;
        for (let i = 0; i < 6; i++) {
            await sleep(1500);
            const isModalActive = await page.evaluate(() => {
                const activeDialogs = Array.from(document.querySelectorAll('.v-dialog--active, [role="dialog"]')).filter(d => {
                    const style = window.getComputedStyle(d);
                    return style.display !== 'none' && style.visibility !== 'hidden' && d.offsetParent !== null;
                });
                return activeDialogs.length > 0;
            });

            if (!isModalActive) {
                dialogClosed = true;
                console.log(chalk.green('      ✓ Confirmation dialog closed'));
                break;
            }
            console.log(chalk.yellow(`      → Dialog still visible, waiting (${i + 1}/6)...`));
        }

        if (!dialogClosed) {
            console.log(chalk.yellow('      ⚠ Dialog may still be closing or closed, continuing to look for Kembali...'));
        }

        // STEP 8: Click Kembali button with enhanced search
        console.log(chalk.gray('      → Looking for Kembali button...'));

        // First, let's debug what buttons are available
        const buttonDebug = await page.evaluate(() => {
            const allButtons = Array.from(document.querySelectorAll('button, .v-btn, [type="button"]'));
            const kembaliCandidates = allButtons.filter(btn => {
                const text = (btn.textContent || '').trim().toUpperCase();
                return text.includes('KEMBALI') || text.includes('Kembali');
            });

            return {
                totalButtons: allButtons.length,
                kembaliCandidates: kembaliCandidates.length,
                kembaliDetails: kembaliCandidates.map(btn => ({
                    text: (btn.textContent || '').trim(),
                    textUpper: (btn.textContent || '').trim().toUpperCase(),
                    disabled: btn.disabled,
                    visible: btn.offsetParent !== null,
                    classes: Array.from(btn.classList),
                    href: btn.getAttribute('href'),
                    onclick: btn.getAttribute('onclick'),
                    id: btn.id,
                    html: btn.innerHTML
                })),
                allButtonTexts: allButtons.slice(0, 20).map(btn => (btn.textContent || '').trim()),
                currentUrl: window.location.href
            };
        });

        // Production: Minimal logging - only essential info
        console.log(chalk.gray(`      → Buttons: ${buttonDebug.totalButtons}, Kembali candidates: ${buttonDebug.kembaliCandidates}`));

        if (buttonDebug.kembaliCandidates > 0) {
            // Check if Kembali button has href attribute (might be a link)
            const hasHref = buttonDebug.kembaliDetails.some(btn => btn.href);
            if (hasHref) {
                console.log(chalk.gray('      → Kembali has href, will use direct navigation'));
            }
        }

        // Try multiple search strategies for Kembali button
        let kembaliClicked = false;
        const maxAttempts = 5;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            console.log(chalk.gray(`      → Kembali search attempt ${attempt}/${maxAttempts}...`));

            // Try to find Kembali button and get its details first
            const buttonSearch = await page.evaluate(() => {
                const allButtons = Array.from(document.querySelectorAll('button, .v-btn, a'));
                const currentUrl = window.location.href;

                for (const btn of allButtons) {
                    const text = (btn.textContent || '').trim();
                    const textUpper = text.toUpperCase();

                    // Check for Kembali in any case
                    if (textUpper.includes('KEMBALI') && btn.offsetParent !== null) {
                        const rect = btn.getBoundingClientRect();
                        return {
                            found: true,
                            text: text,
                            tagName: btn.tagName,
                            href: btn.getAttribute('href'),
                            onclick: btn.getAttribute('onclick'),
                            currentUrl: currentUrl,
                            rect: {
                                x: rect.x,
                                y: rect.y,
                                width: rect.width,
                                height: rect.height
                            }
                        };
                    }
                }
                return { found: false, currentUrl: currentUrl };
            });

            if (buttonSearch.found) {
                console.log(chalk.green(`      ✓ Kembali button found: "${buttonSearch.text}"`));

                // Production: Only log essential info
                if (buttonSearch.href) {
                    console.log(chalk.gray(`      → Type: ${buttonSearch.tagName}, has href`));
                } else {
                    console.log(chalk.gray(`      → Type: ${buttonSearch.tagName}`));
                }

                let navigationSuccessful = false;

                // Strategy 1: If it's an anchor tag with href, navigate directly
                if (buttonSearch.tagName === 'A' && buttonSearch.href) {
                    try {
                        console.log(chalk.gray('      → Strategy 1: Direct href...'));
                        await page.goto(buttonSearch.href, { waitUntil: 'networkidle2' });
                        await sleep(2000);
                        navigationSuccessful = true;
                        console.log(chalk.green('      ✓ Direct href success'));
                    } catch (e) {
                        console.log(chalk.yellow(`      → Direct href failed: ${e.message}`));
                    }
                }

                // Strategy 2: Try click using Puppeteer evaluate on text
                if (!navigationSuccessful) {
                    try {
                        console.log(chalk.gray('      → Strategy 2: Text click...'));
                        const clicked = await page.evaluate((targetText) => {
                            const btns = Array.from(document.querySelectorAll('button, .v-btn, a'));
                            const match = btns.find(b => (b.textContent || '').trim().includes(targetText) && b.offsetParent !== null);
                            if (match) {
                                match.click();
                                return true;
                            }
                            return false;
                        }, buttonSearch.text);

                        if (clicked) {
                            await sleep(2000);
                            const newUrl = page.url();
                            if (newUrl !== buttonSearch.currentUrl) {
                                navigationSuccessful = true;
                                console.log(chalk.green('      ✓ Text click success'));
                            }
                        }
                    } catch (e) {
                        console.log(chalk.yellow(`      → Text click failed: ${e.message}`));
                    }
                }

                // Strategy 3: Use Puppeteer's click with coordinates (HEADLESS COMPATIBLE)
                if (!navigationSuccessful) {
                    try {
                        console.log(chalk.gray('      → Strategy 3: Coordinate click...'));
                        const x = buttonSearch.rect.x + buttonSearch.rect.width / 2;
                        const y = buttonSearch.rect.y + buttonSearch.rect.height / 2;

                        // Multiple coordinate click methods for better headless compatibility
                        await page.mouse.move(x, y);
                        await sleep(100);
                        await page.mouse.down();
                        await sleep(50);
                        await page.mouse.up();
                        await sleep(100);

                        // Also try direct click as backup
                        await page.mouse.click(x, y, { clickCount: 1, delay: 100 });
                        await sleep(2000);

                        // Check if URL changed
                        const newUrl = page.url();
                        if (newUrl !== buttonSearch.currentUrl) {
                            navigationSuccessful = true;
                            console.log(chalk.green('      ✓ Coordinate click success'));
                        } else {
                            console.log(chalk.yellow('      → Coordinate click executed but URL did not change'));
                        }
                    } catch (e) {
                        console.log(chalk.yellow(`      → Coordinate click failed: ${e.message}`));
                    }
                }

                // Strategy 4: JavaScript click with comprehensive Vue.js event handling
                if (!navigationSuccessful) {
                    console.log(chalk.gray('      → Strategy 4: JavaScript click...'));
                    const jsClickResult = await page.evaluate(() => {
                        const allButtons = Array.from(document.querySelectorAll('button, .v-btn, a'));
                        for (const btn of allButtons) {
                            const text = (btn.textContent || '').trim().toUpperCase();
                            if (text.includes('KEMBALI') && btn.offsetParent !== null && !btn.disabled) {
                                // Try multiple click approaches
                                const rect = btn.getBoundingClientRect();

                                // Native click
                                btn.click();

                                // Comprehensive Vue.js event sequence
                                const events = [
                                    'mousedown',
                                    'mouseup',
                                    'click',
                                    'focus',
                                    'touchstart',
                                    'touchend'
                                ];

                                events.forEach(eventType => {
                                    const event = new MouseEvent(eventType, {
                                        bubbles: true,
                                        cancelable: true,
                                        view: window,
                                        clientX: rect.x + rect.width / 2,
                                        clientY: rect.y + rect.height / 2
                                    });
                                    btn.dispatchEvent(event);
                                });

                                // If it's an anchor tag, also try href navigation
                                if (btn.tagName === 'A' && btn.href) {
                                    window.location.href = btn.href;
                                    return { usedHref: true, href: btn.href };
                                }

                                return { clicked: true };
                            }
                        }
                        return { clicked: false };
                    });

                    if (jsClickResult.clicked || jsClickResult.usedHref) {
                        await sleep(2000);
                        navigationSuccessful = true;
                        console.log(chalk.green('      ✓ JavaScript click success'));

                        if (jsClickResult.usedHref) {
                            console.log(chalk.gray('      → Used href navigation'));
                        }
                    }
                }

                // Strategy 5: Try browser back button as last resort
                if (!navigationSuccessful) {
                    console.log(chalk.yellow('      → Strategy 5: Browser back...'));
                    try {
                        await page.goBack({ waitUntil: 'networkidle2' });
                        await sleep(2000);
                        navigationSuccessful = true;
                        console.log(chalk.green('      ✓ Browser back success'));
                    } catch (e) {
                        console.log(chalk.yellow(`      → Browser back failed: ${e.message}`));
                    }
                }

                if (!navigationSuccessful) {
                    console.log(chalk.red('      ✗ All clicking strategies failed'));
                    continue; // Try next attempt
                }

                kembaliClicked = true;

                // Wait for navigation
                console.log(chalk.gray('      → Waiting for navigation to complete...'));
                await sleep(3000);

                // Verify URL changed - successful navigation means document processing complete
                const currentUrl = page.url();
                console.log(chalk.gray(`      → Current URL after Kembali: ${currentUrl}`));

                // Check if we've successfully navigated away from document detail page
                // Success indicators:
                // 1. URL changed from document detail page (not containing /inbox/EGaC...)
                // 2. URL contains /inbox with query params (back on any document list)
                // 3. URL contains /dashboard (acceptable navigation)
                // 4. Has Lihat buttons available (ready for next document)
                const navigationSuccess = await page.evaluate(() => {
                    const currentUrl = window.location.href;

                    // Check if we navigated away from document detail page
                    const leftDocumentDetail = !currentUrl.includes('/inbox/EGaC');

                    // Check if we're back on ANY document list (/inbox with any query params)
                    // This handles various submenus: NKH0016, NKH0002, etc.
                    const onDocumentList = currentUrl.includes('/inbox') &&
                                        (currentUrl.includes('?f=') || currentUrl.includes('?obj='));

                    // Check if we're on dashboard (acceptable)
                    const onDashboard = currentUrl.includes('/dashboard');

                    // Check if we're on home page (less ideal but still success)
                    const onHomePage = currentUrl.endsWith('/') || currentUrl.split('/').length === 4;

                    // Check if we're back on document list (has Lihat buttons)
                    const activeWindow = document.querySelector('.v-window-item--active');
                    let hasLihatButtons = false;
                    if (activeWindow) {
                        const lihatButtons = Array.from(activeWindow.querySelectorAll('button, .v-btn')).filter(btn => {
                            const text = (btn.textContent || '').trim();
                            return text === 'Lihat' || text.includes('Lihat');
                        });
                        hasLihatButtons = lihatButtons.length > 0;
                    }

                    return {
                        leftDocumentDetail,
                        onDocumentList,
                        onDashboard,
                        onHomePage,
                        hasLihatButtons,
                        url: currentUrl,
                        success: leftDocumentDetail && (onDocumentList || onDashboard || onHomePage || hasLihatButtons)
                    };
                });

                if (navigationSuccess.success) {
                    console.log(chalk.green('      ✓ Kembali button navigation successful!'));
                    if (navigationSuccess.onDocumentList) {
                        console.log(chalk.green('      → Back on document list (URL contains /inbox)'));
                    } else if (navigationSuccess.onDashboard) {
                        console.log(chalk.green('      → Back on dashboard (URL: /dashboard)'));
                    } else if (navigationSuccess.hasLihatButtons) {
                        console.log(chalk.green('      → Back on document list (has Lihat buttons)'));
                    } else if (navigationSuccess.onHomePage) {
                        console.log(chalk.yellow('      → Navigated to home page'));
                    } else {
                        console.log(chalk.gray('      → Left document detail page'));
                    }

                    // Only warn if we went to unexpected home page (not dashboard)
                    if (navigationSuccess.onHomePage && !navigationSuccess.onDashboard) {
                        console.log(chalk.yellow('      ⚠ Note: Kembali went to home page'));
                    }

                    break; // Success! Document processing complete
                } else {
                    console.log(chalk.yellow('      → Clicked Kembali but navigation not verified, retrying...'));
                    await sleep(1000);
                }
            } else {
                console.log(chalk.yellow('      → Kembali button not found, waiting before retry...'));
                await sleep(1500);
            }
        }

        if (!kembaliClicked) {
            console.log(chalk.red('      ✗ Kembali button not found after ' + maxAttempts + ' attempts'));

            // DEBUGGING: Screenshots disabled by default, enable via ENABLE_SCREENSHOTS=true
            // // Take screenshot for debugging
            // try {
            //     await page.screenshot({
            //         path: 'screenshots/kembali_button_not_found.png',
            //         fullPage: true
            //     });
            //     console.log(chalk.gray('      → Screenshot saved: screenshots/kembali_button_not_found.png'));
            // } catch (e) {
            //     console.log(chalk.gray('      → Could not save screenshot'));
            // }

            return false;
        }

        console.log(chalk.green('      ✓ Document processing completed successfully'));
        if (docId) {
            markDocumentProcessed(docId, { url: page.url() });
        }
        return true;

    } catch (error) {
        console.log(chalk.red(`      ✗ Error processing document: ${error.message}`));

        // Error recovery: Try to get back to a safe state
        console.log(chalk.gray('      → Attempting error recovery...'));

        try {
            // Check if we're stuck on a document detail page
            const currentUrl = page.url();
            console.log(chalk.gray(`      → Current URL: ${currentUrl}`));

            if (currentUrl.includes('/inbox/') && currentUrl.includes('?obj=')) {
                console.log(chalk.yellow('      → Stuck on document detail page, trying to navigate back...'));

                // Try to click Kembali button to get back to list
                const kembaliFound = await page.evaluate(() => {
                    const buttons = Array.from(document.querySelectorAll('button, .v-btn'));
                    for (const btn of buttons) {
                        const text = (btn.textContent || '').trim().toUpperCase();
                        if (text.includes('KEMBALI') && btn.offsetParent !== null && !btn.disabled) {
                            btn.click();
                            return true;
                        }
                    }
                    return false;
                });

                if (kembaliFound) {
                    console.log(chalk.gray('      → Clicked Kembali for error recovery'));
                    await sleep(3000);
                } else {
                    // Try browser back as last resort
                    console.log(chalk.yellow('      → Kembali not found, trying browser back...'));
                    await page.goBack({ waitUntil: 'networkidle2' });
                    await sleep(3000);
                }
            }
        } catch (recoveryError) {
            console.log(chalk.gray('      → Recovery failed, continuing anyway...'));
        }

        return false;
    }
}

/**
 * Click a button using smart finding
 * @param {string} buttonText - Text to search for
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<Object>} Result object
 */
async function clickButtonSmart(buttonText, page) {
    const button = await findButtonSmart(page, {
        buttonText: buttonText,
        searchType: 'includes',
        mustBeEnabled: true,
        mustBeVisible: true,
        timeout: 8000
    });

    if (!button.found) {
        return { success: false, reason: 'button_not_found' };
    }

    try {
        // Try multiple click strategies
        const clickResult = await page.evaluate((text) => {
            const buttons = Array.from(document.querySelectorAll('button, .v-btn'));
            for (const btn of buttons) {
                const btnText = (btn.textContent || '').trim();
                if (btnText.includes(text) && btn.offsetParent !== null && !btn.disabled) {
                    btn.click();
                    return { clicked: true };
                }
            }
            return { clicked: false };
        }, buttonText);

        if (clickResult.clicked) {
            await sleep(2000);
            return { success: true };
        }

        return { success: false, reason: 'click_failed' };
    } catch (error) {
        return { success: false, reason: 'click_error', error: error.message };
    }
}

/**
 * Click Lihat button with verification
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<Object>} Result object
 */
async function clickLihatButton(page, targetIndex = 0) {
    console.log(chalk.gray(`🔍 Starting Lihat button search (targetIndex: ${targetIndex})...`));

    const debugInfo = await page.evaluate(() => {
        const debug = {
            activeWindowExists: false,
            activeWindowElementCount: 0,
            buttonCount: 0,
            firstTenButtons: [],
            lihatButtonsFound: []
        };

        const activeWindow = document.querySelector('.v-window-item--active');
        debug.activeWindowExists = activeWindow !== null;

        if (!activeWindow) {
            return debug;
        }

        const allElements = activeWindow.querySelectorAll('*');
        debug.activeWindowElementCount = allElements.length;

        const buttons = Array.from(activeWindow.querySelectorAll('button, .v-btn'));
        debug.buttonCount = buttons.length;

        debug.firstTenButtons = buttons.slice(0, 10).map(btn => {
            const text = (btn.textContent || '').trim();
            return {
                text: text,
                disabled: btn.disabled,
                offsetParent: btn.offsetParent !== null,
                classes: Array.from(btn.classList)
            };
        });

        debug.lihatButtonsFound = buttons.filter(btn => {
            const text = (btn.textContent || '').trim();
            const isVisible = btn.offsetParent !== null;
            const isEnabled = !btn.disabled && !btn.classList.contains('v-btn--disabled');
            return text.includes('Lihat') && isVisible && isEnabled;
        }).map(btn => ({
            text: (btn.textContent || '').trim(),
            exactMatch: (btn.textContent || '').trim() === 'Lihat',
            disabled: btn.disabled,
            offsetParent: btn.offsetParent !== null
        }));

        return debug;
    });

    // Production: Minimal debug output
    console.log(chalk.gray(`🔍 Lihat search: ${debugInfo.lihatButtonsFound.length} buttons found`));

    // Now click the target Lihat button
    if (debugInfo.activeWindowExists && debugInfo.lihatButtonsFound.length > 0) {
        if (targetIndex >= debugInfo.lihatButtonsFound.length) {
            console.log(chalk.yellow(`⚠ Requested document index ${targetIndex} out of bounds (${debugInfo.lihatButtonsFound.length} available)`));
            return { success: false, reason: 'index_out_of_bounds' };
        }

        console.log(chalk.gray(`✅ Clicking Lihat button at index ${targetIndex}...`));

        try {
            const clickSuccess = await page.evaluate((idx) => {
                const activeWindow = document.querySelector('.v-window-item--active') || document;
                const buttons = Array.from(activeWindow.querySelectorAll('button, .v-btn'));
                const lihatButtons = buttons.filter(btn => {
                    const text = (btn.textContent || '').trim();
                    const isVisible = btn.offsetParent !== null;
                    const isEnabled = !btn.disabled && !btn.classList.contains('v-btn--disabled');
                    return text.includes('Lihat') && isVisible && isEnabled;
                });

                if (idx < lihatButtons.length) {
                    lihatButtons[idx].scrollIntoView({ behavior: 'instant', block: 'center' });
                    lihatButtons[idx].click();
                    return true;
                }
                return false;
            }, targetIndex);

            if (!clickSuccess) {
                console.log(chalk.red(`❌ Failed to click Lihat button at index ${targetIndex}`));
                return { success: false, reason: 'click_failed' };
            }

            console.log(chalk.green(`✅ Lihat button at index ${targetIndex} clicked`));

            // Wait for navigation / modal to appear
            await sleep(2500);

            // Verify the click worked
            const afterClickState = await page.evaluate(() => {
                const textarea = document.querySelector('textarea');
                const dialog = document.querySelector('[role="dialog"], .v-dialog--active');
                const card = document.querySelector('.v-card');
                const isDetailUrl = window.location.href.includes('/inbox/') && window.location.href.includes('?obj=');
                return {
                    hasTextarea: textarea !== null,
                    hasDialog: dialog !== null,
                    hasCard: card !== null,
                    isDetailUrl
                };
            });

            console.log('🔍 After click state:', afterClickState);

            const success = afterClickState.hasTextarea || afterClickState.hasDialog || afterClickState.hasCard || afterClickState.isDetailUrl;

            if (success) {
                console.log('✅ Lihat button click verified - feedback/detail section appeared');
                return { success: true };
            } else {
                console.log('❌ Lihat button clicked but feedback section not visible');
                return { success: false, reason: 'feedback_section_not_appeared' };
            }

        } catch (clickError) {
            console.log(`❌ Error clicking Lihat button: ${clickError.message}`);
            return { success: false, reason: 'click_error', error: clickError.message };
        }
    }

    console.log('❌ No Lihat buttons found or active window missing');
    return { success: false, reason: 'buttons_not_found' };
}

/**
 * Type feedback message with verification
 * @param {Page} page - Puppeteer page instance
 * @param {string} message - Feedback message to type
 * @returns {Promise<Object>} Result object
 */
async function typeFeedbackMessage(page, message) {
    return await clickAndVerify(page, {
        elementDescription: 'Feedback textarea',
        findFn: () => {
            const textarea = document.querySelector('textarea');
            return {
                found: textarea !== null,
                visible: textarea ? textarea.offsetParent !== null : false
            };
        },
        clickFn: (msg) => {
            const textarea = document.querySelector('textarea');
            if (textarea && textarea.offsetParent !== null) {
                textarea.click();
                textarea.focus();
                textarea.value = '';
                textarea.value = msg;
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                textarea.dispatchEvent(new Event('change', { bubbles: true }));
                textarea.dispatchEvent(new Event('blur', { bubbles: true }));
                return {
                    clicked: true,
                    value: textarea.value,
                    success: textarea.value === msg
                };
            }
            return { clicked: false };
        },
        verifyStateChangeFn: (msg) => {
            const textarea = document.querySelector('textarea');
            return {
                verified: textarea !== null && textarea.value === msg,
                value: textarea ? textarea.value : null
            };
        },
        timeout: 5000,
        retryCount: 2
    }, message);
}

/**
 * Click Simpan button with verification
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<Object>} Result object
 */
async function clickSimpanButton(page) {
    return await clickAndVerify(page, {
        elementDescription: 'Simpan button',
        findFn: () => {
            const selectors = ['button', '.v-btn', '[type="submit"]'];
            for (const selector of selectors) {
                const buttons = Array.from(document.querySelectorAll(selector));
                for (const btn of buttons) {
                    const text = (btn.textContent || '').trim();
                    if ((text.includes('Simpan') || text.includes('SIMPAN') || text.includes('Save')) &&
                        btn.offsetParent !== null &&
                        !btn.disabled &&
                        !btn.classList.contains('v-btn--disabled')) {
                        return { found: true, text: text };
                    }
                }
            }
            return { found: false };
        },
        clickFn: () => {
            const selectors = ['button', '.v-btn', '[type="submit"]'];
            for (const selector of selectors) {
                const buttons = Array.from(document.querySelectorAll(selector));
                for (const btn of buttons) {
                    const text = (btn.textContent || '').trim();
                    if ((text.includes('Simpan') || text.includes('SIMPAN')) &&
                        btn.offsetParent !== null &&
                        !btn.disabled &&
                        !btn.classList.contains('v-btn--disabled')) {
                        btn.click();
                        return { clicked: true };
                    }
                }
            }
            return { clicked: false };
        },
        verifyStateChangeFn: () => {
            const alert = document.querySelector('.v-alert, [role="alert"], .success--text');
            const dialog = document.querySelector('[role="dialog"].v-dialog');
            return {
                verified: alert !== null || dialog !== null,
                hasAlert: alert !== null,
                hasDialog: dialog !== null
            };
        },
        timeout: 15000,
        retryCount: 3
    });
}

/**
 * Click OK button with verification
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<Object>} Result object
 */
async function clickOkButton(page) {
    return await clickAndVerify(page, {
        elementDescription: 'OK button',
        findFn: () => {
            const selectors = ['button', '.v-btn', '[type="button"]'];
            for (const selector of selectors) {
                const buttons = Array.from(document.querySelectorAll(selector));
                for (const btn of buttons) {
                    const text = (btn.textContent || '').trim();
                    if ((text.includes('OK') || text.includes('Oke') || text === 'OK') &&
                        btn.offsetParent !== null &&
                        !btn.disabled &&
                        !btn.classList.contains('v-btn--disabled')) {
                        return { found: true, text: text };
                    }
                }
            }
            return { found: false };
        },
        clickFn: () => {
            const selectors = ['button', '.v-btn', '[type="button"]'];
            for (const selector of selectors) {
                const buttons = Array.from(document.querySelectorAll(selector));
                for (const btn of buttons) {
                    const text = (btn.textContent || '').trim();
                    if ((text.includes('OK') || text.includes('Oke')) &&
                        btn.offsetParent !== null &&
                        !btn.disabled &&
                        !btn.classList.contains('v-btn--disabled')) {
                        btn.click();
                        return { clicked: true };
                    }
                }
            }
            return { clicked: false };
        },
        verifyStateChangeFn: () => {
            const kembaliBtn = Array.from(document.querySelectorAll('button, .v-btn')).find(btn =>
                (btn.textContent || '').includes('Kembali')
            );
            return {
                verified: kembaliBtn !== null,
                hasKembaliButton: kembaliBtn !== null
            };
        },
        timeout: 8000,
        retryCount: 3
    });
}

/**
 * Click Kembali button with verification
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<Object>} Result object
 */
async function clickKembaliButton(page) {
    return await clickAndVerify(page, {
        elementDescription: 'Kembali button',
        findFn: () => {
            const selectors = ['button', '.v-btn', '[type="button"]'];
            for (const selector of selectors) {
                const buttons = Array.from(document.querySelectorAll(selector));
                for (const btn of buttons) {
                    const text = (btn.textContent || '').trim();
                    if ((text.includes('Kembali') || text.includes('KEMBALI') || text.includes('Back')) &&
                        btn.offsetParent !== null &&
                        !btn.disabled &&
                        !btn.classList.contains('v-btn--disabled')) {
                        return { found: true, text: text };
                    }
                }
            }
            return { found: false };
        },
        clickFn: () => {
            const selectors = ['button', '.v-btn', '[type="button"]'];
            for (const selector of selectors) {
                const buttons = Array.from(document.querySelectorAll(selector));
                for (const btn of buttons) {
                    const text = (btn.textContent || '').trim();
                    if ((text.includes('Kembali') || text.includes('KEMBALI')) &&
                        btn.offsetParent !== null &&
                        !btn.disabled &&
                        !btn.classList.contains('v-btn--disabled')) {
                        btn.click();
                        return { clicked: true };
                    }
                }
            }
            return { clicked: false };
        },
        verifyStateChangeFn: () => {
            const lihatBtn = Array.from(document.querySelectorAll('button, .v-btn')).find(btn =>
                (btn.textContent || '').includes('Lihat')
            );
            const currentUrl = window.location.href;
            return {
                verified: lihatBtn !== null || currentUrl.includes('/inbox'),
                hasLihatButton: lihatBtn !== null,
                url: currentUrl
            };
        },
        timeout: 8000,
        retryCount: 3
    });
}

module.exports = {
    processSingleDocument,
    clickLihatButton,
    typeFeedbackMessage,
    clickSimpanButton,
    clickOkButton,
    clickKembaliButton
};
