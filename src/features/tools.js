import { buildTarget, buildSearch, openUrl, launchApp } from './apps.js';
import { mcpServers } from '../memory/store.js';
import { listConnections, callTool } from '../mcp/manager.js';
import { ensureKicad, callKicadTool } from './kicad.js';
import { status as skydiveStatus, probeSkydive, saveSkydive, loadSkydive, run as skydiveRun } from '../skydive/index.js';

/**
 * Tools for the built-in features (Web, Apps, MCP, Skydive, Automation).
 * They are all side-effecting, so they are "dangerous": Computer Safe Guard asks,
 * Lockdown refuses, No Restriction and Sharingan run them straight away.
 */

function mcpServerId(server) {
  const wanted = String(server || '').trim();
  if (!wanted) return null;
  const list = mcpServers.list();
  const hit = list.find(s => s.id === wanted) || list.find(s => s.name.toLowerCase() === wanted.toLowerCase());
  return hit ? hit.id : null;
}

export const featureTools = [
  {
    name: 'browser', dangerous: true,
    description: 'Open the default web browser on a site, a URL, or a search: {site?: "youtube", query?: "iron man", url?: "https://..."}. site+query searches that site (site alone opens its home page); query alone searches Google.',
    params: { url: 'string?', site: 'string?', query: 'string?' },
    async run({ url, site, query } = {}) {
      let t;
      if (url) t = buildTarget({ url });
      else if (query) t = buildSearch(site || 'google', query);
      else t = buildTarget({ site: site || 'google' });
      const r = await openUrl(t.url);
      return r.ok ? { ok: true, url: t.url, site: t.site || null, label: t.label, query: t.query || null } : r;
    },
  },
  {
    name: 'app_open', dangerous: true,
    description: 'Launch an installed Windows app (Start menu or StartApps) by its friendly name, e.g. "Google Chrome", "KiCad 10.0", "Notepad", "Visual Studio Code", "File Explorer". Fails honestly with a list hint when no such app is installed.',
    params: { name: 'string' },
    async run({ name } = {}) { return launchApp(name); },
  },
  {
    name: 'mcp_call', dangerous: true,
    description: 'Call a tool on a connected MCP server: {server: "kicad", tool: "<tool name>", args: {…}}. KiCad MCP Pro tools drive real KiCad projects (kicad_create_new_project, sch_build_circuit, pcb_sync_from_schematic, pcb_auto_place_by_schematic, pcb_set_board_outline_file, project_quality_gate, export_bom, ...). Read the tool result and fix validation errors before continuing.',
    params: { server: 'string?', tool: 'string', args: 'object?' },
    async run({ server, tool, args = {} } = {}) {
      if (!tool) return { ok: false, error: 'mcp_call needs a tool name' };
      let id = mcpServerId(server);
      if (!id && (!server || /kicad/i.test(server))) {
        try { const k = await ensureKicad(); id = k.server.id; }
        catch (e) { return { ok: false, error: 'KiCad MCP is not available: ' + e.message }; }
      }
      if (!id) return { ok: false, error: `No MCP server named "${server || '?'}" is registered. Registered: ${mcpServers.list().map(s => s.name).join(', ') || '(none)'}` };
      const live = listConnections().find(c => c.id === id && c.live);
      if (!live) {
        try { await import('../mcp/manager.js').then(m => m.connectServer(id)); }
        catch (e) { return { ok: false, error: `MCP server is not connected: ${e.message}` }; }
      }
      const res = await callKicadTool(id, tool, args || {});
      const out = { ok: !res.isError, server: id, tool, text: String(res.text || '').slice(0, 12000), isError: res.isError };
      if (res.isError) out.error = String(res.text || 'MCP tool failed').slice(0, 600);
      return out;
    },
  },
  {
    name: 'skydive_call', dangerous: true,
    description: 'Skydive feature: {action: "status"|"probe"|"run"|"configure", task?, baseUrl?, enabled?}. "run" sends the task to the OpenSkydive REST bridge when reachable, otherwise to the installed OpenSkydive brain natively (its CLI agent loop + a local Ollama vision model); only if neither exists does the normal agent loop run it.',
    params: { action: 'string', task: 'string?', baseUrl: 'string?', enabled: 'boolean?' },
    async run({ action = 'status', task, baseUrl, enabled } = {}) {
      if (action === 'status') { const s = skydiveStatus(); return { ok: true, reachable: s.lastProbe?.reachable || false, baseUrl: s.baseUrl, enabled: s.enabled, native: s.native, lastProbe: s.lastProbe || null }; }
      if (action === 'probe') { const s = await probeSkydive(); return { ok: true, reachable: Boolean(s.lastProbe?.reachable), baseUrl: s.baseUrl, native: s.native, capabilities: s.capabilities || [] }; }
      if (action === 'configure') {
        const cfg = { ...loadSkydive(), ...(baseUrl ? { baseUrl } : {}), ...(typeof enabled === 'boolean' ? { enabled } : {}) };
        const s = saveSkydive(cfg);
        return { ok: true, baseUrl: s.baseUrl, enabled: s.enabled };
      }
      if (action === 'run') {
        const t = String(task || '').trim();
        if (!t) return { ok: false, error: 'skydive_call run needs a task' };
        const s = skydiveStatus();
        const rest = Boolean(s.enabled && s.lastProbe?.reachable);
        if (rest || s.native?.available) {
          try {
            const r = await skydiveRun({ task: t });
            if (r.via === 'skydive') return { ok: r.ok, via: r.via, result: r.result };
            if (r.via === 'openskydive-native') {
              if (r.noModel) return { ok: false, local: true, error: r.error };
              if (r.ok) return { ok: true, via: r.via, result: r.summary || r.text, model: r.model, turns: r.turns, commands: r.commands, native: true, ms: r.ms };
              return { ok: false, native: true, via: r.via, error: r.error || `OpenSkydive stopped (${r.status || 'failed'})`, result: r.summary || '', model: r.model, turns: r.turns, commands: r.commands, ms: r.ms };
            }
            // Local single-shot bridge result (no OpenSkydive brain executed anything).
            return { ok: false, local: true, error: 'No OpenSkydive engine could execute the task (bridge + native runner unavailable).' };
          } catch (e) { return { ok: false, native: true, error: 'OpenSkydive run failed: ' + e.message }; }
        }
        return { ok: false, error: 'OpenSkydive is not enabled/reachable and no local OpenSkydive install was found; run the task through the normal agent loop instead.', local: true };
      }
      return { ok: false, error: `unknown skydive action: ${action}` };
    },
  },
  {
    name: 'automation', dangerous: false,
    description: 'Automation feature: {action: "add"|"list"|"cancel"|"run", task?, when?: {in: "10 minutes"| at: "6:30 pm" | every: "1 day", at?: "8 am"}, repeat?, id?}. "add" schedules task to run later as a normal chat turn; "list"/"cancel"/"run" manage schedules.',
    params: { action: 'string', task: 'string?', when: 'object?', repeat: 'boolean?', id: 'string?' },
    async run(args = {}) {
      // Loaded lazily so the scheduler (which dynamically imports the orchestrator) has no cycle at module init.
      const { addAutomation, listAutomations, removeAutomation, runAutomationNow, formatWhen } = await import('./scheduler.js');
      const action = String(args.action || 'list').toLowerCase();
      if (action === 'list') return { ok: true, automations: listAutomations().map(a => ({ id: a.id, name: a.name, task: a.task, nextAt: a.nextAt, when: formatWhen(a.nextAt), repeat: a.repeat, enabled: a.enabled })) };
      if (action === 'add') {
        const item = addAutomation({ task: args.task, when: args.when || { text: args.when }, name: args.name, repeat: args.repeat });
        return { ok: true, automation: { id: item.id, name: item.name, task: item.task, nextAt: item.nextAt, when: formatWhen(item.nextAt), repeat: item.repeat } };
      }
      if (action === 'cancel') {
        const list = listAutomations();
        const target = String(args.id || args.task || '').trim();
        const hit = list.find(a => a.id === target || a.name.toLowerCase().includes(target.toLowerCase()));
        if (!target || !hit) return { ok: false, error: target ? `no automation matches "${target}"` : 'cancel needs an id or name' };
        removeAutomation(hit.id);
        return { ok: true, cancelled: hit.id, name: hit.name };
      }
      if (action === 'run') {
        const id = String(args.id || '').trim();
        if (!id) return { ok: false, error: 'run needs an automation id' };
        const r = await runAutomationNow(id);
        return { ok: true, id, result: r.result };
      }
      return { ok: false, error: `unknown automation action: ${action}` };
    },
  },
];

export default featureTools;
