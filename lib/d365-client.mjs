/**
 * D365 Finance & Operations - OData/DMF HTTP Client
 *
 * Handles authentication (OAuth2 client credentials via plain fetch)
 * and all DMF Package API calls.
 *
 * Zero heavy dependencies — uses only Node.js built-in fetch.
 */

import fs from 'node:fs';
import { logger } from './logger.mjs';

export class D365Client {
  #config;
  #accessToken;
  #tokenExpiresAt = 0;

  constructor(config) {
    this.#config = config;
  }

  // ── Authentication (plain OAuth2 client_credentials) ──────────────────────

  async authenticate() {
    const tokenUrl = `https://login.microsoftonline.com/${this.#config.tenantId}/oauth2/v2.0/token`;

    const body = new URLSearchParams({
      grant_type:    'client_credentials',
      client_id:     this.#config.clientId,
      client_secret: this.#config.clientSecret,
      scope:         `${this.#config.d365BaseUrl}/.default`,
    });

    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`OAuth2 token request failed ${res.status}: ${text.slice(0, 500)}`);
    }

    const json = await res.json();
    this.#accessToken = json.access_token;
    // expires_in is in seconds; store absolute timestamp in ms
    this.#tokenExpiresAt = Date.now() + (json.expires_in * 1000);
    return this.#accessToken;
  }

  async #ensureAuth() {
    // Refresh if token expires within 5 minutes
    if (Date.now() > this.#tokenExpiresAt - 300_000) {
      await this.authenticate();
    }
  }

  // ── HTTP helpers ──────────────────────────────────────────────────────────

  async #fetch(urlPath, options = {}) {
    await this.#ensureAuth();

    const url = `${this.#config.d365BaseUrl}${urlPath}`;
    const response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.#accessToken}`,
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Accept: 'application/json',
        ...options.headers,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`D365 API ${response.status}: ${body.slice(0, 500)}`);
    }

    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  async #postAction(actionName, body = {}) {
    return this.#fetch(
      `/data/DataManagementDefinitionGroups/Microsoft.Dynamics.DataEntities.${actionName}`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  }

  // ── DMF Package API Methods ───────────────────────────────────────────────

  /**
   * Get a writable Azure Blob URL with embedded SAS token.
   * @param {string} uniqueFileName
   * @returns {{ BlobId: string, BlobUrl: string }}
   */
  async getAzureWriteUrl(uniqueFileName) {
    const result = await this.#postAction('GetAzureWriteUrl', { uniqueFileName });
    // Response value is a JSON string that needs to be parsed
    return JSON.parse(result.value);
  }

  /**
   * Upload a file to the Azure Blob URL via HTTP PUT.
   * @param {string} blobUrl - SAS URL from GetAzureWriteUrl
   * @param {string} filePath - Local path to the .zip package
   */
  async uploadToBlob(blobUrl, filePath) {
    const fileBuffer = fs.readFileSync(filePath);

    let response;
    try {
      response = await fetch(blobUrl, {
        method: 'PUT',
        headers: {
          'x-ms-blob-type': 'BlockBlob',
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(fileBuffer.length),
        },
        body: fileBuffer,
      });
    } catch (err) {
      throw new Error(`Blob upload network error: ${err.message} (URL length: ${blobUrl.length})`);
    }

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Blob upload failed ${response.status}: ${body.slice(0, 300)}`);
    }
  }

  /**
   * Trigger a DMF import from a previously uploaded data package.
   * @returns {string} executionId
   */
  async importFromPackage({ packageUrl, definitionGroupId, executionId, execute, overwrite, legalEntityId }) {
    const result = await this.#postAction('ImportFromPackage', {
      packageUrl,
      definitionGroupId,
      executionId,
      execute,
      overwrite,
      legalEntityId,
    });
    return result.value;
  }

  /**
   * Poll GetExecutionSummaryStatus until terminal state.
   * Possible statuses: Unknown, NotRun, Executing, Succeeded, PartiallySucceeded, Failed, Canceled
   * @returns {string} final status
   */
  async pollExecutionStatus(executionId, intervalMs = 10000, maxAttempts = 360) {
    const terminalStates = new Set([
      'Succeeded', 'PartiallySucceeded', 'Failed', 'Canceled',
    ]);

    for (let i = 0; i < maxAttempts; i++) {
      const result = await this.#postAction('GetExecutionSummaryStatus', { executionId });
      const status = result.value;

      if (terminalStates.has(status)) {
        return status;
      }

      // Log every 3rd poll (i.e. every ~30s with 10s interval)
      if (i % 3 === 0) {
        const elapsed = ((i + 1) * intervalMs / 1000).toFixed(0);
        logger.info(`  ⏳ Status: ${status} (${elapsed}s elapsed, poll ${i + 1}/${maxAttempts})`);
      }
      await sleep(intervalMs);
    }

    throw new Error(`Timed out waiting for execution ${executionId} after ${maxAttempts} polls`);
  }

  /**
   * Get the list of execution errors for a given execution ID.
   * @returns {string[]} array of error messages
   */
  async getExecutionErrors(executionId) {
    try {
      const result = await this.#postAction('GetExecutionErrors', { executionId });
      if (result.value) {
        // The API returns a JSON-encoded string of errors
        const parsed = typeof result.value === 'string'
          ? JSON.parse(result.value)
          : result.value;
        return Array.isArray(parsed) ? parsed : [String(parsed)];
      }
      return [];
    } catch {
      return ['Unable to retrieve execution errors'];
    }
  }

  /**
   * Get per-entity execution status list.
   * @returns {string[]}
   */
  async getEntityExecutionStatusList(executionId) {
    try {
      const result = await this.#postAction('GetEntityExecutionSummaryStatusList', { executionId });
      return result.value || [];
    } catch {
      return [];
    }
  }

  /**
   * Get the URL to view execution summary in D365 UI.
   * @returns {string}
   */
  async getExecutionSummaryPageUrl(executionId) {
    try {
      const result = await this.#postAction('GetExecutionSummaryPageUrl', { executionId });
      return result.value || '';
    } catch {
      return '';
    }
  }

  // ── Entity Management (for project setup) ─────────────────────────────────

  /**
   * Create a DMF Definition Group (data project).
   * @param {string} definitionGroupId - Project name
   * @param {Object} extra - Additional fields (OperationType, ProjectCategory, Description, etc.)
   */
  async createDefinitionGroup(definitionGroupId, extra = {}) {
    return this.#fetch('/data/DataManagementDefinitionGroups', {
      method: 'POST',
      body: JSON.stringify({
        Name: definitionGroupId,
        ...extra,
      }),
    });
  }

  /**
   * Create a DMF Definition Group Detail (entity mapping in project).
   * @param {string} definitionGroupId - Project name
   * @param {string} entityName - D365 entity CLASS name (e.g. "DirPartyV2Entity")
   * @param {Object} extra - Additional fields (SourceFormat, AutoGenerateMapping, etc.)
   */
  async createDefinitionGroupDetail(definitionGroupId, entityName, extra = {}) {
    return this.#fetch('/data/DataManagementDefinitionGroupDetails', {
      method: 'POST',
      body: JSON.stringify({
        DefinitionGroupId: definitionGroupId,
        EntityName: entityName,
        ...extra,
      }),
    });
  }

  /**
   * Check if a DMF project exists.
   */
  async definitionGroupExists(name) {
    try {
      const result = await this.#fetch(
        `/data/DataManagementDefinitionGroups('${encodeURIComponent(name)}')`
      );
      return !!result;
    } catch {
      return false;
    }
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
