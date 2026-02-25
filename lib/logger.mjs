/**
 * Logger and Results Reporter
 *
 * Provides structured logging with timestamps and a rich
 * final report for the DMF import run.
 */

const LEVEL = {
  DEBUG: 0,
  INFO:  1,
  WARN:  2,
  ERROR: 3,
};

const currentLevel = (process.env.LOG_LEVEL || 'INFO').toUpperCase();

function ts() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function pad(label) {
  return label.padEnd(5);
}

export const logger = {
  debug(...args) {
    if (LEVEL[currentLevel] <= LEVEL.DEBUG) {
      console.log(`[${ts()}] ${pad('DEBUG')}`, ...args);
    }
  },
  info(...args) {
    if (LEVEL[currentLevel] <= LEVEL.INFO) {
      console.log(`[${ts()}] ${pad('INFO')}`, ...args);
    }
  },
  warn(...args) {
    if (LEVEL[currentLevel] <= LEVEL.WARN) {
      console.warn(`[${ts()}] ${pad('WARN')}`, ...args);
    }
  },
  error(...args) {
    if (LEVEL[currentLevel] <= LEVEL.ERROR) {
      console.error(`[${ts()}] ${pad('ERROR')}`, ...args);
    }
  },
};

/**
 * Print a summary report of all import results.
 *
 * @param {Array<{
 *   fileName: string,
 *   entityName: string,
 *   status: 'Succeeded'|'PartiallySucceeded'|'Failed'|'Error'|'Unknown',
 *   executionId: string|null,
 *   errors: string[],
 *   durationSeconds: string|number
 * }>} results
 */
export function reportResults(results) {
  const sep = '─'.repeat(100);

  console.log('\n' + sep);
  console.log('  DMF IMPORT REPORT');
  console.log(sep + '\n');

  const succeeded = results.filter(r => r.status === 'Succeeded');
  const partial   = results.filter(r => r.status === 'PartiallySucceeded');
  const failed    = results.filter(r => r.status === 'Failed');
  const errored   = results.filter(r => r.status === 'Error');

  // ── Summary ────────────────────────────────────────────────────────────
  console.log(`  Total files processed : ${results.length}`);
  console.log(`  ✅  Succeeded          : ${succeeded.length}`);
  console.log(`  ⚠️   Partially Succeeded: ${partial.length}`);
  console.log(`  ❌  Failed             : ${failed.length}`);
  console.log(`  💥  Error (pre-import) : ${errored.length}`);
  console.log();

  // ── Table ──────────────────────────────────────────────────────────────
  const COL = {
    file:   40,
    entity: 25,
    status: 22,
    errors: 6,
    time:   8,
  };

  const header = [
    'File'.padEnd(COL.file),
    'Entity'.padEnd(COL.entity),
    'Status'.padEnd(COL.status),
    'Errors'.padEnd(COL.errors),
    'Time(s)'.padEnd(COL.time),
  ].join(' │ ');

  console.log('  ' + header);
  console.log('  ' + '─'.repeat(header.length));

  for (const r of results) {
    const icon = r.status === 'Succeeded' ? '✅'
      : r.status === 'PartiallySucceeded' ? '⚠️ '
      : r.status === 'Failed' ? '❌'
      : '💥';

    const row = [
      truncate(r.fileName, COL.file).padEnd(COL.file),
      truncate(r.entityName || '—', COL.entity).padEnd(COL.entity),
      `${icon} ${r.status}`.padEnd(COL.status),
      String(r.errors?.length ?? 0).padStart(COL.errors),
      String(r.durationSeconds ?? '—').padStart(COL.time),
    ].join(' │ ');

    console.log('  ' + row);
  }

  console.log();

  // ── Error details ──────────────────────────────────────────────────────
  const withErrors = results.filter(r => r.errors && r.errors.length > 0);
  if (withErrors.length > 0) {
    console.log(sep);
    console.log('  ERROR DETAILS');
    console.log(sep + '\n');

    for (const r of withErrors) {
      console.log(`  📄 ${r.fileName} (${r.entityName})`);
      console.log(`     Execution ID: ${r.executionId || '—'}`);
      for (const err of r.errors.slice(0, 20)) {
        if (typeof err === 'object') {
          const msg = err.ErrorMessage || err.message || JSON.stringify(err);
          const field = err.Field ? ` [${err.Field}]` : '';
          console.log(`     • ${msg}${field}`);
        } else {
          console.log(`     • ${err}`);
        }
      }
      if (r.errors.length > 20) {
        console.log(`     ... and ${r.errors.length - 20} more errors`);
      }
      console.log();
    }
  }

  console.log(sep + '\n');
}

/**
 * Truncate a string to `max` characters, adding "…" if truncated.
 */
function truncate(str, max) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}
