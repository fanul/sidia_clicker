/**
 * SIDIA Automation - Refactored Node.js Implementation
 * Automates document processing in SIDIA (BPJS Ketenagakerjaan) system
 *
 * @module index
 * @description Main entry point for the SIDIA automation system
 */

const chalk = require('chalk');
require('dotenv').config();

const { launchBrowser, createPage } = require('./browser');
const { login, selectRole } = require('./login');
const { navigateToNaskahMasuk, processMenusWithBadges } = require('./documents');
const { createStats, completeProcessing, displaySummary } = require('./stats');
const { preventSleep, restoreSleep } = require('./keepAwake');
const { record } = require('./tracker');
const { getAccount, getAppSettings } = require('./db');

// Parse optional --account-id=<id> argument for multi-account parallel runs
const accountIdArg = process.argv.find(a => a.startsWith('--account-id='));
const ACCOUNT_ID = accountIdArg ? accountIdArg.split('=')[1].trim() : (process.env.SIDIA_ACCOUNT_ID || null);
const ACCOUNT_REC = ACCOUNT_ID ? getAccount(ACCOUNT_ID, true) : null;
const APP_SETTINGS = getAppSettings();

if (ACCOUNT_ID) {
    process.env.SIDIA_ACCOUNT_ID = ACCOUNT_ID;
}

// Catch any unhandled errors and print them so they appear in dashboard logs
process.on('uncaughtException', err => {
    console.error(chalk.red(`\n💥 UNCAUGHT EXCEPTION: ${err && err.stack ? err.stack : err}`));
});
process.on('unhandledRejection', reason => {
    console.error(chalk.red(`\n💥 UNHANDLED REJECTION: ${reason && reason.stack ? reason.stack : reason}`));
});

const effectiveDocTypes = (ACCOUNT_REC && ACCOUNT_REC.document_types !== undefined && ACCOUNT_REC.document_types !== '')
    ? ACCOUNT_REC.document_types
    : (process.env.DOCUMENT_TYPES !== undefined ? process.env.DOCUMENT_TYPES : 'NKH0002,NKH0001,NKH0016,NKH0017');

const effectiveSkipSubmenus = (ACCOUNT_REC && ACCOUNT_REC.skip_submenus)
    ? ACCOUNT_REC.skip_submenus
    : (process.env.SKIP_SUBMENUS || '');

const effectiveFeedbackMsg = (ACCOUNT_REC && ACCOUNT_REC.feedback_message)
    ? ACCOUNT_REC.feedback_message
    : (process.env.FEEDBACK_MESSAGE || 'dipedomani dan dilaksanakan');

// Configuration
const CONFIG = {
    accountId: ACCOUNT_ID,
    accountLabel: ACCOUNT_REC ? ACCOUNT_REC.label : (process.env.SIDIA_USERNAME || 'default'),
    username: ACCOUNT_REC ? ACCOUNT_REC.username : process.env.SIDIA_USERNAME,
    password: ACCOUNT_REC ? ACCOUNT_REC.password : process.env.SIDIA_PASSWORD,
    pdfPassword: (ACCOUNT_REC && ACCOUNT_REC.pdf_password) ? ACCOUNT_REC.pdf_password : (ACCOUNT_REC ? ACCOUNT_REC.password : process.env.SIDIA_PASSWORD),
    feedbackMessage: effectiveFeedbackMsg,
    baseUrl: process.env.SIDIA_BASE_URL || 'https://sidia.bpjsketenagakerjaan.go.id',
    timeout: parseInt(process.env.TIMEOUT) || 30000,
    retryAttempts: parseInt(process.env.RETRY_ATTEMPTS) || 10,
    headless: process.argv.includes('--headless') ? true :
              (process.argv.includes('--no-headless') ? false :
              (process.env.HEADLESS === 'true' || process.env.HEADLESS === 'True' || process.env.HEADLESS === 'TRUE')),
    documentTypes: effectiveDocTypes.split(',').map(s => s.trim()).filter(Boolean),
    clearSessionBeforeRole: process.env.CLEAR_SESSION_BEFORE_ROLE !== 'false',
    enableScreenshots: process.env.ENABLE_SCREENSHOTS === 'true',
    skipSubmenus: effectiveSkipSubmenus.split(',').filter(s => s.trim()),
    verifyDocumentsBeforeProcessing: true,
    maxEmptyDocumentRetries: 2,
    // v2 feature toggles & AI settings
    enableTelemetryCrawl: APP_SETTINGS.enable_telemetry_crawl !== 'false',
    enablePdfDownload: APP_SETTINGS.enable_pdf_download !== 'false',
    enableLlmFeedback: APP_SETTINGS.enable_llm_feedback === 'true',
    appSettings: APP_SETTINGS
};

/**
 * Main execution function
 * @async
 * @function main
 * @description Orchestrates the entire SIDIA automation workflow
 * @throws {Error} If configuration is invalid or critical failures occur
 */
async function main() {
    console.log(chalk.cyan('\n🚀 SIDIA Automation - Starting...\n'));

    let browser;
    let stats = createStats();
    let failed = false;
    record('run_start');

    try {
        // Validate configuration
        validateConfig();

        // Prevent system from sleeping during automation (can be disabled with env var)
        if (process.env.PREVENT_SLEEP !== 'false') {
            console.log(chalk.yellow('🔋 Preventing system sleep...'));
            preventSleep();
        } else {
            console.log(chalk.gray('→ Sleep prevention disabled via PREVENT_SLEEP=false'));
        }

        // Launch browser
        console.log(chalk.yellow(`📱 Launching browser${CONFIG.accountId ? ` untuk akun ${CONFIG.username}` : ''}...`));
        browser = await launchBrowser(CONFIG.headless, { accountId: CONFIG.accountId });

        // Create and configure page
        const page = await createPage(browser, CONFIG.timeout);

        // Execute workflow
        try {
            await executeWorkflow(page, stats);
        } catch (error) {
            console.error(chalk.red('\n❌ Error during execution:', error.message));

            // Try to save session even on error
            try {
                await saveSession(page);
            } catch (e) {
                // Ignore save errors during error handling
            }
            throw error;
        }

    } catch (error) {
        console.error(chalk.red('\n❌ Error:', error.message));
        failed = true;
        record('run_end', { total: stats.totalProcessed, status: 'error', error: error.message });
        process.exit(1);
    } finally {
        // Restore normal sleep settings (if they were changed)
        if (process.env.PREVENT_SLEEP !== 'false') {
            console.log(chalk.yellow('🔋 Restoring normal sleep settings...'));
            restoreSleep();
        }

        if (browser) {
            if (browser._isConnectedBrowser) {
                await browser.disconnect();
            } else {
                await browser.close();
            }
            completeProcessing(stats);
            if (!failed) record('run_end', { total: stats.totalProcessed, status: 'ok' });
            displaySummary(stats);
            console.log(chalk.cyan('\n✅ Automation completed!\n'));
        }
    }
}

/**
 * Execute the complete workflow
 * @param {Page} page - Puppeteer page instance
 * @param {Object} stats - Statistics tracking object
 */
async function executeWorkflow(page, stats) {
    // Authentication steps
    await login(page, CONFIG);

    // Force fresh state for role selection - NO session saving
    console.log(chalk.yellow('  → Ensuring fresh state for role selection...'));

    await selectRole(page);

    // Document processing
    await navigateToNaskahMasuk(page, CONFIG);

    const processingStats = await processMenusWithBadges(page, CONFIG);

    // Update stats with processing results
    stats.totalProcessed = processingStats.totalProcessed;
    stats.byType = processingStats.byType;
}

/**
 * Validate configuration
 * @throws {Error} If required configuration is missing
 */
function validateConfig() {
    if (!CONFIG.username || CONFIG.username === 'your_username_here') {
        throw new Error('Please set SIDIA_USERNAME in .env file');
    }
    if (!CONFIG.password || CONFIG.password === 'your_password_here') {
        throw new Error('Please set SIDIA_PASSWORD in .env file');
    }
}

// Run the automation if this is the main module
if (require.main === module) {
    main().catch(error => {
        console.error(chalk.red('\n❌ Fatal error:', error));
        process.exit(1);
    });
}

// Export for testing and external use
module.exports = {
    main,
    CONFIG
};