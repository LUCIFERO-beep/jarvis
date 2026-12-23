import { mcpServers } from '../memory/store.js';
import { connectServer, disconnectServer, listConnections, callTool, toolMeta } from '../mcp/manager.js';

/**
 * KiCad MCP (kicad-mcp-pro via uvx) as a J.A.R.V.I.S feature.
 *
 * The server is registered in the normal MCP server table, so it also appears in
 * the MCP panel and can be connected/disconnected by hand. "connect MCP with KiCad,
 * design a PCB" is handled by ensureKiCad() + designProject() in the features index.
 */
export const KICAD_ARGS = ['--from', 'kicad-mcp-pro', 'kicad-mcp-pro', 'serve', '--transport', 'stdio', '--profile', 'full', '--mode', 'write'];

const isKicad = (s) => s && (/^kicad\b/i.test(s.name || '') || /kicad-mcp-pro|kicad_mcp/i.test([s.command, ...(s.args || [])].join(' ')));

/** Find or register the KiCad MCP server, enable it, and connect it if needed. */
export async function ensureKicad() {
  let server = mcpServers.list().find(isKicad);
  if (!server) server = mcpServers.add({ name: 'KiCad MCP', transport: 'stdio', command: 'uvx', args: KICAD_ARGS, env: {} });
  if (!server.enabled) mcpServers.setEnabled(server.id, true);
  const existing = listConnections().find(c => c.id === server.id);
  if (existing?.live) return { server, live: true, toolCount: existing.toolCount };
  await connectServer(server.id);
  const after = listConnections().find(c => c.id === server.id);
  return { server: mcpServers.get(server.id) || server, live: Boolean(after?.live), toolCount: after?.toolCount || 0 };
}

/** Disconnect the KiCad MCP server (keeps its registration). */
export function disconnectKicad() {
  const server = mcpServers.list().find(isKicad);
  if (!server) return { ok: false, error: 'KiCad MCP is not registered yet' };
  disconnectServer(server.id);
  return { ok: true, id: server.id };
}

/** MCP CallToolResult -> plain text (content items joined). */
export function mcpText(res) {
  if (!res) return '';
  if (typeof res === 'string') return res;
  if (Array.isArray(res.content)) return res.content.map(c => c.type === 'text' ? c.text : c.type === 'image' ? '[image]' : JSON.stringify(c)).join('\n');
  if (typeof res.text === 'string') return res.text;
  try { return JSON.stringify(res); } catch { return String(res); }
}

/**
 * A KiCad/MCP tool is read-only when the server advertises readOnlyHint (and not
 * destructiveHint); unknown tools are treated as writes so they go through approval.
 */
export function isMcpToolSafe(serverId, toolName) {
  const meta = toolMeta(serverId, toolName);
  const a = meta?.annotations || {};
  if (a.destructiveHint === true) return false;
  if (a.readOnlyHint === true) return true;
  // Names that are queries by convention even when the server omits annotations.
  return /^(?:project_(?:get|design_workflow|validate|infer|quality_gate|release_readiness|signoff_report|gate_trend|list)|kicad_(?:get|list|inspect)\w*|(?:pcb|sch|lib|dfm|drc|erc|export)_(?:get|list|check|validate|inspect|run_drc|run_erc|bom|netlist|report|waiver|query|find|recommend|search)\w*)$/i.test(toolName || '') && !/_(?:add|create|remove|delete|set|write|apply|update|place|route|build|generate|sync|import|fix|embed|extract|move|rotate)\b/i.test(toolName || '');
}

/** True when an mcp_call would only read state. Resolves the server by id or name, so
    "mcp_call {server: 'kicad', tool: 'pcb_get_...'}" is recognised as read-only. */
export function isMcpCallReadOnly(server, tool) {
  const wanted = String(server || '').trim().toLowerCase();
  if (!wanted) return isMcpToolSafe('', tool);
  const live = [...listConnections(), ...mcpServers.list()].find(s => s.id.toLowerCase() === wanted || String(s.name || '').toLowerCase() === wanted);
  return isMcpToolSafe(live ? live.id : server, tool);
}

/** One MCP tools/call; returns text + error flag. */
export async function callKicadTool(serverId, tool, args = {}) {
  const res = await callTool(serverId, tool, args || {});
  return { text: mcpText(res), isError: Boolean(res && res.isError) };
}
