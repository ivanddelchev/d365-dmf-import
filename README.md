# d365-dmf-import

> Automated bulk import of data files into **D365 Finance & Operations** via the [DMF Package REST API](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/data-entities/data-management-api).

Import hundreds of UTF-16LE pipe-delimited text files into D365 — no manual UI clicks, no SSIS, no recurring jobs. Just point it at a folder and go.

---

## Table of Contents

- [Features](#features)
- [How It Works](#how-it-works)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Usage](#usage)
  - [1. Create DMF Projects](#1-create-dmf-projects-one-time)
  - [2. Bulk Import](#2-bulk-import)
  - [3. Chunked Import (large files)](#3-chunked-import-large-files)
  - [4. Test Connectivity](#4-test-connectivity)
- [Entity Mapping](#entity-mapping)
- [File Naming Convention](#file-naming-convention)
- [Project Structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

---

## Features

| Feature | Description |
|---|---|
| **Parallel imports** | Configurable concurrency — run up to N imports simultaneously |
| **Auto packaging** | Builds DMF-compatible `.zip` data packages (`Manifest.xml` + `PackageHeader.xml` + `.xlsx`) |
| **Excel conversion** | Converts UTF-16LE pipe-delimited `.txt` files to `.xlsx` on the fly |
| **Quote-aware parser** | Handles pipes inside double-quoted field values correctly |
| **Numeric detection** | Auto-detects numeric values while preserving leading-zero strings |
| **Status polling** | Monitors each execution until completion with heartbeat logging |
| **Error retrieval** | Fetches per-entity import errors via `GetExecutionErrors` OData action |
| **CSV + JSON reports** | Writes machine-readable reports after every run |
| **Console report** | Rich summary table with ✅/❌/⚠️ status per file |
| **Dry-run mode** | Preview which files would be imported without touching D365 |
| **Single-file mode** | Import one file at a time for testing |
| **Chunked import** | Split large files (100K+ rows) into smaller chunks with parallel execution |
| **Token auto-refresh** | OAuth2 tokens are refreshed 5 minutes before expiry — no timeout issues |
| **Zero heavy deps** | Uses Node.js built-in `fetch` for HTTP — no Axios, no request libraries |

## How It Works

```
┌──────────────────────────────────────────────────────────────────────┐
│  input/                                                              │
│    DirPartyV2Staging_202602201652.txt    (UTF-16LE, pipe-delimited)  │
│    CustomersV3Staging_202602201700.txt                               │
└──────────┬───────────────────────────────────────────────────────────┘
           │
           ▼
   ┌───────────────┐     ┌──────────────────┐     ┌──────────────────┐
   │  Parse file    │────▶│  Convert to XLSX │────▶│  Build .zip pkg  │
   │  name → entity │     │  (SheetJS)       │     │  + Manifest.xml  │
   └───────────────┘     └──────────────────┘     └────────┬─────────┘
                                                           │
           ┌───────────────────────────────────────────────┘
           ▼
   ┌───────────────┐     ┌──────────────────┐     ┌──────────────────┐
   │ GetAzureWrite │────▶│  Upload .zip to  │────▶│ ImportFromPackage│
   │ Url (SAS)     │     │  Azure Blob      │     │ (trigger import) │
   └───────────────┘     └──────────────────┘     └────────┬─────────┘
                                                           │
           ┌───────────────────────────────────────────────┘
           ▼
   ┌───────────────┐     ┌──────────────────┐
   │ Poll status   │────▶│ Get errors (if   │────▶  📊 Report
   │ until done    │     │ any failures)    │
   └───────────────┘     └──────────────────┘
```

Each import uses the D365 **DMF Package REST API** — the same mechanism that the Data Management workspace uses behind the scenes. The tool creates proper data packages with `PackageHeader.xml`, `Manifest.xml`, and an `.xlsx` data file, matching the official Microsoft format.

## Prerequisites

| Requirement | Details |
|---|---|
| **D365 F&O** | Any cloud-hosted environment with DMF enabled |
| **Azure AD App** | App registration with `Dynamics ERP` API permission (client credentials flow) |
| **Node.js** | v18 or later (uses built-in `fetch`) |
| **`zip` CLI** | Pre-installed on macOS and most Linux. On Windows, use WSL or install [Info-ZIP](http://www.info-zip.org/) |

### Azure AD App Setup

1. Register an app in [Azure Portal → App registrations](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps)
2. Add API permission: **Dynamics ERP → Application permissions**
3. Create a client secret under **Certificates & secrets**
4. Grant admin consent for the tenant
5. Copy the Tenant ID, Client ID, and Client Secret into your `.env` file

## Quick Start

```bash
# Clone the repo
git clone https://github.com/your-org/d365-dmf-import.git
cd d365-dmf-import

# Install dependencies
npm install

# Configure credentials
cp .env.example .env
# Edit .env with your D365 URL and Azure AD credentials

# Test connectivity
npm run test-auth

# Create DMF projects in D365 (one-time)
npm run setup-projects

# Place your .txt files in input/
cp /path/to/your/files/*.txt input/

# Run a dry-run first
npm run import:dry-run

# Import everything
npm run import
```

## Configuration

Copy `.env.example` to `.env` and fill in your values:

| Variable | Description | Default |
|---|---|---|
| `D365_BASE_URL` | D365 F&O base URL (e.g. `https://env.operations.dynamics.com`) | *required* |
| `AZURE_TENANT_ID` | Azure AD / Entra ID tenant ID | *required* |
| `AZURE_CLIENT_ID` | App registration client ID | *required* |
| `AZURE_CLIENT_SECRET` | App registration client secret | *required* |
| `D365_LEGAL_ENTITY` | Legal entity / company code | `USMF` |
| `SOURCE_FORMAT` | DMF source format (`EXCEL` recommended) | `EXCEL` |
| `PROJECT_PREFIX` | Prefix for auto-created DMF project names | `AUTO_IMPORT_` |
| `INPUT_DIR` | Folder containing `.txt` data files | `./input` |
| `OUTPUT_DIR` | Folder for reports and temp files | `./output` |
| `MAX_PARALLEL_IMPORTS` | Max concurrent imports | `5` |
| `POLL_INTERVAL_MS` | Status polling interval in milliseconds | `10000` |
| `MAX_POLL_ATTEMPTS` | Max polling attempts before timeout | `360` |
| `LOG_LEVEL` | `DEBUG`, `INFO`, `WARN`, or `ERROR` | `INFO` |

> **Security**: Never commit `.env` to version control. The included `.gitignore` already excludes it.

## Usage

### 1. Create DMF Projects (one-time)

Before importing, you need a DMF project in D365 for each entity. This script creates them automatically:

```bash
# Preview what will be created
npm run setup-projects:dry-run

# Create all projects
npm run setup-projects

# Create a project for a single entity
node dmf-setup-projects.mjs --entity DirPartyV2
```

Each project is named `{PROJECT_PREFIX}{EntityKey}` (e.g. `AUTO_IMPORT_DirPartyV2`) and configured with EXCEL source format and auto-generated mapping.

### 2. Bulk Import

Place your `.txt` files in the `input/` directory, then:

```bash
# Dry run — preview what would happen
npm run import:dry-run

# Import all files in input/
npm run import

# Import a single file
npm run import:file -- DirPartyV2Staging_202602201652.txt

# View last run report
npm run report
```

**Output:**
- Console summary table with status per file
- `output/last-run-report.json` — structured results
- `output/last-run-report.csv` — spreadsheet-compatible report

### 3. Chunked Import (large files)

For files with 10K+ rows, use the chunked importer. It splits the file into smaller pieces and imports them in parallel through separate DMF projects:

```bash
# Default: 1000 rows per chunk, 10 max chunks, 5 concurrent
node dmf-chunked-import.mjs MyEntityStaging_20260225.txt

# Custom chunk size and concurrency
node dmf-chunked-import.mjs MyEntityStaging_20260225.txt \
  --chunk-size 2000 \
  --max-chunks 50 \
  --concurrency 5
```

| Option | Description | Default |
|---|---|---|
| `--chunk-size` | Rows per chunk | `1000` |
| `--max-chunks` | Maximum number of chunks to process | `10` |
| `--concurrency` | Parallel import limit | `5` |

The chunked importer:
1. Reads the full file and parses it into rows
2. Splits into N chunks of `--chunk-size` rows each
3. Creates a separate DMF project for each chunk (`AUTO_IMPORT_{Entity}_{001..N}`)
4. Imports all chunks in parallel with the specified concurrency
5. Writes a report to `output/chunked-import-report.json`

### 4. Test Connectivity

Verify your credentials and D365 connectivity before running imports:

```bash
npm run test-auth
```

This tests OAuth2 token acquisition and reads the DMF project list via OData.

## Entity Mapping

The importer maps file names to D365 entity **labels** (not class names) via the `ENTITY_MAP` in `lib/file-utils.mjs`.

> **Important**: D365 DMF requires the entity **label** (e.g. `"Global address book V2"`), not the entity class name (e.g. `"DirPartyV2Entity"`). The label is the human-readable name shown in the DMF workspace UI.

### Built-in mappings

| File Prefix | D365 Entity Label |
|---|---|
| `DirPartyV2` | Global address book V2 |
| `CustomersV3` | Customers V3 |
| `CustCustomerGroup` | Customer groups |
| `LogisticsPostalAddress` | Party postal addresses |
| `LogisticsElectronicAddress` | Contact information and role relationships |
| ... | *(30+ entities — see `lib/file-utils.mjs` for the full list)* |

### Adding a new entity

1. Open `lib/file-utils.mjs`
2. Add a line to `ENTITY_MAP`:
   ```js
   'VendorsV2': 'Vendors V2',
   ```
3. Run `npm run setup-projects -- --entity VendorsV2` to create the DMF project
4. Place your `VendorsV2Staging_*.txt` file in `input/`

> **Tip**: To find the correct entity label, search in the D365 DMF workspace or use the MCP tool `d365fo_search_entities`.

## File Naming Convention

Files must follow the D365 staging table naming pattern:

```
{EntityKey}Staging_{timestamp}[_{chunk}].txt
```

| Example | Entity Key | Parsed Entity |
|---|---|---|
| `DirPartyV2Staging_202602201652.txt` | `DirPartyV2` | Global address book V2 |
| `DirPartyV2Staging_202602201652_10.txt` | `DirPartyV2` | Global address book V2 |
| `CustomersV3Staging_202602201700.txt` | `CustomersV3` | Customers V3 |

**File format requirements:**
- Encoding: **UTF-16LE** with BOM
- Delimiter: **pipe** (`|`)
- First row: **column headers** (UPPERCASE)
- Double-quoted fields are supported (including pipes inside quotes)

## Project Structure

```
d365-dmf-import/
├── .env.example               # Configuration template (safe to commit)
├── .gitignore                 # Excludes .env, node_modules, output, input
├── LICENSE                    # MIT
├── README.md                  # This file
├── package.json               # Dependencies & npm scripts
│
├── dmf-import.mjs             # Main bulk import orchestrator
├── dmf-chunked-import.mjs     # Large-file chunked parallel importer
├── dmf-setup-projects.mjs     # One-time DMF project setup
├── test-auth.mjs              # Auth & connectivity test
│
├── lib/
│   ├── d365-client.mjs        # D365 OData/DMF HTTP client (OAuth2 + all API calls)
│   ├── package-builder.mjs    # Builds .zip data packages (txt→xlsx→zip)
│   ├── file-utils.mjs         # File name parser & entity label mapping
│   └── logger.mjs             # Timestamped logging & result table display
│
├── input/                     # Place your .txt data files here
└── output/                    # Reports and temp artifacts (auto-created)
```

## Data Package Format

Each import sends a `.zip` file matching the [official Microsoft DMF package format](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/data-entities/data-management-api):

```
package.zip
├── PackageHeader.xml      # Package metadata (UTF-16LE with BOM)
├── Manifest.xml           # Entity mapping & config (UTF-16LE with BOM)
└── {EntityName}.xlsx      # Data file in Excel format
```

Key format details discovered through testing:
- `EntityField` and `XMLField` in the manifest use **UPPERCASE** column names
- `ExcelSheetName` is left **empty** (D365 auto-detects)
- `ValidationStatus` is set to `Yes`
- `PackageVersion` is `1`
- Both XML files are **UTF-16LE** encoded with BOM — matching D365 native exports

## Troubleshooting

| Problem | Solution |
|---|---|
| **"Project not found"** | Run `npm run setup-projects` to create DMF projects |
| **"Entity not in ENTITY_MAP"** | Add the entity key → label mapping in `lib/file-utils.mjs` |
| **Auth errors** | Verify `.env` credentials; ensure the app has Dynamics ERP API permission with admin consent |
| **Token timeout on large files** | Use the chunked importer (`dmf-chunked-import.mjs`) — it auto-refreshes tokens |
| **"Mapping is incorrect"** | Ensure column headers in your `.txt` file are UPPERCASE and match the D365 entity fields |
| **"Incorrect data" errors** | Check for data type mismatches; the tool auto-detects numbers but preserves leading-zero strings |
| **Pipes inside field values** | The parser handles double-quoted fields with embedded pipes (e.g. `"Value|With|Pipes"`) |
| **`zip` command not found** | Install Info-ZIP (`brew install zip` on macOS, `apt install zip` on Ubuntu) or use WSL on Windows |
| **Encoding issues** | Source files must be UTF-16LE with BOM; verify in a hex editor (starts with `FF FE`) |

## API Reference

This tool uses the following D365 DMF OData actions (all under `DataManagementDefinitionGroups`):

| Action | Purpose |
|---|---|
| `GetAzureWriteUrl` | Get a writable Azure Blob SAS URL for package upload |
| `ImportFromPackage` | Trigger a DMF import from an uploaded package |
| `GetExecutionSummaryStatus` | Poll execution status (NotRun → Executing → Succeeded/Failed) |
| `GetExecutionErrors` | Retrieve error details for a failed/partial execution |

For more details, see the [Microsoft documentation](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/data-entities/data-management-api).

## Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/my-feature`)
3. Commit your changes (`git commit -m 'Add my feature'`)
4. Push to the branch (`git push origin feature/my-feature`)
5. Open a Pull Request

### Development Notes

- All source files use **ES Modules** (`.mjs` extension, `"type": "module"` in package.json)
- HTTP calls use Node.js built-in `fetch` (no external HTTP libraries)
- The only runtime dependencies are `dotenv`, `p-limit`, and `xlsx` (SheetJS)
- ZIP creation uses the system `zip` command (avoids heavy JS zip libraries)

## License

[MIT](LICENSE)
