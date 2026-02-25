/**
 * D365 Finance & Operations - DMF Bulk Import Orchestrator
 *
 * Imports UTF-16LE pipe-delimited files into D365 via the DMF Package REST API.
 * Supports parallel execution and detailed result reporting.
 *
 * Flow per file:
 *   1. Build a DMF data package (.zip with Manifest.xml + data file)
 *   2. GetAzureWriteUrl → get a SAS blob URL
 *   3. Upload the .zip to blob storage
 *   4. ImportFromPackage → trigger the DMF import job
 *   5. GetExecutionSummaryStatus → poll until done
 *   6. GetExecutionErrors → collect errors if any
 *
 * Usage:
 *   node dmf-import.mjs                   # run all imports
 *   node dmf-import.mjs --dry-run         # list files without importing
 *   node dmf-import.mjs --report-only     # re-read last run report
 *   node dmf-import.mjs --file X.txt      # import a single file
 */

import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildDataPackage } from './lib/package-builder.mjs';
import { D365Client } from './lib/d365-client.mjs';
import { parseFileName } from './lib/file-utils.mjs';
import { logger, reportResults } from './lib/logger.mjs';

// ─── Config ───────────────────────────────────────────────────────────────────
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '.env') });

const CONFIG = {
  d365BaseUrl:     process.env.D365_BASE_URL,
  legalEntity:     process.env.D365_LEGAL_ENTITY || 'USMF',
  tenantId:        process.env.AZURE_TENANT_ID,
  clientId:        process.env.AZURE_CLIENT_ID,
  clientSecret:    process.env.AZURE_CLIENT_SECRET,
  sourceFormat:    process.env.SOURCE_FORMAT || 'EXCEL',
  projectPrefix:   process.env.PROJECT_PREFIX || 'AUTO_IMPORT_',
  inputDir:        path.resolve(__dirname, process.env.INPUT_DIR || './input'),
  outputDir:       path.resolve(__dirname, process.env.OUTPUT_DIR || './output'),
  maxParallel:     parseInt(process.env.MAX_PARALLEL_IMPORTS || '5', 10),
  pollIntervalMs:  parseInt(process.env.POLL_INTERVAL_MS || '10000', 10),
  maxPollAttempts: parseInt(process.env.MAX_POLL_ATTEMPTS || '360', 10),
};

// ─── CLI Args ─────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const DRY_RUN     = args.includes('--dry-run');
const REPORT_ONLY = args.includes('--report-only');
const SINGLE_FILE = args.includes('--file') ? args[args.indexOf('--file') + 1] : null;

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  logger.info('═══════════════════════════════════════════════════════');
  logger.info('  D365 DMF Bulk Import Orchestrator');
  logger.info('═══════════════════════════════════════════════════════');
  logger.info(`Environment : ${CONFIG.d365BaseUrl}`);
  logger.info(`Legal Entity: ${CONFIG.legalEntity}`);
  logger.info(`Source Format: ${CONFIG.sourceFormat}`);
  logger.info(`Max Parallel: ${CONFIG.maxParallel}`);
  logger.info('');

  // Report-only mode: just show last results
  if (REPORT_ONLY) {
    const reportPath = path.join(CONFIG.outputDir, 'last-run-report.json');
    if (fs.existsSync(reportPath)) {
      const results = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
      reportResults(results);
    } else {
      logger.warn('No previous report found.');
    }
    return;
  }

  // Discover input files
  if (!fs.existsSync(CONFIG.inputDir)) {
    fs.mkdirSync(CONFIG.inputDir, { recursive: true });
    logger.warn(`Created input directory: ${CONFIG.inputDir}`);
    logger.warn('Place your .txt files in the input directory and run again.');
    return;
  }

  let files = fs.readdirSync(CONFIG.inputDir)
    .filter(f => f.endsWith('.txt'))
    .sort();

  if (SINGLE_FILE) {
    files = files.filter(f => f === SINGLE_FILE);
  }

  if (files.length === 0) {
    logger.warn('No .txt files found in input directory.');
    return;
  }

  logger.info(`Found ${files.length} file(s) to import:`);
  for (const f of files) {
    const info = parseFileName(f);
    logger.info(`  • ${f}  →  entity: ${info.entityName}`);
  }

  if (DRY_RUN) {
    logger.info('\n[DRY RUN] No imports will be executed.');
    return;
  }

  // Ensure output dir exists
  fs.mkdirSync(CONFIG.outputDir, { recursive: true });

  // Initialize D365 client
  const client = new D365Client(CONFIG);
  await client.authenticate();
  logger.info('✓ Authenticated with D365\n');

  // ── Parallel import with concurrency limit ────────────────────────────────
  // Dynamic import for ESM-only p-limit
  const pLimit = (await import('p-limit')).default;
  const limit = pLimit(CONFIG.maxParallel);

  const results = [];
  const startTime = Date.now();

  const tasks = files.map(fileName =>
    limit(async () => {
      const result = await importSingleFile(client, fileName);
      results.push(result);

      const icon = result.status === 'Succeeded' ? '✅'
                 : result.status === 'PartiallySucceeded' ? '⚠️'
                 : '❌';
      logger.info(`${icon} [${results.length}/${files.length}] ${fileName} → ${result.status}`);
    })
  );

  await Promise.all(tasks);

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  logger.info(`\nAll ${files.length} imports completed in ${elapsed}s`);

  // ── Save & display report ─────────────────────────────────────────────────
  const reportPath = path.join(CONFIG.outputDir, 'last-run-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(results, null, 2));

  const csvPath = path.join(CONFIG.outputDir, 'last-run-report.csv');
  writeCSVReport(csvPath, results);

  reportResults(results);
  logger.info(`\nDetailed report saved to:`);
  logger.info(`  JSON: ${reportPath}`);
  logger.info(`  CSV:  ${csvPath}`);
}

// ─── Single File Import ───────────────────────────────────────────────────────
async function importSingleFile(client, fileName) {
  const fileInfo = parseFileName(fileName);
  const filePath = path.join(CONFIG.inputDir, fileName);
  const result = {
    fileName,
    entityName: fileInfo.entityName,
    entityKey: fileInfo.entityKey,
    projectName: `${CONFIG.projectPrefix}${fileInfo.entityKey}`,
    executionId: null,
    status: 'Unknown',
    errors: [],
    startedAt: new Date().toISOString(),
    completedAt: null,
    durationSeconds: null,
  };

  const start = Date.now();

  try {
    // 1. Build data package (.zip)
    logger.info(`[${fileName}] Building data package...`);
    const packagePath = await buildDataPackage({
      dataFilePath: filePath,
      entityName: fileInfo.entityName,
      sourceFormat: CONFIG.sourceFormat,
      outputDir: CONFIG.outputDir,
      projectName: result.projectName,
    });

    // 2. Get writable blob URL
    logger.debug(`[${fileName}] Getting Azure write URL...`);
    let blobInfo;
    try {
      const uniqueFileName = `${fileInfo.entityName}_${randomUUID()}.zip`;
      blobInfo = await client.getAzureWriteUrl(uniqueFileName);
      logger.debug(`[${fileName}] Got blob URL (${blobInfo.BlobUrl?.length} chars)`);
    } catch (err) {
      throw new Error(`GetAzureWriteUrl failed: ${err.message}`);
    }

    // 3. Upload package to blob
    logger.debug(`[${fileName}] Uploading package to blob storage (${fs.statSync(packagePath).size} bytes)...`);
    try {
      await client.uploadToBlob(blobInfo.BlobUrl, packagePath);
    } catch (err) {
      throw new Error(`Blob upload failed: ${err.message}`);
    }

    // 4. Trigger import
    logger.info(`[${fileName}] Triggering ImportFromPackage...`);
    const executionId = await client.importFromPackage({
      packageUrl: blobInfo.BlobUrl,
      definitionGroupId: result.projectName,
      executionId: '',
      execute: true,
      overwrite: true,
      legalEntityId: CONFIG.legalEntity,
    });
    result.executionId = executionId;
    logger.info(`[${fileName}] Execution ID: ${executionId}`);

    // 5. Poll for completion
    logger.info(`[${fileName}] Polling for status...`);
    const finalStatus = await client.pollExecutionStatus(
      executionId,
      CONFIG.pollIntervalMs,
      CONFIG.maxPollAttempts,
    );
    result.status = finalStatus;

    // 6. Get errors if not fully succeeded
    if (finalStatus !== 'Succeeded') {
      logger.info(`[${fileName}] Fetching execution errors...`);
      result.errors = await client.getExecutionErrors(executionId);
    }

    // Clean up temp package
    if (fs.existsSync(packagePath)) {
      fs.unlinkSync(packagePath);
    }

  } catch (err) {
    result.status = 'Error';
    result.errors = [err.message || String(err)];
    logger.error(`[${fileName}] ${err.message}`);
  }

  result.completedAt = new Date().toISOString();
  result.durationSeconds = ((Date.now() - start) / 1000).toFixed(1);
  return result;
}

// ─── CSV Report Writer ────────────────────────────────────────────────────────
function writeCSVReport(filePath, results) {
  const headers = [
    'fileName', 'entityName', 'projectName', 'executionId',
    'status', 'durationSeconds', 'errorCount', 'errors',
    'startedAt', 'completedAt',
  ];
  const rows = results.map(r => [
    r.fileName,
    r.entityName,
    r.projectName,
    r.executionId || '',
    r.status,
    r.durationSeconds || '',
    r.errors.length,
    r.errors.map(e => typeof e === 'object' ? (e.ErrorMessage || JSON.stringify(e)) : e).join(' | ').replace(/"/g, '""'),
    r.startedAt,
    r.completedAt,
  ]);
  const csv = [
    headers.join(','),
    ...rows.map(row => row.map(v => `"${v}"`).join(',')),
  ].join('\n');
  fs.writeFileSync(filePath, csv);
}

// ─── Run ──────────────────────────────────────────────────────────────────────
main().catch(err => {
  logger.error(`Fatal: ${err.message}`);
  process.exit(1);
});
