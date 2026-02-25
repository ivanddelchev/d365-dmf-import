#!/usr/bin/env node

/**
 * DMF Project Setup Script
 *
 * One-time script that creates Data Management (DMF) import projects
 * in D365 Finance & Operations for each entity you plan to import.
 *
 * Each project has:
 *   - Name:        "AUTO_IMPORT_{EntityKey}"  (e.g. AUTO_IMPORT_DirPartyV2)
 *   - Operation:   Import (0)
 *   - Category:    Integration (2)
 *   - Entity:      the D365 entity name (e.g. "Parties V2")
 *   - Source:      EXCEL format (converted from pipe-delimited .txt)
 *
 * Usage:
 *   node dmf-setup-projects.mjs                 # set up all entities in the map
 *   node dmf-setup-projects.mjs --entity DirPartyV2   # set up a single entity
 *   node dmf-setup-projects.mjs --dry-run              # preview only
 *
 * You only need to run this ONCE per environment.
 * After that, the main dmf-import.mjs will reference these projects.
 */

import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { D365Client } from './lib/d365-client.mjs';
import { getEntityMap } from './lib/file-utils.mjs';
import { logger } from './lib/logger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '.env') });

// ── Config ──────────────────────────────────────────────────────────────────

const PROJECT_PREFIX   = process.env.PROJECT_PREFIX   || 'AUTO_IMPORT_';
const SOURCE_FORMAT    = process.env.SOURCE_FORMAT     || 'EXCEL';
const DRY_RUN          = process.argv.includes('--dry-run');
const SINGLE_ENTITY    = (() => {
  const idx = process.argv.indexOf('--entity');
  return idx !== -1 ? process.argv[idx + 1] : null;
})();

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const entityMap = getEntityMap();
  const entries = SINGLE_ENTITY
    ? [[SINGLE_ENTITY, entityMap[SINGLE_ENTITY] || SINGLE_ENTITY]]
    : Object.entries(entityMap);

  logger.info(`DMF Project Setup — ${entries.length} entities, prefix="${PROJECT_PREFIX}", format="${SOURCE_FORMAT}"`);
  if (DRY_RUN) logger.info('🔍 DRY RUN — no changes will be made\n');

  const client = new D365Client({
    d365BaseUrl:   process.env.D365_BASE_URL,
    tenantId:      process.env.AZURE_TENANT_ID,
    clientId:      process.env.AZURE_CLIENT_ID,
    clientSecret:  process.env.AZURE_CLIENT_SECRET,
  });
  if (!DRY_RUN) {
    await client.authenticate();
    logger.info('Authenticated to D365\n');
  }

  const results = [];

  for (const [entityKey, entityName] of entries) {
    const projectName = `${PROJECT_PREFIX}${entityKey}`;
    logger.info(`── ${entityKey} ──────────────────────────`);
    logger.info(`  Project : ${projectName}`);
    logger.info(`  Entity  : ${entityName}`);
    logger.info(`  Format  : ${SOURCE_FORMAT}`);

    if (DRY_RUN) {
      results.push({ entityKey, projectName, status: 'dry-run' });
      continue;
    }

    try {
      // Check if project already exists
      const exists = await client.definitionGroupExists(projectName);
      if (exists) {
        logger.warn(`  ⏭  Project "${projectName}" already exists — skipping`);
        results.push({ entityKey, projectName, status: 'exists' });
        continue;
      }

      // 1. Create the Definition Group (project header)
      await client.createDefinitionGroup(projectName, {
        OperationType: 'Import',
        ProjectCategory: 'Project',
        Description: `Auto-import project for ${entityName}`,
      });
      logger.info(`  ✅ Created definition group`);

      // 2. Create the Definition Group Detail (entity mapping)
      await client.createDefinitionGroupDetail(projectName, entityName, {
        SourceFormat:        SOURCE_FORMAT,
        AutoGenerateMapping: 'Yes',
      });
      logger.info(`  ✅ Created entity mapping for "${entityName}"`);

      results.push({ entityKey, projectName, status: 'created' });
    } catch (err) {
      logger.error(`  ❌ Failed: ${err.message}`);
      results.push({ entityKey, projectName, status: 'error', error: err.message });
    }

    logger.info('');
  }

  // ── Summary ────────────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(60));
  console.log('  SETUP SUMMARY');
  console.log('═'.repeat(60));

  const created  = results.filter(r => r.status === 'created');
  const skipped  = results.filter(r => r.status === 'exists');
  const failed   = results.filter(r => r.status === 'error');
  const dryRuns  = results.filter(r => r.status === 'dry-run');

  console.log(`  Total     : ${results.length}`);
  if (dryRuns.length)  console.log(`  Dry-run   : ${dryRuns.length}`);
  if (created.length)  console.log(`  Created   : ${created.length}`);
  if (skipped.length)  console.log(`  Skipped   : ${skipped.length}`);
  if (failed.length)   console.log(`  Failed    : ${failed.length}`);

  if (failed.length) {
    console.log('\n  Failed entities:');
    for (const f of failed) {
      console.log(`    ❌ ${f.entityKey}: ${f.error}`);
    }
  }

  console.log('═'.repeat(60) + '\n');

  if (failed.length) process.exit(1);
}

main().catch(err => {
  logger.error('Setup failed:', err);
  process.exit(1);
});
