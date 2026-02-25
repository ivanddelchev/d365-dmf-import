/**
 * File Name Parser
 *
 * Extracts entity name and metadata from DMF export file names.
 *
 * Expected naming patterns:
 *   {EntityName}Staging_{timestamp}.txt
 *   {EntityName}Staging_{timestamp}_{chunk}.txt
 *
 * Examples:
 *   DirPartyV2Staging_202602201652.txt      → entityName: "Global address book V2"
 *   DirPartyV2Staging_202602201652_10.txt   → entityName: "Global address book V2"
 *   CustomersV3Staging_202602201700.txt     → entityName: "Customers V3"
 *
 * If a file doesn't match the Staging pattern, the full base name
 * (minus extension) is used as the entity key.
 */

/**
 * Mapping from D365 staging table prefixes to DMF entity LABELS.
 *
 * The EntityName field in DataManagementDefinitionGroupDetail requires
 * the ENTITY LABEL (e.g. "Global address book V2"), NOT the entity class
 * name (e.g. "DirPartyV2Entity"). This is the human-readable name shown
 * in the DMF UI.
 *
 * IMPORTANT: Update this mapping with ALL your 200 entities.
 * The key is the prefix before "Staging_" in the file name.
 * The value is the entity label as shown in D365 DMF.
 *
 * To look up a label: search MCP d365fo_search_entities for the prefix,
 * then use the "label_text" field from the result.
 */
const ENTITY_MAP = {
  // ── Party / Account ──────────────────────────────────────────────────────
  'DirPartyV2':                         'Global address book V2',
  'DirPartyContacts':                   'Party contacts',
  'LogisticsPostalAddress':             'Party postal addresses',
  'LogisticsElectronicAddress':         'Contact information and role relationships',

  // ── Customer ─────────────────────────────────────────────────────────────
  'CustomersV3':                        'Customers V3',
  'CustCustomerGroup':                  'Customer groups',

  // ── Product ──────────────────────────────────────────────────────────────
  'RetailEcoResProductTranslation':     'Retail product translations',
  'WebNotes':                           'Web notes',
  'ResAttributeTypeUnitOfMeasures':     'Attribute unit of measures',
  'UnitOfMeasureTranslations':          'Unit of measure translations',

  // ── Category ─────────────────────────────────────────────────────────────
  'RetailEcoResCategoryTranslation':    'Retail category translations',
  'EcoResCategoryTranslations':         'Category translations',
  'EcoResCategoryTranslationURLs':      'Category translation URLs',

  // ── Add more entity mappings here as needed ──────────────────────────────
};

/**
 * Parse a DMF file name into structured metadata.
 *
 * @param {string} fileName - e.g. "DirPartyV2Staging_202602201652_10.txt"
 * @returns {{ entityName: string, entityKey: string, timestamp: string, chunk: string|null, fileName: string }}
 */
export function parseFileName(fileName) {
  const base = fileName.replace(/\.txt$/i, '');

  // Pattern: {EntityKey}Staging_{timestamp}_{chunk}
  // or:      {EntityKey}Staging_{timestamp}
  const match = base.match(/^(.+?)Staging_(\d+)(?:_(\d+))?$/);

  if (match) {
    const [, entityKey, timestamp, chunk] = match;
    const entityName = ENTITY_MAP[entityKey] || entityKey;
    return { entityName, entityKey, timestamp, chunk: chunk || null, fileName };
  }

  // Fallback: use whole base name as key
  return {
    entityName: base,
    entityKey: base,
    timestamp: null,
    chunk: null,
    fileName,
  };
}

/**
 * Get the full entity map (for display/validation).
 */
export function getEntityMap() {
  return { ...ENTITY_MAP };
}
