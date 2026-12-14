#!/usr/bin/env node
/**
 * Kept for installs that registered this file directly (`node mcp/dashboard.mjs`).
 *
 * The MCP server is now `phd mcp` (lib/mcp.mjs): a thin proxy to the dashboard's `POST /api/mcp`,
 * plus three tools that need this machine's disk. The tool table that used to live in this file
 * is gone on purpose — the dashboard owns the tools, and a second copy here was a copy that rots.
 */
import { serveMcp } from "../lib/mcp.mjs";

await serveMcp();
