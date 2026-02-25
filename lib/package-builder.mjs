/**
 * DMF Data Package Builder
 *
 * Builds a .zip data package compatible with D365 DMF ImportFromPackage API.
 *
 * Converts UTF-16LE pipe-delimited .txt files to .xlsx (Excel) format for import,
 * since D365 DMF via API works reliably with EXCEL source format.
 *
 * Package structure (matches D365 native export format):
 *   /PackageHeader.xml     - Package metadata (UTF-16LE)
 *   /Manifest.xml          - Entity-to-file mapping (UTF-16LE)
 *   /<EntityName>.xlsx     - The data file converted to Excel format
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import XLSX from 'xlsx';

/**
 * Build a DMF-compatible data package .zip file.
 *
 * Reads a UTF-16LE pipe-delimited .txt file, converts it to .xlsx,
 * and packages it with the required XML metadata files.
 *
 * @param {Object} options
 * @param {string} options.dataFilePath   - Path to the .txt data file (UTF-16LE, pipe-delimited)
 * @param {string} options.entityName     - D365 entity label (e.g. "Global address book V2")
 * @param {string} options.sourceFormat   - Source format name (should be "EXCEL")
 * @param {string} options.outputDir      - Directory to write the .zip to
 * @param {string} [options.projectName]  - DMF project name for the Description field
 * @returns {string} Path to the generated .zip file
 */
export async function buildDataPackage({ dataFilePath, entityName, sourceFormat, outputDir, projectName }) {
  const baseName = path.basename(dataFilePath, '.txt');
  const zipFileName = `${baseName}_package.zip`;
  const zipFilePath = path.join(outputDir, zipFileName);

  // The file name inside the package — now .xlsx instead of .txt
  const xlsxFileNameInPackage = `${entityName}.xlsx`;

  // Write files to a temp directory, then zip
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dmf-pkg-'));
  const packageHeaderPath = path.join(tmpDir, 'PackageHeader.xml');
  const manifestPath = path.join(tmpDir, 'Manifest.xml');
  const xlsxDestPath = path.join(tmpDir, xlsxFileNameInPackage);

  try {
    // Convert pipe-delimited UTF-16LE text → XLSX
    const { fieldNames, rowCount } = convertTextToXlsx(dataFilePath, xlsxDestPath);
    console.log(`  → Converted ${rowCount} data rows (${fieldNames.length} columns) to .xlsx`);

    // Write PackageHeader.xml as UTF-16LE (matches D365 native format)
    writeUtf16LE(packageHeaderPath, generatePackageHeader(projectName || entityName));

    // Write Manifest.xml as UTF-16LE
    writeUtf16LE(manifestPath, generateManifest({
      entityName,
      fileName: xlsxFileNameInPackage,
      sourceFormat,
      projectName: projectName || entityName,
      fieldNames,
    }));

    // Remove old zip if it exists
    if (fs.existsSync(zipFilePath)) fs.unlinkSync(zipFilePath);

    // Use system zip (available on macOS and most Linux)
    execFileSync('zip', ['-j', zipFilePath, packageHeaderPath, manifestPath, xlsxDestPath], {
      stdio: 'pipe',
    });
  } finally {
    // Clean up temp files
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return zipFilePath;
}

/**
 * Convert a UTF-16LE pipe-delimited text file to an XLSX workbook.
 *
 * Reads the file in streaming chunks to handle large files (30MB+).
 * Returns the field names and row count for manifest generation.
 *
 * @param {string} textFilePath  - Source .txt file (UTF-16LE, pipe-delimited)
 * @param {string} xlsxFilePath  - Destination .xlsx file
 * @returns {{ fieldNames: string[], rowCount: number }}
 */
function convertTextToXlsx(textFilePath, xlsxFilePath) {
  // Read the entire file as UTF-16LE
  const raw = readUtf16LEFile(textFilePath);

  // Split into lines (handles \r\n and \n)
  const lines = raw.split(/\r?\n/).filter(line => line.trim().length > 0);

  if (lines.length === 0) {
    throw new Error(`Data file is empty: ${textFilePath}`);
  }

  // Parse header (first line) — pipe-delimited, strip double-quotes
  // Keep UPPERCASE headers as-is — D365 EntityMapList uses UPPERCASE for both EntityField and XMLField
  const fieldNames = parsePipeDelimitedLine(lines[0]);

  // Build array-of-arrays: [UPPERCASE headers, ...dataRows]
  // Auto-detect numeric values and store as numbers so D365 SSIS can read them correctly
  const aoa = [fieldNames];
  for (let i = 1; i < lines.length; i++) {
    const rawValues = parsePipeDelimitedLine(lines[i]);
    const typedValues = rawValues.map(v => {
      if (v === '' || v === '""') return '';
      // Convert to number ONLY if it's a valid numeric string WITHOUT leading zeros
      // (leading zeros like "000619990" must stay as strings to preserve formatting)
      if (/^-?(?:0|[1-9]\d*)(\.\d+)?$/.test(v)) return Number(v);
      return v;
    });
    aoa.push(typedValues);
  }

  // Create XLSX workbook
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');

  // Write to file — use buffer type for Node.js
  const xlsxBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'buffer', compression: true });
  fs.writeFileSync(xlsxFilePath, xlsxBuffer);

  return { fieldNames, rowCount: aoa.length - 1 };
}

/**
 * Read an entire file encoded as UTF-16LE (with or without BOM).
 */
function readUtf16LEFile(filePath) {
  const buf = fs.readFileSync(filePath);
  let text = buf.toString('utf16le');
  // Strip BOM if present
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return text;
}

/**
 * Parse a single pipe-delimited line, respecting double-quoted fields.
 *
 * Handles pipes inside double-quoted values correctly:
 *   "Thomas Roman VVal|er"|"Other"  →  ["Thomas Roman VVal|er", "Other"]
 *
 * Strips surrounding double-quotes from each field.
 */
function parsePipeDelimitedLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '"') {
      if (inQuotes && i + 1 < line.length && line[i + 1] === '"') {
        // Escaped double quote ("") inside a quoted field → literal "
        current += '"';
        i++; // skip next quote
      } else {
        // Toggle quote mode
        inQuotes = !inQuotes;
      }
    } else if (ch === '|' && !inQuotes) {
      // Field delimiter outside quotes
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  // Last field
  fields.push(current.trim());

  return fields;
}

/**
 * Write a string as UTF-16LE with BOM (matches D365 native package format).
 */
function writeUtf16LE(filePath, content) {
  const bom = Buffer.from([0xFF, 0xFE]);
  const body = Buffer.from(content, 'utf16le');
  fs.writeFileSync(filePath, Buffer.concat([bom, body]));
}

/**
 * XML-escape helper.
 */
function esc(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generate PackageHeader.xml content.
 *
 * This is the D365 native format — a simple header that describes the package type.
 */
function generatePackageHeader(description) {
  return `<DataManagementPackageHeader xmlns:i="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://schemas.microsoft.com/dynamics/2015/01/DataManagement"><Description>${esc(description)}</Description><ManifestType>Microsoft.Dynamics.AX.Framework.Tools.DataManagement.Serialization.DataManagementPackageManifest</ManifestType><PackageType>DefinitionGroup</PackageType><PackageVersion>1</PackageVersion></DataManagementPackageHeader>`;
}

/**
 * Generate Manifest.xml content.
 *
 * Structure matches the official Microsoft DMF sample package format:
 * - EntityField and XMLField both use UPPERCASE (D365 resolves the mapping internally)
 * - ExcelSheetName is empty (D365 auto-detects the sheet)
 * - ValidationStatus is "Yes" (indicates mapping is valid)
 * - No extra fields like DefaultRefreshType, QueryData, etc.
 */
function generateManifest({ entityName, fileName, sourceFormat, projectName, fieldNames }) {
  // Build field mappings: UPPERCASE → UPPERCASE (matching the official Microsoft sample format)
  // Both EntityField and XMLField use UPPERCASE — D365 resolves the entity property mapping internally
  const entityMapList = fieldNames.map(f => {
    return `<EntityMap><ArrayIndex>0</ArrayIndex><EntityField>${esc(f)}</EntityField><EntityFieldConversionList i:nil="true" /><IsAutoDefault>false</IsAutoDefault><IsAutoGenerated>false</IsAutoGenerated><IsDefaultValueEqualNull>false</IsDefaultValueEqualNull><UseTextQualifier>false</UseTextQualifier><XMLField>${esc(f)}</XMLField></EntityMap>`;
  }).join('');

  return `<DataManagementPackageManifest xmlns:i="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://schemas.microsoft.com/dynamics/2015/01/DataManagement"><DefinitionGroupName>${esc(projectName)}</DefinitionGroupName><Description>${esc(projectName)}</Description><PackageEntityList><DataManagementPackageEntityData><EntityMapList>${entityMapList}</EntityMapList><EntityName>${esc(entityName)}</EntityName><EntityTransformList i:nil="true" /><ExcelSheetName /><ExecutionUnit>1</ExecutionUnit><FailExecutionUnitOnError>false</FailExecutionUnitOnError><FailLevelOnError>false</FailLevelOnError><InputFilePath>${esc(fileName)}</InputFilePath><LevelInExecutionUnit>1</LevelInExecutionUnit><RunBusinessLogic>true</RunBusinessLogic><RunBusinessValidation>true</RunBusinessValidation><SampleFilePath /><SequenceInLevel>1</SequenceInLevel><SourceFormat>${esc(sourceFormat)}</SourceFormat><ValidationStatus>Yes</ValidationStatus></DataManagementPackageEntityData></PackageEntityList></DataManagementPackageManifest>`;
}


