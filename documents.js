/**
 * Document Processing Module (Refactored)
 * Handles navigation and document processing workflow
 */

const chalk = require('chalk');
const { retry, sleep } = require('./utils');
const { SELECTORS, TIMING } = require('./constants');
const { clickButtonByText, waitForAnySelector } = require('./pageHelper');
const { clickAndVerifyWithFallback } = require('./visualHelper');
const { record } = require('./tracker');

// Import new modular components
const { clickSubmenu } = require('./submenuNavigation');
const { extractDocId, isDocumentResolved } = require('./db');
const { clickDisposisiTab } = require('./disposisiTab');
const { processSingleDocument } = require('./documentProcessor');
const { emitTelemetry } = require('./telemetryScraper');

// Mapping code jenis dokumen ke nama submenu SIDIA
const DOC_TYPE_MAPPING = {
    'NKH0041': 'SURAT PERINTAH',
    'NKH0015': 'SURAT MASUK',
    'NKH0023': 'BERITA ACARA',
    'NKH0001': 'MEMO INTERNAL',
    'NKH0002': 'MEMO EKSTERNAL',
    'NKH0017': 'SURAT RAHASIA',
    'NKH0016': 'SURAT BIASA'
};

/**
 * Navigate to Naskah Masuk menu - Enhanced to properly click and wait
 * @param {Page} page - Puppeteer page instance
 * @param {Object} config - Configuration object
 * @returns {Promise<void>}
 */
async function navigateToNaskahMasuk(page, config) {
    console.log(chalk.yellow('\n📂 STEP 3: Navigating to Naskah Masuk...'));

    // CRITICAL: Check if we're on the right page first
    const currentUrl = page.url();
    console.log(chalk.gray(`  → Current URL: ${currentUrl}`));

    // If still on role page, wait and check again
    if (currentUrl.includes('/role')) {
        console.log(chalk.yellow('  ⚠ Still on role page, waiting for navigation...'));
        await sleep(5000);

        const recheckUrl = page.url();
        console.log(chalk.gray(`  → Recheck URL: ${recheckUrl}`));

        if (recheckUrl.includes('/role')) {
            console.log(chalk.red('  ✗ Still on role page - role selection may have failed'));
            console.log(chalk.gray('  → Cannot proceed to Naskah Masuk'));
            throw new Error('Still on role page - role selection failed. Cannot find Naskah Masuk menu.');
        }
    }

    // If on login page, something went wrong
    if (currentUrl.includes('/login')) {
        console.log(chalk.red('  ✗ Still on login page - authentication may have failed'));
        throw new Error('Still on login page - authentication failed. Cannot proceed.');
    }

    // Check if page has loaded properly
    console.log(chalk.gray('  → Looking for Naskah Masuk menu...'));

    // First, get current page state
    const pageState = await page.evaluate(() => {
        return {
            url: window.location.href,
            hasListItems: document.querySelectorAll('.v-list-item').length > 0,
            hasMenu: document.querySelector('.v-list, [role="navigation"]') !== null,
            bodyText: document.body.textContent.substring(0, 200)
        };
    });

    console.log(chalk.gray(`  → URL: ${pageState.url}`));
    console.log(chalk.gray(`  → Has list items: ${pageState.hasListItems}`));
    console.log(chalk.gray(`  → Has menu: ${pageState.hasMenu}`));

    // If page doesn't have menu items, wait a bit longer
    if (!pageState.hasListItems && !pageState.hasMenu) {
        console.log(chalk.yellow('  ⚠ No menu items found, waiting longer for page to load...'));
        await sleep(5000);

        const recheckState = await page.evaluate(() => {
            return {
                hasListItems: document.querySelectorAll('.v-list-item').length > 0,
                hasMenu: document.querySelector('.v-list, [role="navigation"]') !== null
            };
        });

        console.log(chalk.gray(`  → Recheck: list items=${recheckState.hasListItems}, menu=${recheckState.hasMenu}`));

        if (!recheckState.hasListItems && !recheckState.hasMenu) {
            console.log(chalk.red('  ✗ Page still not loaded properly'));
            console.log(chalk.gray(`  → Body text: ${pageState.bodyText}`));
            throw new Error('Page not loaded properly - cannot find menu elements');
        }
    }

    // Try to find and click Naskah Masuk with comprehensive verification AND visual fallback
    const naskahResult = await clickAndVerifyWithFallback(page, {
        elementDescription: 'Naskah Masuk menu',
        findFn: () => {
            const selectors = [
                '.v-list-item',
                '.v-list-item__title',
                'div',
                'span',
                'a'
            ];

            for (const selector of selectors) {
                const elements = Array.from(document.querySelectorAll(selector));
                const naskahElement = elements.find(el => {
                    const text = (el.textContent || '').trim();
                    return text.includes('Naskah Masuk') &&
                           el.offsetParent !== null &&
                           !el.classList.contains('v-btn');
                });

                if (naskahElement) {
                    return {
                        found: true,
                        text: 'Naskah Masuk',
                        selector: selector
                    };
                }
            }
            return { found: false };
        },
        clickFn: () => {
            const selectors = [
                '.v-list-item',
                '.v-list-item__title',
                'div',
                'span'
            ];

            for (const selector of selectors) {
                const elements = Array.from(document.querySelectorAll(selector));
                const naskahElement = elements.find(el => {
                    const text = (el.textContent || '').trim();
                    return text.includes('Naskah Masuk') &&
                           el.offsetParent !== null &&
                           !el.classList.contains('v-btn');
                });

                if (naskahElement) {
                    naskahElement.click();
                    if (naskahElement.classList.contains('v-list-item__title')) {
                        const parent = naskahElement.closest('.v-list-item');
                        if (parent) parent.click();
                    }
                    return { clicked: true };
                }
            }
            return { clicked: false };
        },
        verifyStateChangeFn: () => {
            // Check if badges appeared or if submenu expanded
            const badges = document.querySelectorAll('.v-badge__badge, .font-weight-black');
            const listItems = document.querySelectorAll('.v-list-item');

            return {
                verified: badges.length > 0 || listItems.length > 10,
                badgeCount: badges.length,
                listItemCount: listItems.length
            };
        },
        timeout: 10000,
        retryCount: 5
    });

    if (!naskahResult.success) {
        throw new Error(`Could not find or click Naskah Masuk menu: ${naskahResult.reason}`);
    }

    if (naskahResult.method === 'fallback' || naskahResult.method === 'enhanced_fallback') {
        console.log(chalk.green(`  ✓ Naskah Masuk menu clicked via FALLBACK: ${naskahResult.recommendation}`));
    } else {
        console.log(chalk.green('  ✓ Naskah Masuk menu clicked and verified'));
    }

    if (naskahResult.analysis && naskahResult.analysis.afterState) {
        console.log(chalk.gray(`  → Found ${naskahResult.analysis.afterState.badgeCount || naskahResult.afterState.badgeCount} badges after expansion`));
    } else if (naskahResult.afterState) {
        console.log(chalk.gray(`  → Found ${naskahResult.afterState.badgeCount} badges after expansion`));
    }
}

/**
 * Get all menus with badges - Enhanced to find all badge types
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<Array>} Array of menu objects with badge info
 */
async function getMenusWithBadges(page) {
    console.log(chalk.gray('  → Scanning for menus with badges...'));

    const menuData = await page.evaluate(() => {
        const menuItems = [];

        // Try multiple selectors for menu items
        const selectors = [
            '.v-list-item',
            'a[href*="/inbox"]',
            '.v-list-item__title',
            '[role="menuitem"]'
        ];

        for (const selector of selectors) {
            const elements = Array.from(document.querySelectorAll(selector));

            elements.forEach(item => {
                // Check for badge using multiple methods
                const badge = item.querySelector('.v-badge__badge') ||
                             item.querySelector('.font-weight-black') ||
                             item.querySelector('.v-badge') ||
                             item.querySelector('[class*="badge"]');

                // Get the link
                const link = item.querySelector('a[href*="/inbox"]') ||
                           item.closest('a[href*="/inbox"]') ||
                           (item.tagName === 'A' && item.getAttribute('href')?.includes('/inbox') ? item : null);

                if (link) {
                    const badgeText = badge ? badge.textContent.trim() : '';
                    const badgeNumber = badgeText ? parseInt(badgeText) || 0 : 0;
                    const href = link.getAttribute('href') || '';
                    const text = item.textContent.trim();

                    // Only include if we have meaningful data
                    if (text && text.length > 3) {
                        // Check if already added
                        const alreadyAdded = menuItems.some(mi => mi.text === text || mi.href === href);
                        if (!alreadyAdded) {
                            menuItems.push({
                                text,
                                badge: badgeNumber,
                                href,
                                hasBadge: badge !== null,
                                badgeText: badgeText || 'none',
                                selector: selector
                            });
                        }
                    }
                }
            });
        }

        return menuItems;
    });

    console.log(chalk.gray(`  → Found ${menuData.length} menu items total`));

    // Filter to only items with badges
    const menusWithBadges = menuData.filter(item => item.hasBadge && item.badge > 0);

    console.log(chalk.cyan(`  → Found ${menusWithBadges.length} menus with badges`));

    if (menusWithBadges.length === 0) {
        console.log(chalk.yellow('  ⚠ No badges found! Showing all menu items for debugging:'));
        menuData.slice(0, 10).forEach((item, i) => {
            const badgeInfo = item.hasBadge ? ` [badge: ${item.badgeText}]` : ' [no badge]';
            console.log(chalk.gray(`    ${i + 1}. ${item.text.substring(0, 50)}${badgeInfo}`));
            console.log(chalk.gray(`       href: ${item.href}`));
        });
    } else {
        console.log(chalk.green('  → Menus with badges:'));
        menusWithBadges.forEach((item, i) => {
            console.log(chalk.cyan(`    ${i + 1}. ${item.text} (${item.badge} documents)`));
        });
    }

    return menusWithBadges;
}

/**
 * Check if there are documents to process
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<boolean>} True if documents exist
 */
async function checkForDocuments(page) {
    return await page.evaluate(() => {
        const lihatBtn = document.querySelector('button') || document.querySelector('.v-btn');
        return lihatBtn !== null;
    });
}

/**
 * Check if there are remaining documents with font-weight-black (real documents)
 * @param {Page} page - Puppeteer page instance
 * @returns {Promise<Object>} Object with hasRemainingDocuments, remainingCount, and details
 */
async function checkRemainingDocuments(page) {
    console.log(chalk.yellow('  → Checking for remaining documents with font-weight-black...'));

    const result = await page.evaluate(() => {
        // Look for active window
        const activeWindow = document.querySelector('.v-window-item--active');
        if (!activeWindow) {
            return { hasRemainingDocuments: false, reason: 'no_active_window' };
        }

        // Look for data table
        const dataTable = activeWindow.querySelector('.v-data-table');
        if (!dataTable) {
            return { hasRemainingDocuments: false, reason: 'no_data_table' };
        }

        const tbody = dataTable.querySelector('tbody');
        if (!tbody) {
            return { hasRemainingDocuments: false, reason: 'no_tbody' };
        }

        // Get all rows except empty wrapper
        const rows = Array.from(tbody.querySelectorAll('tr')).filter(tr =>
            !tr.classList.contains('v-data-table__empty-wrapper')
        );

        if (rows.length === 0) {
            return { hasRemainingDocuments: false, reason: 'no_rows', remainingCount: 0 };
        }

        // Check for font-weight-black elements (real documents)
        let remainingCount = 0;
        const rowDetails = [];

        rows.forEach((row, index) => {
            const blackElements = row.querySelectorAll('.font-weight-black');
            const hasBlack = blackElements.length > 0;

            // Get row text for debugging
            const rowText = row.textContent.trim().substring(0, 50);

            if (hasBlack) {
                remainingCount++;
            }

            rowDetails.push({
                rowIndex: index,
                hasFontWeightBlack: hasBlack,
                text: rowText
            });
        });

        return {
            hasRemainingDocuments: remainingCount > 0,
            remainingCount: remainingCount,
            totalRows: rows.length,
            rowDetails: rowDetails,
            reason: remainingCount > 0 ? 'documents_remaining' : 'no_font_weight_black'
        };
    });

    if (result.hasRemainingDocuments) {
        console.log(chalk.green(`    → Found ${result.remainingCount} remaining documents with font-weight-black out of ${result.totalRows} rows`));
    } else {
        console.log(chalk.yellow(`    → No documents with font-weight-black found (${result.totalRows} rows total)`));
        console.log(chalk.yellow('    → Sub-menu flow can finish'));
    }

    return result;
}

/**
 * Process all menus with badges
 * @param {Page} page - Puppeteer page instance
 * @param {Object} config - Configuration object
 * @returns {Promise<Object>} Processing statistics
 */
async function processMenusWithBadges(page, config) {
    console.log(chalk.yellow('\n📋 STEP 4: Processing Menus with Badges...'));

    const menus = await getMenusWithBadges(page);
    console.log(chalk.cyan(`  Found ${menus.length} menus with badges`));

    if (menus.length === 0) {
        console.log(chalk.yellow('  ⚠ No menus with badges found to process'));
        return {
            totalProcessed: 0,
            byType: {},
            skipped: []
        };
    }

    // Filter out skipped submenus and apply document type filters
    const allowedTypes = (config.documentTypes || [])
        .map(t => (typeof t === 'string' ? t.trim().toUpperCase() : ''))
        .filter(Boolean);

    if (allowedTypes.length > 0) {
        console.log(chalk.cyan(`  → Filter jenis dokumen aktif: ${allowedTypes.join(', ')}`));
    }

    const menusToProcess = menus.filter(menu => {
        const menuTextUpper = (menu.text || '').toUpperCase();
        const menuHrefUpper = (menu.href || '').toUpperCase();

        // 1. Filter out explicitly skipped submenus
        if (config.skipSubmenus && config.skipSubmenus.length > 0) {
            const shouldSkip = config.skipSubmenus.some(skipTerm => {
                const term = skipTerm.trim().toLowerCase();
                return term && (menu.text.toLowerCase().includes(term) || menu.href.toLowerCase().includes(term));
            });

            if (shouldSkip) {
                console.log(chalk.yellow(`  ⊗ Skipping submenu: "${menu.text}" (matched skip pattern)`));
                return false;
            }
        }

        // 2. Filter by allowed document types (DOCUMENT_TYPES)
        if (allowedTypes.length > 0) {
            const isAllowed = allowedTypes.some(allowed => {
                // Direct match on code in href or text (e.g. 'NKH0015')
                if (menuHrefUpper.includes(allowed) || menuTextUpper.includes(allowed)) {
                    return true;
                }
                // Match known title mapping (e.g. 'NKH0015' -> 'SURAT MASUK')
                const mappedTitle = DOC_TYPE_MAPPING[allowed];
                if (mappedTitle && menuTextUpper.includes(mappedTitle)) {
                    return true;
                }
                // Match direct label if allowed is already a label name
                if (menuTextUpper.includes(allowed)) {
                    return true;
                }
                return false;
            });

            if (!isAllowed) {
                console.log(chalk.yellow(`  ⊗ Skipping submenu: "${menu.text}" (tidak termasuk dalam filter dokumen: ${allowedTypes.join(', ')})`));
                return false;
            }
        }

        return true;
    });

    console.log(chalk.green(`  → Menus to process after filtering: ${menusToProcess.length}/${menus.length}`));

    if (menusToProcess.length === 0) {
        console.log(chalk.yellow('  ⚠ All menus were skipped by configuration'));
        return {
            totalProcessed: 0,
            byType: {},
            skipped: menus.map(m => m.text),
            skippedCount: menus.length
        };
    }

    console.log(chalk.green('  → Menus with badges to process:'));
    let filteredTotalTarget = 0;
    menusToProcess.forEach((item, i) => {
        filteredTotalTarget += (item.badge || 0);
        console.log(chalk.cyan(`    ${i + 1}. ${item.text} (${item.badge} filtered target)`));
    });
    emitTelemetry({
        stage: 'navigating',
        stageLabel: 'Target Filter Siap',
        menu: menusToProcess.map(m => m.text).join(', '),
        totalTarget: filteredTotalTarget,
        detail: `Target terfilter: ${filteredTotalTarget} dokumen (${menusToProcess.length} menu)`
    });

    // Process each menu that wasn't skipped
    const stats = {
        totalProcessed: 0,
        byType: {},
        skipped: [],
        skippedCount: 0
    };

    for (let menuIndex = 0; menuIndex < menusToProcess.length; menuIndex++) {
        const currentMenu = menusToProcess[menuIndex];
        console.log(chalk.yellow(`\n  📂 Processing menu ${menuIndex + 1}/${menusToProcess.length}: ${currentMenu.text}`));

        // CRITICAL: Click submenu FIRST to make Disposisi tab appear
        console.log(chalk.yellow('  🔹 STEP 4.1: Clicking submenu to access documents...'));

        const submenuClicked = await clickSubmenu(page, currentMenu);
        if (!submenuClicked) {
            console.log(chalk.red('  ✗ Could not click submenu'));
            stats.skipped.push(currentMenu.text);
            stats.skippedCount++;
            continue; // Try next menu instead of throwing error
        }

        console.log(chalk.green(`    ✓ Submenu clicked: ${currentMenu.text}`));

        // NOW the Disposisi tab should appear
        console.log(chalk.yellow('  🔹 STEP 4.2: Clicking Disposisi tab...'));

        const disposisiResult = await clickDisposisiTab(page);
        if (!disposisiResult.success) {
            if (disposisiResult.reason === 'false_positive_badge' || disposisiResult.shouldSkip) {
                console.log(chalk.yellow(`  ⚠ False positive badge detected in "${currentMenu.text}" - skipping submenu`));
                console.log(chalk.yellow(`  → Badge shows ${currentMenu.badge} documents but no font-weight-black elements found`));
                stats.skipped.push(currentMenu.text + ' (false positive)');
                stats.skippedCount++;
                continue; // Skip to next menu
            } else {
                console.log(chalk.red('  ✗ Could not click Disposisi tab'));
                stats.skipped.push(currentMenu.text);
                stats.skippedCount++;
                continue; // Try next menu instead of throwing error
            }
        }

        console.log(chalk.green('  ✓ Disposisi tab clicked successfully'));

        // CRITICAL: Wait for document table to load AND have actual data
        console.log(chalk.yellow('  🔹 STEP 4.3: Waiting for document table to load with data...'));

        let documentTableLoaded = false;
        let hasActualDocuments = false;
        let waitAttempts = 0;
        const maxWaitAttempts = 10; // Up to 30 seconds (10 * 3s)

        while (!documentTableLoaded && waitAttempts < maxWaitAttempts) {
            waitAttempts++;
            console.log(chalk.gray(`    → Waiting for document table... attempt ${waitAttempts}/${maxWaitAttempts}`));

            const tableCheck = await page.evaluate(() => {
                // Look for document table indicators
                const dataTable = document.querySelector('.v-data-table');
                const tableRows = document.querySelectorAll('tr');
                const lihatBtn = Array.from(document.querySelectorAll('button, .v-btn')).find(btn =>
                    (btn.textContent || '').includes('Lihat')
                );

                // Check if table has actual data (not "No data available")
                let hasActualData = false;
                if (dataTable) {
                    const tbody = dataTable.querySelector('tbody');
                    if (tbody) {
                        const emptyWrapper = tbody.querySelector('.v-data-table__empty-wrapper');
                        const rows = tbody.querySelectorAll('tr');
                        hasActualData = !emptyWrapper && rows.length > 0;
                    }
                }

                return {
                    hasDataTable: dataTable !== null,
                    tableRowCount: tableRows.length,
                    hasLihatButton: lihatBtn !== null,
                    hasActualData: hasActualData
                };
            });

            console.log(chalk.gray(`      → Data table: ${tableCheck.hasDataTable}, Rows: ${tableCheck.tableRowCount}, Lihat button: ${tableCheck.hasLihatButton}, Has actual data: ${tableCheck.hasActualData}`));

            // Only consider it loaded if we have a Lihat button OR actual data in the table
            if (tableCheck.hasLihatButton || tableCheck.hasActualData) {
                console.log(chalk.green('    ✓ Document table loaded successfully with data'));
                documentTableLoaded = true;
                hasActualDocuments = true;
            } else if (tableCheck.hasDataTable && !tableCheck.hasActualData) {
                console.log(chalk.yellow('      → Table exists but no data yet, waiting for AJAX...'));
                await sleep(3000);
            } else {
                console.log(chalk.yellow('      → Document table not loaded yet, waiting...'));
                await sleep(3000);
            }
        }

        // Check if this submenu has badge but no actual documents (common bug)
        if (!hasActualDocuments && currentMenu.badge > 0) {
            console.log(chalk.yellow(`  ⚠ Badge bug detected: "${currentMenu.text}" shows ${currentMenu.badge} documents but actually has 0`));
            console.log(chalk.yellow(`  → Skipping this submenu and moving to next one`));
            stats.skipped.push(currentMenu.text + ' (empty)');
            stats.skippedCount++;
            continue; // Move to next menu
        }

        if (!documentTableLoaded) {
            console.log(chalk.red('  ✗ Document table failed to load'));
            stats.skipped.push(currentMenu.text + ' (timeout)');
            stats.skippedCount++;
            continue; // Try next menu instead of throwing error
        }

        console.log(chalk.yellow(`\n  🔹 STEP 4.4: Processing documents from ${currentMenu.text}...`));

        // Process documents from the current menu (may need multiple passes)
        let menuComplete = false;
        let menuPassCount = 0;
        const maxMenuPasses = 10; // Safety limit to prevent infinite loops

        while (!menuComplete && menuPassCount < maxMenuPasses) {
            menuPassCount++;
            console.log(chalk.yellow(`    → Processing pass ${menuPassCount} for ${currentMenu.text}...`));

            // Process documents from the current menu
            const menuStats = await processDocumentsFromTable(page, currentMenu, config);
            stats.totalProcessed += menuStats.totalProcessed;
            Object.assign(stats.byType, menuStats.byType);

            console.log(chalk.green(`    → Pass ${menuPassCount} completed: ${menuStats.totalProcessed} documents processed`));

            // Check if there are remaining documents with font-weight-black
            if (menuStats.hasRemainingDocuments) {
                console.log(chalk.yellow(`    → ⚠ ${menuStats.remainingCount} documents with font-weight-black remaining`));
                console.log(chalk.yellow('    → Continuing with another pass to process remaining documents...'));

                // Continue the loop to process remaining documents
                await sleep(3000); // Wait before next pass
            } else {
                console.log(chalk.green(`    → ✓ All documents processed from ${currentMenu.text}`));
                menuComplete = true;
            }
        }

        if (menuPassCount >= maxMenuPasses) {
            console.log(chalk.yellow(`    → Reached maximum pass limit (${maxMenuPasses}) for ${currentMenu.text}`));
            console.log(chalk.yellow('    → Moving to next menu to prevent infinite loop'));
        }

        console.log(chalk.green(`  ✓ Completed ${currentMenu.text}: ${stats.totalProcessed} total documents processed`));
    }

    console.log(chalk.green('\n✓ All menus processed'));
    console.log(chalk.cyan(`  Total processed: ${stats.totalProcessed} documents`));
    if (stats.skippedCount > 0) {
        console.log(chalk.yellow(`  Skipped: ${stats.skippedCount} menus`));
        console.log(chalk.gray(`    ${stats.skipped.join(', ')}`));
    }

    return stats;
}

/**
 * Process documents from the current document table
 * @param {Page} page - Puppeteer page instance
 * @param {Object} menu - Menu object with text and badge info
 * @param {Object} config - Configuration object
 * @returns {Promise<Object>} Processing statistics for this menu
 */
/**
 * Memastikan browser kembali ke halaman daftar dokumen (table) dari halaman detail naskah
 * @param {Page} page
 * @returns {Promise<boolean>}
 */
async function ensureBackToDocumentList(page, fallbackMenuUrl = null) {
    for (let attempt = 1; attempt <= 3; attempt++) {
        const state = await page.evaluate(() => {
            const url = window.location.href || '';
            const isDetailUrl = /[?&]obj=/.test(url) || /\/inbox\/[A-Za-z0-9_-]+/.test(url);
            const btns = Array.from(document.querySelectorAll('button, .v-btn, [type="button"]'));
            const hasLihat = btns.some(b => (b.textContent || '').includes('Lihat') && b.offsetParent !== null);
            const kembaliBtn = btns.find(b => {
                const t = (b.textContent || '').trim().toUpperCase();
                return (t.includes('KEMBALI') || t.includes('BACK')) && b.offsetParent !== null && !b.disabled;
            });
            return {
                url,
                isDetailUrl,
                hasLihat,
                hasKembali: !!kembaliBtn
            };
        });

        // CRITICAL: Only consider ourselves on the list page when URL is NOT a detail URL (/inbox/<id>?obj=...)
        if (!state.isDetailUrl && state.hasLihat) {
            return true;
        }
        if (!state.isDetailUrl && !state.hasKembali) {
            return true;
        }

        if (state.hasKembali) {
            console.log(chalk.gray(`    → Klik tombol Kembali untuk keluar dari detail dokumen (percobaan ${attempt})...`));
            await page.evaluate(() => {
                const btns = Array.from(document.querySelectorAll('button, .v-btn, [type="button"]'));
                const kembaliBtn = btns.find(b => {
                    const t = (b.textContent || '').trim().toUpperCase();
                    return (t.includes('KEMBALI') || t.includes('BACK')) && b.offsetParent !== null && !b.disabled;
                });
                if (kembaliBtn) kembaliBtn.click();
            });
            await sleep(2500);
        } else if (fallbackMenuUrl) {
            console.log(chalk.yellow(`    → Tombol Kembali tidak terdeteksi di detail URL, memuat ulang submenu bersih (${fallbackMenuUrl})...`));
            await page.goto(fallbackMenuUrl, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
            await sleep(2500);
        } else {
            console.log(chalk.yellow(`    → Tombol Kembali tidak terdeteksi di detail URL, mencoba browser back (percobaan ${attempt})...`));
            try {
                await page.goBack({ waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
            } catch (e) {}
            await sleep(2500);
        }

        const recheck = await page.evaluate(() => {
            const url = window.location.href || '';
            const isDetailUrl = /[?&]obj=/.test(url) || /\/inbox\/[A-Za-z0-9_-]+/.test(url);
            const btns = Array.from(document.querySelectorAll('button, .v-btn, [type="button"]'));
            const hasLihat = btns.some(b => (b.textContent || '').includes('Lihat') && b.offsetParent !== null);
            return { isDetailUrl, hasLihat };
        });
        if (!recheck.isDetailUrl) {
            console.log(chalk.green('    ✓ Berhasil kembali ke halaman daftar naskah'));
            return true;
        }
    }

    // Last-resort fallback: navigate directly back to the filtered submenu URL if still stuck on detail URL
    if (fallbackMenuUrl) {
        console.log(chalk.yellow(`    → Masih tertahan di detail URL, memuat ulang daftar submenu: ${fallbackMenuUrl}`));
        await page.goto(fallbackMenuUrl, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
        await sleep(2000);
        const finalUrl = page.url() || '';
        return !(/[?&]obj=/.test(finalUrl) || /\/inbox\/[A-Za-z0-9_-]+/.test(finalUrl));
    }
    return false;
}

async function processDocumentsFromTable(page, menu, config) {
    const stats = {
        totalProcessed: 0,
        byType: {}
    };

    let hasDocuments = true;
    let processedCount = 0;
    let docSkipIndex = 0;
    const skippedRowIndices = new Set();
    let failedAttemptsForCurrentDoc = 0;
    let consecutiveEmptyChecks = 0;
    let consecutiveDetailPageErrors = 0;
    const maxEmptyChecks = 2; // Give up after 2 consecutive empty checks
    const maxDetailPageErrors = 3; // Give up after 3 consecutive detail page errors
    const maxDocumentsToProcess = 100; // Safety limit to prevent infinite loops

    const fallbackMenuUrl = menu && menu.href
        ? (menu.href.startsWith('http') ? menu.href : `${config.baseUrl || 'https://sidia.bpjsketenagakerjaan.go.id'}${menu.href}`)
        : null;

    while (hasDocuments && consecutiveEmptyChecks < maxEmptyChecks && consecutiveDetailPageErrors < maxDetailPageErrors && processedCount < maxDocumentsToProcess) {
        // After Kembali, we need to click Disposisi tab again to see documents
        console.log(chalk.gray(`    → Preparing to process document ${processedCount + 1}...`));

        // Check current URL and page state
        const currentState = await page.evaluate(() => {
            const url = window.location.href || '';
            const isDetailUrl = /[?&]obj=/.test(url) || /\/inbox\/[A-Za-z0-9_-]+/.test(url);
            return {
                url,
                isDetailUrl,
                hasLihatButtons: Array.from(document.querySelectorAll('button, .v-btn')).some(btn =>
                    (btn.textContent || '').includes('Lihat') && btn.offsetParent !== null
                )
            };
        });

        console.log(chalk.gray(`    → Current URL: ${currentState.url}`));
        console.log(chalk.gray(`    → Has Lihat buttons: ${currentState.hasLihatButtons} (isDetailUrl: ${currentState.isDetailUrl})`));

        // CRITICAL: Always exit detail URL FIRST even if underlying inbox table Lihat buttons are still in DOM!
        if (currentState.isDetailUrl) {
            consecutiveDetailPageErrors++;
            console.log(chalk.yellow(`    → Terdeteksi masih di halaman detail dokumen (kesalahan ${consecutiveDetailPageErrors}/${maxDetailPageErrors})`));
            const backOk = await ensureBackToDocumentList(page, fallbackMenuUrl);
            if (backOk) {
                consecutiveDetailPageErrors = 0;
                continue;
            }
            if (consecutiveDetailPageErrors >= maxDetailPageErrors) {
                console.log(chalk.red('    → Batas maksimal percobaan keluar dari halaman detail tercapai.'));
                break;
            }
            continue;
        } else {
            consecutiveDetailPageErrors = 0;
        }

        // If we don't have Lihat buttons visible, ensure we are on the menu URL and click Disposisi tab
        if (!currentState.hasLihatButtons) {
            console.log(chalk.yellow('    → No Lihat buttons visible, clicking Disposisi tab...'));

            let disposisiResult = await clickDisposisiTab(page);
            if (!disposisiResult.success && menu && menu.href) {
                console.log(chalk.yellow(`    → Memuat ulang halaman submenu (${menu.href}) lalu klik tab Disposisi...`));
                const targetUrl = menu.href.startsWith('http')
                    ? menu.href
                    : `${config.baseUrl || 'https://sidia.bpjsketenagakerjaan.go.id'}${menu.href}`;
                await page.goto(targetUrl, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => {});
                await sleep(2000);
                disposisiResult = await clickDisposisiTab(page);
            }
            if (!disposisiResult.success) {
                console.log(chalk.red('  ✗ Could not click Disposisi tab for next document'));
                break;
            }

            console.log(chalk.green('    ✓ Disposisi tab clicked for next document'));

            // Wait for document table to load
            await sleep(3000);
        }

        // CRITICAL: Stop immediately if there are 0 unread/pending documents (font-weight-black) left in this filtered menu!
        const unreadCheck = await checkRemainingDocuments(page);
        if (!unreadCheck.hasRemainingDocuments || unreadCheck.remainingCount === 0) {
            console.log(chalk.green(`    ✓ [0 BEBAN] Tidak ada dokumen belum diproses (font-weight-black = 0) pada ${menu.text}. Berhenti sesuai filter!`));
            break;
        }

        // CRITICAL: Pick the FIRST unread row (hasFontWeightBlack === true) that has not been skipped yet!
        const unreadRows = Array.isArray(unreadCheck.rowDetails)
            ? unreadCheck.rowDetails.filter(r => r.hasFontWeightBlack && !skippedRowIndices.has(r.rowIndex))
            : [];

        if (unreadRows.length === 0) {
            console.log(chalk.green(`    → Semua baris belum dibaca (font-weight-black) pada halaman ini sudah diproses/dilewati (${skippedRowIndices.size} dilewati).`));
            break;
        }

        const targetRowIndex = unreadRows[0].rowIndex;

        // Verify Lihat button exists at targetRowIndex
        const documentsAvailable = await page.evaluate((idx) => {
            const activeWindow = document.querySelector('.v-window-item--active') || document;
            const buttons = Array.from(activeWindow.querySelectorAll('button, .v-btn'));
            const lihatButtons = buttons.filter(btn => {
                const text = (btn.textContent || '').trim();
                const isVisible = btn.offsetParent !== null;
                const isEnabled = !btn.disabled && !btn.classList.contains('v-btn--disabled');
                return text.includes('Lihat') && isVisible && isEnabled;
            });
            return {
                totalLihat: lihatButtons.length,
                hasDocuments: lihatButtons.length > idx
            };
        }, targetRowIndex);

        if (!documentsAvailable.hasDocuments) {
            console.log(chalk.green(`    → Tombol Lihat untuk baris ke-${targetRowIndex + 1} tidak tersedia (Total tombol: ${documentsAvailable.totalLihat})`));
            break;
        }

        console.log(chalk.gray(`    → Processing document ${processedCount + 1} (Baris belum dibaca ke-${targetRowIndex + 1} dari ${documentsAvailable.totalLihat} baris | sisa unread: ${unreadRows.length})...`));

        // Process single document using targetRowIndex (guaranteed font-weight-black!)
        const processed = await processSingleDocument(page, config, targetRowIndex);

        if (processed) {
            processedCount++;
            failedAttemptsForCurrentDoc = 0;
            record('doc', { menu: menu.text });
            console.log(chalk.green(`    ✓ Document ${processedCount} processed successfully`));

            // After successful processing, check if there are more documents
            console.log(chalk.gray('    → Checking for more documents...'));
            await sleep(2000);

        } else {
            failedAttemptsForCurrentDoc++;
            console.log(chalk.red(`    ✗ Gagal/Lewati dokumen pada baris ke-${targetRowIndex + 1}`));

            const currentUrl = page.url();
            const docId = extractDocId(currentUrl);

            // Pastikan browser benar-benar keluar dari detail URL kembali ke halaman daftar dokumen
            await ensureBackToDocumentList(page, fallbackMenuUrl);
            const isResolved = docId && isDocumentResolved(docId).resolved;

            // Jika dokumen sudah tercatat di SQLite (misal staff-only/no-feedback) atau sudah 2x coba, langsung lewati baris ini!
            if (isResolved || failedAttemptsForCurrentDoc >= 2) {
                console.log(chalk.yellow(`    ⚠️ [SQLite Cache] Melewati dokumen baris ke-${targetRowIndex + 1} (${isResolved ? 'terkonfirmasi di SQLite' : 'setelah 2x percobaan'}).`));
                skippedRowIndices.add(targetRowIndex);
                docSkipIndex++;
                failedAttemptsForCurrentDoc = 0;
            } else {
                console.log(chalk.yellow('    → Mencoba ulang dokumen yang sama...'));
                await sleep(2000);
            }
        }

        await sleep(TIMING.NAVIGATION);
    }

    stats.totalProcessed = processedCount;

    // Log if we hit any safety limits
    if (processedCount >= maxDocumentsToProcess) {
        console.log(chalk.yellow(`    → Reached maximum document processing limit (${maxDocumentsToProcess})`));
        console.log(chalk.yellow('    → Stopping to prevent infinite loop'));
    } else if (consecutiveDetailPageErrors >= maxDetailPageErrors) {
        console.log(chalk.yellow(`    → Reached maximum detail page error limit (${maxDetailPageErrors})`));
        console.log(chalk.yellow('    → Stopping to prevent infinite loop'));
    } else if (consecutiveEmptyChecks >= maxEmptyChecks) {
        console.log(chalk.yellow(`    → Reached maximum empty check limit (${maxEmptyChecks})`));
        console.log(chalk.yellow('    → All documents likely processed'));
    }

    // CRITICAL: Check for remaining documents with font-weight-black after processing
    console.log(chalk.yellow('\n  🔹 STEP 4.5: Checking if sub-menu flow should continue...'));

    // Make sure we're on the document list page (not detail page)
    await ensureBackToDocumentList(page, fallbackMenuUrl);

    // Click Disposisi tab to ensure we're on the right view
    const disposisiResult = await clickDisposisiTab(page);
    if (disposisiResult.success) {
        await sleep(3000);

        // Check for remaining documents with font-weight-black
        const remainingCheck = await checkRemainingDocuments(page);

        if (remainingCheck.hasRemainingDocuments) {
            console.log(chalk.yellow(`    → ⚠ Sub-menu flow should continue: ${remainingCheck.remainingCount} documents with font-weight-black remaining`));
            console.log(chalk.yellow('    → These documents still need to be processed'));

            // Add remaining count to stats for caller to decide
            stats.hasRemainingDocuments = true;
            stats.remainingCount = remainingCheck.remainingCount;
            stats.remainingDetails = remainingCheck.rowDetails;
        } else {
            console.log(chalk.green('    → ✓ Sub-menu flow can finish: No documents with font-weight-black found'));
            console.log(chalk.green('    → All real documents have been processed'));

            stats.hasRemainingDocuments = false;
            stats.remainingCount = 0;
        }
    } else {
        console.log(chalk.yellow('    → Could not click Disposisi tab for final check'));
        stats.hasRemainingDocuments = false;
    }

    return stats;
}

module.exports = {
    navigateToNaskahMasuk,
    processMenusWithBadges,
    processSingleDocument,
    checkForDocuments,
    checkRemainingDocuments,
    ensureBackToDocumentList
};
