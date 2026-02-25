#!/usr/bin/env node

/**
 * Quick auth + connectivity test for D365 F&O.
 *
 * Tests:
 *   1. OAuth2 token acquisition
 *   2. OData endpoint reachability (reads DataManagementDefinitionGroups)
 */

import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CONFIG = {
  d365BaseUrl:   process.env.D365_BASE_URL,
  tenantId:      process.env.AZURE_TENANT_ID,
  clientId:      process.env.AZURE_CLIENT_ID,
  clientSecret:  process.env.AZURE_CLIENT_SECRET,
};

async function main() {
  console.log('── D365 Auth & Connectivity Test ──\n');
  console.log(`  D365 URL  : ${CONFIG.d365BaseUrl}`);
  console.log(`  Tenant    : ${CONFIG.tenantId}`);
  console.log(`  Client ID : ${CONFIG.clientId}`);
  console.log(`  Secret    : ${CONFIG.clientSecret ? '***' + CONFIG.clientSecret.slice(-4) : '(empty!)'}\n`);

  // 1. Get token
  console.log('1️⃣  Requesting OAuth2 token...');
  const tokenUrl = `https://login.microsoftonline.com/${CONFIG.tenantId}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    grant_type:    'client_credentials',
    client_id:     CONFIG.clientId,
    client_secret: CONFIG.clientSecret,
    scope:         `${CONFIG.d365BaseUrl}/.default`,
  });

  const tokenRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!tokenRes.ok) {
    const err = await tokenRes.text();
    console.error(`\n❌ Token request failed (${tokenRes.status}):\n${err}`);
    process.exit(1);
  }

  const tokenData = await tokenRes.json();
  console.log(`   ✅ Token acquired (expires in ${tokenData.expires_in}s)\n`);

  // 2. Test OData endpoint
  console.log('2️⃣  Testing OData endpoint...');
  const odataUrl = `${CONFIG.d365BaseUrl}/data/DataManagementDefinitionGroups?$top=3&$select=Name,Description,OperationType`;

  const odataRes = await fetch(odataUrl, {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
  });

  if (!odataRes.ok) {
    const err = await odataRes.text();
    console.error(`\n❌ OData request failed (${odataRes.status}):\n${err.slice(0, 500)}`);
    process.exit(1);
  }

  const odataData = await odataRes.json();
  const count = odataData.value?.length ?? 0;
  console.log(`   ✅ OData works — found ${count} DMF project(s)\n`);

  if (count > 0) {
    for (const p of odataData.value) {
      console.log(`   • "${p.Name}" (${p.Description || 'no description'})`);
    }
  }

  console.log('\n🎉 All checks passed — ready to import!\n');
}

main().catch(err => {
  console.error(`\n💥 ${err.message}`);
  process.exit(1);
});
