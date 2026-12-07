// Starts the Blitz MCP server over stdio:  npm run mcp   (from ai/)
// An MCP client (Claude Code, Claude Desktop, ...) starts this process itself; see README.md.
// Settings: src/config.ts (ai/.env), plus BLITZ_APP_URL for receipt links. stdout is the protocol: logs go to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ConfigError, loadConfig } from '../config.ts';
import { createAskHuman, toCkb } from '../index.ts';
import { createMcpServer } from './server.ts';

const log = (line: string) => process.stderr.write(`${new Date().toISOString().slice(11, 23)} ${line}\n`);

let config;
try {
  config = loadConfig();
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  log(`[blitz-mcp] ${e.message}`);
  process.exit(2);
}

const appUrl = process.env.BLITZ_APP_URL || 'http://localhost:3000';
const server = createMcpServer(createAskHuman(config.blitz), { appUrl, log });
await server.connect(new StdioServerTransport());

const { limit } = config.blitz;
log(`[blitz-mcp] ready. Blitz engine ${config.blitz.engineUrl}, AI wallet ${config.blitz.nodeRpcUrl}, receipts on ${appUrl}`);
for (const note of config.notes) log(`[blitz-mcp] ${note}`);
log(`[blitz-mcp] spending limit: ${toCkb(limit.maxPerPayment)} CKB per payment, ${toCkb(limit.maxPerWindow)} CKB per hour (in this process only)`);
