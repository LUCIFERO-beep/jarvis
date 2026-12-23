import fs from 'node:fs';
import path from 'node:path';
import { paths, Settings, log } from '../config.js';
import { toolRegistry, riskOf } from '../automation/tools.js';
import { requestApproval } from '../core/approvals.js';
import { modeOf, tierOf, approvalNeeded, routineTool } from '../core/safety.js';
import { buildTarget, buildSearch, openUrl, listInstalledApps, matchApp, launchResolved, launchApp, matchVideoEditor, videoEditorCandidates, resolveSite, siteLabel, SITES } from './apps.js';
import { ensureKicad, callKicadTool, disconnectKicad, KICAD_ARGS, isMcpCallReadOnly } from './kicad.js';
import { searchSkills, installFromRegistry, parseSkillRef } from '../skills/registry.js';
import { listSkills } from '../skills/manager.js';
import { addAutomation, listAutomations, removeAutomation, parseWhen, formatWhen } from './scheduler.js';
import { status as skydiveStatus, saveSkydive, loadSkydive, run as skydiveRun, activity as skydiveActivity, ollamaModels, pickVisionModel } from '../skydive/index.js';
import { mcpServers } from '../memory/store.js';
import { listConnections, connectServer } from '../mcp/manager.js';

/* ======================================================================
 * Features, not modes
 *
 * Automation, Skydive, Computer, Skills and MCP are capabilities J.A.R.V.I.S
 * invokes from a plain request ("open youtube and search iron man", "design a
 * pcb with kicad", "remind me in 10 minutes ..."). detectFeature() recognises
 * those requests deterministically before any model runs, so they work even
 * when the language model is tiny or offline. Everything else stays a normal
 * chat turn with the feature tools available for the model to call.
 * ==================================================================== */

/* --------------------------- detection helpers --------------------------- */

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Strip a leading name/greeting and filler from a request. */
export function stripLead(input) {
  let s = clean(String(input || ''));
  // Voice transcripts often arrive wrapped in conversational chatter ("Yes, can you hear me
  // open YouTube and search ..."). Peel those lead-ins until nothing more comes off.
  const LEAD = [
    /^(?:yes|yeah|yep|yup|no|nope|ok(?:ay)?|alright|all\s+right|sure|well|so|um+|uh+|hmm+|right|good|great|thanks|thank\s+you|listen)\b[\s,!.;:-]*/i,
    /^(?:hey|hi|hello|ok(?:ay)?)?[\s,]*jarvis\b[\s,!.:;-]*/i,
    /^(?:hey|hi|hello)\b[\s,!.:;-]*/i,
    /^(?:can\s+you|could\s+you|would\s+you|will\s+you|do\s+you|did\s+you)\s+(?:hear|see)\s+me\b[\s,!.;?¿:-]*/i,
    /^(?:are\s+you\s+(?:there|listening|awake|ready|ok(?:ay)?|alive)|you\s+there|did\s+you\s+hear\s+(?:me|that)|can\s+you\s+understand\s+me)\b[\s,!.;?¿:-]*/i,
    /^(?:please|kindly|can\s+you|could\s+you|would\s+you|will\s+you|i\s+want\s+you\s+to|i'd\s+like\s+you\s+to|help\s+me|go\s+ahead\s+and|now)\b[\s,]*/i,
  ];
  for (let round = 0; round < 6; round++) {
    const before = s;
    for (const re of LEAD) s = clean(s.replace(re, ''));
    if (s === before) break;
  }
  return s;
}

const OPEN_VERB_RE = /^(?:open|launch|start|run|go\s+to|goto|navigate\s+to|visit|browse\s+to|pull\s+up|bring\s+up|show\s+me|take\s+me\s+to|load|play)\b[\s,:]*/i;
const SEARCH_LEAD_RE = /^(?:search|find|look\s*up|lookup|google|browse|search\s+for)\b[\s,:]*/i;
const APP_SUFFIX_RE = /\s+(?:for\s+me|please|now|app|application|program|window)\s*$/i;
const BROWSER_NAME_RE = /^(?:chrome|google\s+chrome|edge|microsoft\s+edge|brave|brave\s+browser|firefox|mozilla\s+firefox|opera|vivaldi|browser|web\s+browser|the\s+browser|default\s+browser)$/i;

/** "open <what>" remainder -> browser target | app | video editor | null. */
export function parseOpen(rest) {
  let r = clean(rest).replace(/[.!?]+$/, '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
  if (!r) return null;
  // drop trailing politeness and "in <browser>" clauses (Chrome/Edge/Brave all share the default browser URL)
  r = r.replace(/[\s,]+(?:in|on|with|using)\s+(?:the\s+)?(?:my\s+)?(?:default\s+)?(?:chrome|google\s+chrome|edge|microsoft\s+edge|brave|brave\s+browser|firefox|mozilla\s+firefox|opera|vivaldi|browser|web\s+browser)(?:\s+browser)?\s*$/i, '');
  r = r.replace(APP_SUFFIX_RE, '').trim();
  if (!r) return null;

  // "youtube and search iron man", "youtube and find iron man videos", "youtube and play <thing>"
  let m = r.match(/^(.+?)\s+and\s+(?:then\s+)?(?:search(?:\s+for)?|find|look\s*up|lookup|play|watch)\s+(.+)$/i);
  if (m) {
    const site = resolveSite(m[1]) || resolveSite(siteOfPhrase(m[1]));
    if (site) return { kind: 'site_search', site, query: cleanQuery(m[2]) };
  }
  // "search youtube for iron man", "open youtube to search iron man"
  m = r.match(/^(?:search|find|look\s*up|lookup)\s+(.+?)\s+(?:for|about)\s+(.+)$/i);
  if (m) {
    const site = resolveSite(siteOfPhrase(m[1]));
    if (site) return { kind: 'site_search', site, query: cleanQuery(m[2]) };
    return { kind: 'site_search', site: 'google', query: cleanQuery(m[1] + ' ' + m[2]) };
  }
  // "search google for x" / "search for x" / "search x"
  m = r.match(/^(?:search|look\s*up|lookup|find)\s+(.+)$/i);
  if (m) {
    let q = m[1];
    const sf = q.match(/^(.+?)\s+for\s+(.+)$/i);
    if (sf && resolveSite(siteOfPhrase(sf[1]))) return { kind: 'site_search', site: resolveSite(siteOfPhrase(sf[1])), query: cleanQuery(sf[2]) };
    const site = resolveSite(siteOfPhrase(q));
    if (site) return { kind: 'site_visit', site };
    return { kind: 'site_search', site: 'google', query: cleanQuery(q) };
  }
  m = r.match(/^google\s+(.+)$/i);
  if (m) return { kind: 'site_search', site: 'google', query: cleanQuery(m[1]) };
  // "youtube search iron man" / "youtube: iron man" / "iron man on youtube"
  m = r.match(/^(.+?)\s*[:\-]\s+(.+)$/);
  if (m && resolveSite(siteOfPhrase(m[1]))) return { kind: 'site_search', site: resolveSite(siteOfPhrase(m[1])), query: cleanQuery(m[2]) };
  m = r.match(/^(.+?)\s+(?:on|in)\s+(?:the\s+)?([a-z][a-z0-9 .]*)$/i);
  if (m && resolveSite(siteOfPhrase(m[2]))) return { kind: 'site_search', site: resolveSite(siteOfPhrase(m[2])), query: cleanQuery(m[1]) };
  // plain site name or URL
  const site = resolveSite(siteOfPhrase(r));
  if (site && !looksLikeUrl(r)) return { kind: 'site_visit', site };
  if (looksLikeUrl(r)) return { kind: 'url', url: r };
  return { kind: 'app', name: r };
}

function siteOfPhrase(s) {
  return clean(s).replace(/^(?:the|my)\s+/i, '').replace(/\s+(?:website|site|web\s*site|webpage|web\s*page|page|app|dot\s+com)\s*$/i, '').replace(/\.(?:com|in|org|net|io|sh)$/i, '').trim();
}

export function looksLikeUrl(s) {
  const t = clean(s);
  if (/^https?:\/\//i.test(t)) return true;
  if (/^www\.[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(t)) return true;
  if (/^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/\S*)?$/i.test(t)) return true;
  // domain.tld with no spaces (youtube.com, docs.google.com/x)
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(?::\d+)?(?:\/\S*)?$/i.test(t) && !/^\d+(\.\d+)+$/.test(t);
}

/** Trim filler around a spoken search query ("iron man trailer for me" -> "iron man trailer"). */
export function cleanQuery(q) {
  return clean(String(q || '').replace(/^["'“”]+|["'“”]+$/g, '').replace(/[\s,]+(?:for\s+me|please|right\s+now|now)\s*$/i, '')).replace(/[.!?]+$/, '').trim();
}

export function parseEffect(rest) {
  const text = clean(rest).replace(/[.!?]+$/, '');
  const mEd = text.match(/\b(capcut|davinci(?:\s+resolve)?|resolve|shotcut|openshot|clipchamp|filmora|vegas(?:\s+pro)?|premiere(?:\s+pro)?|kdenlive|hitfilm|movavi|videopad|video\s*pad|vsdc|lightworks)\b/i);
  let effect = null;
  let m = text.match(/\b(?:put|place|drop|apply|add|use)\s+(?:this|that|the|a|an)?\s*([a-z0-9 +\-]{0,36}?)\s*effect\b/i);
  if (m) effect = clean(m[1] || '') || null;
  if (!effect) {
    m = text.match(/\b(?:put|place|drop|apply|add)\s+(?:a\s+|an\s+|the\s+)?([a-z0-9 +\-]{1,32}?)\s+(?:effect|filter|transition|overlay|color\s*grade|caption|sticker)\b/i);
    if (m) effect = clean(m[1] || '') || null;
  }
  if (!effect) {
    m = text.match(/\b(?:put|place|drop|apply|add)\s+(?:a\s+|an\s+|the\s+)?([a-z0-9 +\-]{1,32}?)\s+(?:here|on\s+this|to\s+this|on\s+the\s+(?:clip|video|footage|timeline))\b/i);
    if (m) effect = clean(m[1] || '') || null;
  }
  return { kind: 'video_effect', effect, editor: mEd ? mEd[1] : null, text };
}

/* ------------------------------- detection ------------------------------- */

/**
 * Pure detector. Returns a feature request object or null. `settings` is optional
 * (used only for things that vary by configuration).
 */
export function detectFeature(input, settings) {
  const original = clean(input);
  if (!original || original.length > 600) return null;
  const t = stripLead(original);
  if (!t) return null;

  /* --- video editor effect: "open video editor put this effect here" --- */
  if (/\bvideo\s*editor\b/i.test(t) || /\b(?:premiere|after\s*effects|davinci|capcut|filmora|openshot|shotcut|clipchamp|kdenlive|hitfilm|vegas)\b/i.test(t)) {
    if (/\b(?:open|launch|start|put|place|add|apply|edit|cut|trim|export|render|effect|transition|filter|clip|timeline)\b/i.test(t) || /\b(?:open|launch|start|run)\b/i.test(t)) {
      if (!/\b(?:what|how|which|why|teach|explain|tutorial|tips)\b/i.test(t)) return parseEffect(t);
    }
  }

  /* --- MCP: KiCad / "design a pcb" / connect MCP --- */
  const mentionsMcp = /\bmcp\b/i.test(t);
  const kicad = /\b(?:kicad|pcb(?:new|\s+design|\s+layout|\s+board)?|circuit\s+board|schematic)\b/i.test(t);
  const designVerb = /\b(?:design|create|make|build|layout|route|draw|start|new|develop|fabricate)\b/i.test(t);
  const connectVerb = /\b(?:connect|link|hook(?:\s*up)?|attach|set\s*up|setup|add|integrate|use|enable|plug(?:\s*in)?|mount|configure)\b/i.test(t);
  // Disconnect comes first: "disconnect mcp kicad" must not read as a connect request.
  if (mentionsMcp && /\b(?:disconnect|remove|delete|drop|unlink)\b[^.?!]*\bkicad\b/i.test(t)) return { kind: 'mcp_disconnect', server: 'kicad' };
  if (/\b(?:design|create|make|build)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+|my\s+)?(?:new\s+)?(?:pcb|printed\s+circuit\s+board|circuit\s+board|circuit|board|schematic)\b/i.test(t) || /\bdesign\s+(?:a\s+|an\s+|the\s+)?pcb\b/i.test(t)) {
    return { kind: 'kicad_design', description: designDescription(t) };
  }
  if (kicad && (mentionsMcp ? connectVerb : (designVerb && /\b(?:pcb|circuit|schematic|board)\b/i.test(t)))) {
    if (designVerb && /\b(?:pcb|circuit|schematic|board)\b/i.test(t) && !/^\s*(?:connect|link|hook|attach|set\s*up|setup|add|integrate|enable|plug|mount|configure)/i.test(t)) return { kind: 'kicad_design', description: designDescription(t) };
    return { kind: 'mcp_connect', server: 'kicad', text: t };
  }
  if (mentionsMcp) {
    if (/\b(?:disconnect|remove|delete|drop|unlink)\b[^.?!]*\bkicad\b/i.test(t)) return { kind: 'mcp_disconnect', server: 'kicad' };
    if (/\b(?:list|show|status|what|which|how\s+many|available|connected)\b/i.test(t) && !connectVerb) return { kind: 'mcp_list' };
    if (connectVerb) {
      if (kicad) return { kind: 'mcp_connect', server: 'kicad', text: t };
      return { kind: 'mcp_unknown', text: t };
    }
    if (/\b(?:mcp|tools?)\b/i.test(t)) return { kind: 'mcp_list' };
  }

  /* --- skills.sh registry --- */
  const mentionsRegistry = /\bskills?\.sh\b|\bskill\.sh\b/i.test(t);
  const mentionsSkillWord = /\bskills?\b/i.test(t);
  if (mentionsRegistry || (mentionsSkillWord && /\b(?:search|find|install|add|get|grab|download|pull|fetch|browse|look\s*up|recommend|suggest)\b/i.test(t) && /\b(?:from|on|in|at)\s+(?:the\s+)?(?:skills?\.sh|skill\.sh|skills?\s+(?:website|registry|site|library|marketplace|store))\b/i.test(t))) {
    if (/\b(?:search|find|look\s*up|browse|recommend|suggest|show\s+me|list|what(?:'s| is| are)|discover)\b/i.test(t) && !/\b(?:install|add|get|grab|download|pull|fetch)\b/i.test(t)) {
      return { kind: 'skills_search', query: cleanSkillQuery(t) };
    }
    if (/\b(?:install|add|get|grab|download|pull|fetch)\b/i.test(t)) {
      return { kind: 'skills_install', query: cleanSkillQuery(t) };
    }
    if (/\b(?:list|show|installed|my|what)\b/i.test(t)) return { kind: 'skills_list' };
  }
  if (/\bskills?(?:\.sh)?\s+(?:search|find)\b/i.test(t) || /^search\s+skills?\.sh\b/i.test(t)) return { kind: 'skills_search', query: cleanSkillQuery(t) };

  /* --- skydive --- */
  if (/\b(?:sky\s*dive|openskydive)\b/i.test(t)) {
    const rest = clean(t.replace(/^[^.?!]*?\b(?:sky\s*dive|openskydive)\b[\s,:,-]*/i, ''));
    if (/\b(?:status|health|check|probe|ready|configured|connected|reachable|connection)\b/i.test(t) && !/\b(?:run|execute|delegate|send|ask)\b/i.test(rest)) return { kind: 'skydive_status', probe: /\bprobe\b/i.test(t) };
    if (/\b(?:run|execute|delegate|send|hand\s*off|assign|ask|have)\b/i.test(t) || rest) {
      const task = clean(rest.replace(/^(?:to\s+)?(?:run|execute|delegate|send|hand\s*off|assign)\b[\s,:]*/i, '')) || clean(t);
      return { kind: 'skydive_run', task };
    }
    return { kind: 'skydive_status' };
  }

  /* --- open / search / play --- */
  if (/^[a-z]+(?:\s+[a-z]+){0,3}\s+search\s+/i.test(t)) {
    const m = t.match(/^(.+?)\s+search\s+(.+)$/i);
    if (m && resolveSite(siteOfPhrase(m[1]))) return { kind: 'browser', mode: 'search', site: resolveSite(siteOfPhrase(m[1])), query: cleanQuery(m[2]) };
  }
  if (/\b(?:cancel|delete|remove|clear|stop|forget)\b[^.?!]*\b(?:automations?|reminders?|timers?|scheduled|alarms?)\b/i.test(t)) {
    const target = clean(t
      .replace(/^(?:please\s+)?(?:cancel|delete|remove|clear|stop|forget)\b\s*/i, '')
      .replace(/\b(?:automations?|reminders?|timers?|scheduled|alarms?)\b/gi, ' '));
    return { kind: 'automation_cancel', target };
  }
  if (/^\s*(?:search|find|look\s*up|lookup)\b/i.test(t) && !/\b(?:skills?\.sh|mcp)\b/i.test(t)) {
    const q = clean(t.replace(SEARCH_LEAD_RE, '').replace(/^for\s+/i, ''));
    const sf = q.match(/^(.+?)\s+for\s+(.+)$/i);
    if (sf && resolveSite(siteOfPhrase(sf[1]))) return { kind: 'browser', mode: 'search', site: resolveSite(siteOfPhrase(sf[1])), query: cleanQuery(sf[2]) };
    const site = resolveSite(siteOfPhrase(q));
    if (site) return { kind: 'browser', mode: 'visit', site };
    return { kind: 'browser', mode: 'search', site: 'google', query: cleanQuery(q) };
  }
  if (/^(?:play|watch)\s+(.+?)\s+on\s+(?:the\s+)?(youtube|yt)\b/i.test(t)) {
    const m = t.match(/^(?:play|watch)\s+(.+?)\s+on\s+(?:the\s+)?(youtube|yt)\b/i);
    return { kind: 'browser', mode: 'search', site: 'youtube', query: cleanQuery(m[1]) };
  }
  if (/^google\s+(.+)$/i.test(t)) return { kind: 'browser', mode: 'search', site: 'google', query: cleanQuery(t.replace(/^google\s+/i, '')) };
  // "youtube search iron man", "amazon find usb cable"
  {
    const m = t.match(/^(.+?)\s+(?:search|find|look\s*up|lookup)\s+(.+)$/i);
    if (m) {
      const site = resolveSite(siteOfPhrase(m[1]));
      if (site) return { kind: 'browser', mode: 'search', site, query: cleanQuery(m[2]) };
    }
  }
  if (OPEN_VERB_RE.test(t)) {
    const rest = clean(t.replace(OPEN_VERB_RE, ''));
    if (!rest) return null;
    const opened = parseOpen(rest);
    if (!opened) return null;
    if (opened.kind === 'url') return { kind: 'browser', mode: 'url', url: opened.url };
    if (opened.kind === 'site_visit') return { kind: 'browser', mode: 'visit', site: opened.site };
    if (opened.kind === 'site_search') return { kind: 'browser', mode: 'search', site: opened.site, query: opened.query };
    if (opened.kind === 'app') {
      if (/\bvideo\s*editor\b/i.test(opened.name) && /\b(?:effect|filter|transition|put|apply|add|place|drop|edit|cut|trim|clip)\b/i.test(t)) return parseEffect(t);
      return { kind: 'app_open', name: opened.name, raw: t };
    }
    return null;
  }

  /* --- automation: reminders / timers / recurring tasks --- */
  const autoIntent = /\b(?:remind|reminders?|timers?|alarms?|schedul(?:e|ed|ing)|automat(?:e|ion|ed|ic)|every\s+(?:day|morning|evening|night|afternoon|hour|minute|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d)|(?:in|after|within)\s+\d+(?:\.\d+)?\s*(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)\b|(?:set|create|make)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:timer|reminder|alarm)\b|(?:today|tomorrow|tonight)\s+at\s+\d)/i;
  const when = autoIntent.test(t) ? extractWhen(t) : null;
  if (when) {
    const cancel = /\b(?:cancel|delete|remove|clear|stop|forget)\b[^.?!]*\b(?:automations?|reminders?|timers?|scheduled|alarms?)\b/i.test(t);
    if (cancel || /\b(?:list|show|what(?:'s| is| are)|my|any|upcoming|scheduled|active)\b[^.?!]*\b(?:automations?|reminders?|timers?|scheduled|alarms?)\b/i.test(t)) {
      // fall through to the list/cancel branch below
    } else {
      const task = extractTask(t, when);
      return { kind: 'automation_add', task: task.task || '', when: when.when, repeat: when.repeat, timeLabel: when.label, raw: t };
    }
  }
  if (/\b(?:cancel|delete|remove|clear|stop|forget)\b[^.?!]*\b(?:automations?|reminders?|timers?|scheduled|alarms?)\b/i.test(t)) {
    return { kind: 'automation_cancel', target: clean(t.replace(/^.*?\b(?:automations?|reminders?|timers?|scheduled|alarms?)\b/i, '')) };
  }
  if (/\b(?:list|show|what(?:'s| is| are)|my|any|upcoming|scheduled|active)\b[^.?!]*\b(?:automations?|reminders?|timers?|scheduled|alarms?)\b/i.test(t)) {
    return { kind: 'automation_list' };
  }
  return null;
}

function designDescription(t) {
  const withoutKicad = clean(String(t || '').replace(/\b(?:with|in|using)\s+kicad(?:\s+\d+(?:\.\d+)?)?\b/gi, ' '));
  const s = clean(withoutKicad.replace(/^(?:hey\s+)?(?:jarvis[\s,]*)?(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|i\s+want\s+you\s+to\s+)?(?:design|create|make|build)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+|my\s+)?(?:new\s+)?(?:pcb|printed\s+circuit\s+board|circuit(?:\s+board)?|board|schematic)\s*(?:for|of|to|that|with|using)?\s*/i, '')) || withoutKicad || clean(t);
  return s.slice(0, 400);
}

function cleanSkillQuery(t) {
  let s = stripLead(t)
    .replace(/^(?:please\s+)?(?:search|find|look\s*up|browse|discover|show\s+me|recommend|suggest|list|install|add|get|grab|download|pull|fetch)\b[\s,:]*/i, '')
    .replace(/\b(?:from|on|in|at)\s+(?:the\s+)?(?:skills?\.sh|skill\.sh)\b/gi, ' ')
    .replace(/\b(?:on\s+)?(?:the\s+)?skills?\.sh\b/gi, ' ')
    .replace(/\bskill\.sh\b/gi, ' ')
    .replace(/\b(?:skills?)\s+(?:registry|website|site|library|marketplace|store)\b/gi, ' ')
    .replace(/\b(?:search|find|look\s*up|lookup|recommend|suggest|show|list)\b/gi, ' ')
    .replace(/\b(?:a|an|the|me|for|new|useful|good|some|any)\b/gi, ' ')
    .replace(/\b(?:skill|skills|addon|extension)\b/gi, ' ')
    .replace(/[?!.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function extractWhen(t) {
  // "every day at 8 am", "every morning at 8", "every 30 minutes", "every hour", "every monday at 9 am"
  let m = t.match(/\bevery\s+(day|morning|evening|night|afternoon|hour|minute|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?))(?:\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?))?/i);
  if (m) {
    const period = m[1].toLowerCase();
    const atText = m[2] ? m[2].replace(/\./g, '') : null;
    let every = period, at = atText;
    if (/^(\d|hour|minute|week|month)/.test(period)) {
      if (/^hour$/.test(period)) every = '1 hour';
      else if (/^minute$/.test(period)) every = '1 minute';
      else if (/^week$/.test(period)) every = '1 week';
      else if (/^month$/.test(period)) return null;
    } else {
      // named time of day -> daily at that clock (default 8:00 am / 6:00 pm for evening etc.)
      if (!at) at = period === 'night' || period === 'evening' ? '8 pm' : period === 'afternoon' ? '2 pm' : '8 am';
      every = '1 day';
    }
    const when = parseWhen({ every, at });
    if (when) return { when, repeat: true, label: `every ${period}${at ? ' at ' + at : ''}` };
  }
  // "in 10 minutes" / "after 2 hours"
  m = t.match(/\b(?:in|after|within)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)\b/i);
  if (m && !/^\s*(?:in|after)\s+\d+\s*(?:seconds?|minutes?|hours?|days?)\s*(?:what|who|where|when|why|how)\b/i.test(t)) {
    const when = parseWhen({ in: m[0].replace(/^(?:in|after|within)\s+/i, '') });
    if (when) return { when, repeat: false, label: 'in ' + when.ms / 60000 + ' minutes' };
  }
  // "set a timer for 5 minutes", "5 minute timer", "10 minute reminder"
  m = t.match(/\b(?:timer|alarm|reminder)\s+(?:for\s+|in\s+)?(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i)
    || t.match(/\b(\d+(?:\.\d+)?)[\s-]*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\s+(?:timer|alarm|reminder)\b/i);
  if (m) {
    const when = parseWhen({ in: `${m[1]} ${m[2]}` });
    if (when) return { when, repeat: false, label: 'in ' + when.ms / 60000 + ' minutes' };
  }
  // "at 6:30 pm", "at 7 am", "6:30pm", "at 18:45", "tonight at 9", "tomorrow at 7 am"
  m = t.match(/(?:\b(?:at|@)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)|\b(\d{1,2}:\d{2}\s*(?:am|pm)?))/i);
  if (m) {
    const raw = (m[1] || m[2] || '').replace(/\./g, '');
    const hasMer = /am|pm/i.test(raw);
    if (hasMer || /\d:\d{2}/.test(raw) || /\b(?:tonight|today|tomorrow|morning|evening|afternoon|night)\b/i.test(t)) {
      const when = parseWhen({ at: raw });
      if (when) {
        let label = raw;
        const day = t.match(/\b(today|tonight|tomorrow)\b/i);
        if (day) { const c = when.clock; const base = day[1].toLowerCase() === 'tomorrow' ? 'tomorrow' : 'today'; label = base + ' at ' + raw; }
        // tomorrow at 7am -> adjust nextAt after parse
        if (day && day[1].toLowerCase() === 'tomorrow') when.clock.dayOffset = 1;
        else if (day && day[1].toLowerCase() === 'tonight' && when.clock && when.clock.h >= 12 && when.clock.h < 18) when.clock.h += 12;
        return { when, repeat: false, label };
      }
    }
  }
  return null;
}

function extractTask(t, whenInfo) {
  let s = t;
  const whenRe = /\b(?:every\s+(?:day|morning|evening|night|afternoon|hour|minute|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?))(?:\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)?|(?:in|after|within)\s+\d+(?:\.\d+)?\s*(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)|(?:at|@)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|\b\d{1,2}:\d{2}\s*(?:am|pm)?|\b(?:today|tonight|tomorrow)\b)/gi;
  s = clean(s.replace(whenRe, ' ').replace(/\s*,\s*/g, ' '));
  s = clean(s
    .replace(/^(?:please\s+)?(?:set\s+(?:me\s+)?)?(?:an?\s+)?(?:automation|reminder|timer|alarm)\b[\s,:]*(?:for|to|about)?\s*/i, '')
    .replace(/^(?:can\s+you|could\s+you|would\s+you|will\s+you|i\s+want\s+you\s+to|help\s+me|go\s+ahead\s+and|please)?\s*(?:remind\s+me|automate|schedule|do|run|tell\s+me|ask\s+me|notify\s+me|ping\s+me)\b[\s,:]*(?:to|that|about|for)?\s*/i, '')
    .replace(/^(?:a|an|the)\s+/i, '')
    .replace(/\b(?:please|for\s+me)\s*$/i, '')
    .replace(/[\s,:;-]+$/g, '')
    .trim());
  if (/^\d+(?:\.\d+)?\s*(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)$/i.test(s)) s = '';
  return { task: s };
}

/* --------------------------- prompt / catalogue -------------------------- */

/** Text added to the assistant system prompt: real installed skills + feature usage. */
export function featuresPrompt() {
  const skills = listSkills().filter(s => s.instructions);
  const lines = [
    '',
    '## Built-in features (call with tools or recognise the intent; they are not modes)',
    '- Web: browser {url?, site?, query?} opens the default browser on a site, URL or search (e.g. "open youtube and search iron man" -> browser {site:"youtube", query:"iron man"}).',
    '- Apps: app_open {name} launches an installed Start-menu app by its real name (Chrome, KiCad, Notepad, ...). Computer use: computer_launch {name} does the same with a friendly name, computer_browser {site?, query?, url?} opens the web, computer_video_effect {editor?, effect?} works in an installed video editor.',
    '- MCP: mcp_call {server:"kicad", tool:"<tool>", args:{...}} calls a connected MCP server tool. KiCad PCB flow: kicad_create_new_project {path, name}; then sch_build_circuit {symbols:[{library:"Device", symbol_name:"R", reference:"R1", value:"330", footprint:"Resistor_SMD:R_0805_2012Metric"}], nets:[{name:"VCC", pins:["R1.1"]}], auto_layout:true}; then pcb_sync_from_schematic, pcb_auto_place_by_schematic, pcb_set_board_outline_file {width_mm, height_mm}, pcb_auto_place_by_schematic again, project_quality_gate. Pin names are "<reference>.<pin number>". Read every result and fix errors before claiming success.',
    '- Skills from skills.sh: skills_sh {action:"search"|"install"|"list", query?, ref?}. Installing stores SKILL.md instructions; installed instruction skills appear below and in the skills view.',
    '- Automation: automation {action:"add"|"list"|"cancel"|"run", task?, when?:{in|at|every}, id?} schedules a task to run later as a normal turn.',
    '- Skydive: skydive_call {action:"status"|"run"|"configure", task?, baseUrl?, enabled?} uses OpenSkydive if reachable, otherwise runs the task locally.',
  ];
  if (skills.length) {
    lines.push('', '## Installed skills.sh skills (use their SKILL.md guidance when relevant)');
    for (const s of skills.slice(0, 16)) {
      let body = '';
      try { body = fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8'); } catch { /* missing body */ }
      // Frontmatter carries name/description already; keep the useful instructions only.
      body = body.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '');
      const excerpt = body.replace(/\r/g, '').trim().slice(0, s.name === 'kicad' ? 1800 : 700);
      lines.push(`### ${s.name} (skills.sh: ${s.source || 'installed'})\n${excerpt || s.description || ''}`);
    }
  }
  return lines.join('\n');
}

/** Status summary for the Features panel and /api/features. */
export async function featureStatus() {
  const base = [
    { id: 'browser', name: 'Web & Search', icon: 'globe', how: 'open youtube and search iron man', ready: true, status: 'Opens your default browser on sites, URLs and searches', view: null },
    { id: 'computer', name: 'Computer Use', icon: 'cursor', how: 'take a screenshot, click the Login button, type ...', ready: null, status: 'Screen, OCR, UI tree, mouse/keyboard', view: 'computer' },
    { id: 'video', name: 'Video Editor', icon: 'film', how: 'open video editor, put the glow effect here', ready: null, status: 'Checking installed editors', view: 'computer' },
    { id: 'apps', name: 'Apps', icon: 'app', how: 'open notepad, open calculator', ready: true, status: 'Launches installed Start-menu apps', view: null },
    { id: 'automation', name: 'Automation', icon: 'clock', how: 'remind me in 10 minutes to check the build', ready: true, status: 'Simulated clock for reminders, timers, recurring tasks', view: 'automation' },
    { id: 'mcp', name: 'MCP', icon: 'plug', how: 'connect MCP with KiCad, design a PCB', ready: null, status: 'Checking MCP servers', view: 'mcp' },
    { id: 'kicad', name: 'KiCad PCB', icon: 'chip', how: 'design a PCB with KiCad: esp32 led blinker', ready: null, status: 'Checking KiCad MCP', view: 'mcp' },
    { id: 'skills', name: 'Skills.sh', icon: 'spark', how: 'search skills.sh for react, install react best practices from skills.sh', ready: true, status: 'skills.sh registry + ' + listSkills().length + ' installed', view: 'skills' },
    { id: 'skydive', name: 'Skydive', icon: 'plane', how: 'ask skydive to plan a trip, skydive status', ready: null, status: 'Checking OpenSkydive', view: 'skydive' },
  ];
  // Live checks run together; a slow one must not hold the panel.
  const safe = (p, fallback, ms = 1800) => Promise.race([p, new Promise(r => setTimeout(() => r(fallback), ms))]).catch(() => fallback);
  const [apps, cu, sk, sd, mcpList] = await Promise.all([
    safe(listInstalledApps(), [], 9000),
    safe(import('../computer/index.js').then(m => m.computerStatus()), null),
    safe(skydiveStatus(), null),
    Promise.resolve(),
    Promise.resolve(listConnections()),
  ]);
  const editors = videoEditorCandidates(apps);
  const kicad = mcpList.find(s => /kicad/i.test(s.name) || /kicad/i.test([s.command, ...(s.args || [])].join(' ')));
  const sdCfg = sk || { lastProbe: null, baseUrl: '', enabled: false };
  const out = base.map(f => ({ ...f }));
  const set = (id, patch) => { const f = out.find(x => x.id === id); if (f) Object.assign(f, patch); };
  set('computer', { ready: cu ? Boolean(cu.available) : true, status: cu && cu.available === false ? 'Needs Python with pyautogui, Pillow and pywin32' : 'Ready - screen, OCR, UI tree, mouse and keyboard' });
  set('video', { ready: editors.length > 0, status: editors.length ? 'Installed: ' + editors.join(', ') : 'No video editor installed (' + VIDEO_EDITOR_HINT + ')' });
  set('apps', { status: apps.length + ' apps found on the Start menu' });
  set('mcp', { ready: true, status: mcpList.length + ' server' + (mcpList.length === 1 ? '' : 's') + ' registered, ' + mcpList.filter(s => s.live).length + ' connected' });
  set('kicad', { ready: true, status: kicad ? (kicad.live ? 'Connected - ' + (kicad.toolCount || 0) + ' tools' : 'Registered, not connected yet - just ask') : 'KiCad MCP available (auto-adds on first use)' });
  set('skills', { ready: true, status: 'skills.sh registry + ' + listSkills().length + ' installed' });
  set('skydive', { ready: true, status: sdCfg.lastProbe?.reachable ? 'OpenSkydive reachable at ' + sdCfg.baseUrl : (sdCfg.native?.available ? 'Native OpenSkydive runner ready' + (sdCfg.native?.model ? ' (' + sdCfg.native.model + ')' : (sdCfg.native?.visionModel ? ' (' + sdCfg.native.visionModel + ')' : ' - no vision model yet; run: ollama pull qwen3-vl:2b-instruct')) : (sdCfg.lastProbe ? 'OpenSkydive not reachable; runs tasks locally' : 'Not probed yet; runs tasks locally')) });
  set('automation', { status: listAutomations().length + ' scheduled' });
  return out;
}
const VIDEO_EDITOR_HINT = 'CapCut, DaVinci Resolve, Premiere, Shotcut, OpenShot, Clipchamp, Filmora, VEGAS, Kdenlive';

/* ------------------------------ feature runs ----------------------------- */

/**
 * Execute one detected request. ctx = { settings, onEvent }.
 * Returns { handled, reply, ... } and never throws for expected failures.
 */
export async function runFeature(feature, ctx = {}) {
  const settings = ctx.settings || Settings.load();
  const onEvent = ctx.onEvent || (() => {});
  const mode = modeOf(settings), tier = tierOf(settings);
  const gateCtx = { settings, mode, tier, onEvent };
  switch (feature.kind) {
    case 'browser': return runBrowser(feature, gateCtx);
    case 'app_open': return runAppOpen(feature, gateCtx);
    case 'video_effect': return runVideoEffect(feature, gateCtx);
    case 'kicad_design': return runKicadDesign(feature, gateCtx);
    case 'mcp_connect': return runMcpConnect(feature, gateCtx);
    case 'mcp_disconnect': return runMcpDisconnect(feature);
    case 'mcp_list': return runMcpList();
    case 'skills_search': return runSkillsSearch(feature);
    case 'skills_install': return runSkillsInstall(feature);
    case 'skills_list': return runSkillsList();
    case 'skydive_status': return runSkydiveStatus(feature);
    case 'skydive_run': return runSkydiveTask(feature, gateCtx);
    case 'automation_add': return runAutomationAdd(feature);
    case 'automation_list': return runAutomationList();
    case 'automation_cancel': return runAutomationCancel(feature);
    default: return { handled: false };
  }
}

export const VIDEO_EDITORS_HINT = VIDEO_EDITOR_HINT;

/**
 * Run a feature tool through the same safety model as the chat tool loop:
 * Computer Safe Guard asks, Lockdown refuses dangerous tools, No Restriction and
 * Sharingan run straight through. Emits tool.start / tool.result for the HUD.
 */
async function act(tool, args, gateCtx, summary) {
  const { settings, mode, tier, onEvent } = gateCtx;
  const def = toolRegistry.get(tool);
  const risk = riskOf(tool, args || {});
  onEvent({ type: 'tool.start', tool, args: args || {}, risk });
  let out;
  if (!def) out = { error: `unknown tool: ${tool}` };
  else if (mode === 'safe' && tier === 'awakened' && def.dangerous) out = { blocked: true, denied: true, reason: `Computer Safe Lockdown blocked ${tool}: dangerous tools are disabled in the Lockdown form` };
  else if (def.dangerous && !(tool === 'mcp_call' && isMcpCallReadOnly(args && args.server, args && args.tool)) && approvalNeeded(settings, true, tool, args || {})) {
    const ok = await requestApproval({ tool, args: args || {}, reason: risk });
    if (!ok) out = { denied: true, reason: 'you declined' };
    else { try { out = await def.run(args || {}); } catch (e) { out = { error: e.message }; } }
  } else { try { out = await def.run(args || {}); } catch (e) { out = { error: e.message }; } }
  const failed = Boolean(out && (out.error || out.denied || out.blocked || out.ok === false));
  onEvent({ type: 'tool.result', tool, ok: !failed, summary: summary || risk || '', url: (out && (out.url || out.after)) || null, blocked: Boolean(out && (out.blocked || out.denied)) });
  return out;
}

function blockedReply(out, tool) {
  if (!out) return null;
  if (out.blocked) {
    const why = out.reason || `Blocked by Computer Safe Lockdown (${tool}).`;
    return /^Computer Safe Lockdown blocked/i.test(why)
      ? `${why}. Switch Computer Safe to the Guard form, or turn on No Restriction, to allow it.`
      : why;
  }
  if (out.denied) return `You declined the ${tool} action, so I did not do it.`;
  if (out.error) return `That did not work: ${out.error}`;
  return null;
}

async function runBrowser(f, g) {
  let target;
  try {
    target = f.mode === 'url' ? buildTarget({ url: f.url }) : f.mode === 'search' ? buildSearch(f.site, f.query) : buildTarget({ site: f.site });
  } catch (e) { return { handled: true, reply: e.message }; }
  const out = await act('browser', { url: target.url, site: f.site || target.site || undefined, query: target.query || undefined }, g, `open ${target.label}${target.query ? ': "' + target.query + '"' : ''}`);
  const bad = blockedReply(out, 'browser');
  if (bad) return { handled: true, reply: bad };
  if (target.query) return { handled: true, reply: `Opened ${target.label} and searched for "${target.query}".`, url: target.url };
  return { handled: true, reply: `Opened ${target.label}.`, url: target.url };
}

async function runAppOpen(f, g) {
  const out = await act('app_open', { name: f.name }, g, `open ${f.name}`);
  const bad = blockedReply(out, 'app_open');
  if (bad) return { handled: true, reply: bad };
  return { handled: true, reply: `Opened ${out.name}.` };
}

async function runVideoEffect(f, g) {
  const cat = await listInstalledApps();
  const app = matchVideoEditor(f.editor || f.text || '', cat);
  if (!app) {
    const installed = videoEditorCandidates(cat);
    const what = f.effect ? `place the ${f.effect} effect` : 'do that edit';
    return { handled: true, reply: `I can't ${what}: no video editor is installed on this PC. I checked the Start menu for ${VIDEO_EDITOR_HINT} and found none. Install one (CapCut and DaVinci Resolve are free) and say it again; I'll open it and drive the effect with computer control.` };
  }
  const open = await act('app_open', { name: app.name }, g, `open ${app.name}`);
  const bad = blockedReply(open, 'app_open');
  if (bad) return { handled: true, reply: bad };
  const effect = f.effect && f.effect !== 'this' && f.effect !== 'that' ? f.effect : 'effect';
  return { handled: true, reply: `Opened ${app.name}. I don't have a direct effect API for it, so tell me where on screen to drop the ${effect} (or say "screenshot") and I'll do it with computer control.` };
}

async function runApp(name, g) {
  const out = await act('app_open', { name }, g, `open ${name}`);
  return out;
}

/* --------------------------------- MCP ---------------------------------- */

async function runMcpList() {
  await refreshMcpConnections().catch(() => {});
  const servers = listConnections();
  if (!servers.length) return { handled: true, reply: 'No MCP servers are registered yet. Say "connect MCP with KiCad" and I will add and connect the KiCad PCB server.' };
  const lines = servers.map(s => `- ${s.name}: ${s.live ? 'connected, ' + (s.toolCount || 0) + ' tools' : 'registered, not connected'}${s.last_status === 'error' && s.last_error ? ' (' + String(s.last_error).slice(0, 90) + ')' : ''}`);
  return { handled: true, reply: 'MCP servers:\n' + lines.join('\n') };
}

async function refreshMcpConnections() {
  /* no-op hook: listConnections already reflects live map */
}

async function runMcpConnect(f) {
  if (f.server !== 'kicad') {
    return { handled: true, reply: `I can add KiCad MCP automatically ("connect MCP with KiCad"). For any other server, open the MCP panel and add its command/URL there.` };
  }
  const k = await ensureKicad();
  return {
    handled: true,
    reply: `KiCad MCP is connected (${k.toolCount} tools). Ask me to "design a PCB" and I'll create the KiCad project, run the design workflow and build from there.`,
    mcp: { id: k.server.id, live: k.live, tools: k.toolCount },
  };
}

function runMcpDisconnect(f) {
  try { const r = disconnectKicad(); return { handled: true, reply: r.ok ? 'Disconnected KiCad MCP. It stays registered; say "connect MCP with KiCad" to bring it back.' : (r.error || 'KiCad MCP is not registered.') }; }
  catch (e) { return { handled: true, reply: 'Could not disconnect KiCad MCP: ' + e.message }; }
}

function slugName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'design';
}

function parseProjectFiles(text, dir) {
  const files = [];
  const re = /([A-Za-z]:\\[^\r\n:]+?\.(?:kicad_pro|kicad_pcb|kicad_sch))/g;
  let m;
  while ((m = re.exec(String(text || '')))) if (!files.includes(m[1].trim())) files.push(m[1].trim());
  if (!files.length) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* ignore */ }
    for (const n of names) if (/\.kicad_(?:pro|pcb|sch)$/.test(n)) files.push(path.join(dir, n));
  }
  return files;
}

async function runKicadDesign(f, g) {
  const description = clean(f.description || '').slice(0, 400) || 'electronics circuit';
  let k;
  try { k = await ensureKicad(); }
  catch (e) {
    return { handled: true, reply: `I could not start the KiCad MCP server: ${String(e.message || e).slice(0, 240)}. It needs uv/uvx (Python) installed; install uv from https://docs.astral.sh/uv/ and try again.` };
  }
  const serverId = k.server.id;
  // gate on the write tool before touching the disk
  const args = { path: path.join(paths.projects, 'kicad'), name: slugName(description) };
  while (fs.existsSync(path.join(args.path, args.name))) args.name = args.name.replace(/-\d+$/, '') + '-' + Math.random().toString(36).slice(2, 5);
  const gateOut = await act('mcp_call', { server: serverId, tool: 'kicad_create_new_project', args }, g, `KiCad: create project "${args.name}"`);
  const bad = blockedReply(gateOut, 'mcp_call');
  if (bad) return { handled: true, reply: bad };
  if (gateOut && (gateOut.isError || gateOut.error)) return { handled: true, reply: `KiCad MCP refused to create the project: ${String(gateOut.text || gateOut.error || '').slice(0, 300)}` };
  const createText = String(gateOut?.text || '');
  // kicad_create_new_project treats `path` as the parent folder and makes <path>/<name>/
  let projDir = path.join(args.path, args.name);
  const pm = createText.match(/- Project file:\s*(.+?\.kicad_pro)/i);
  if (pm) projDir = path.dirname(pm[1].trim());
  const call = async (tool, a = {}) => {
    try { return await callKicadTool(serverId, tool, a); }
    catch (e) { return { isError: true, text: e.message }; }
  };
  // Fresh files list (name no longer changes; project was created above)
  let files = parseProjectFiles(createText, projDir);
  if (!files.length) {
    // the first call may have refused because of the folder name collision; report it honestly
    return { handled: true, reply: `KiCad MCP answered, but I could not find the created project files. Server said: ${createText.slice(0, 260) || '(no output)'}` };
  }
  // Persist the professional workflow prompt + workflow state, then ask what's next.
  const promptRes = await call('project_generate_design_prompt', { circuit_description: description, target_fab: '' });
  const workflow = await call('project_design_workflow', {});
  let next = { isError: true, text: '' };
  try { const r = await callKicadTool(serverId, 'project_get_next_action', {}); next = r; } catch { /* optional */ }
  const readable = (txt) => {
    const s = String(txt || '').trim();
    if (!s.startsWith('{') && !s.startsWith('[')) return s;
    try {
      const j = JSON.parse(s);
      if (j && typeof j.text === 'string' && j.text.trim()) return j.text;
      if (j && typeof j.message === 'string' && j.message.trim()) return j.message;
      if (j && Array.isArray(j.content)) { const t = j.content.map(c => c && c.text).filter(Boolean).join('\n'); if (t.trim()) return t; }
    } catch { /* plain text that merely starts with a brace */ }
    return s;
  };
  const nextRaw = readable(next.text);
  const nextLine = nextRaw.replace(/\s+/g, ' ').trim();
  fs.mkdirSync(projDir, { recursive: true });
  try {
    const guide = [
      `# ${path.basename(projDir)} - KiCad design brief`,
      '', `Request: ${description}`, `Project: ${projDir}`, `Created: ${new Date().toISOString()}`, '',
      '## Next action', nextRaw.trim() || '(see workflow)', '',
      '## Workflow', readable(workflow.text).trim() || String(workflow.text || '').trim(), '',
      '## Professional design prompt', readable(promptRes.text).trim() || String(promptRes.text || '').trim(), '',
    ].join('\n');
    fs.writeFileSync(path.join(projDir, 'JARVIS_DESIGN_BRIEF.md'), guide, 'utf8');
  } catch (e) { log('kicad', 'brief write failed', e.message); }
  const relFiles = files.map(p => path.basename(p)).join(', ');
  return {
    handled: true,
    reply: `Created the KiCad project "${path.basename(projDir)}" in ${projDir} (${relFiles}). The design brief is saved in JARVIS_DESIGN_BRIEF.md. Next: ${nextLine.slice(0, 260) || 'fill the schematic, then sync and place components'}. Open the .kicad_pro in KiCad, or tell me to continue building the circuit.`,
    projectDir: projDir, files,
  };
}

/* -------------------------------- skills -------------------------------- */

function registryReply(q, hits) {
  if (!hits.length) return `skills.sh has no skill matching "${q}".`;
  return `skills.sh results${q ? ` for "${q}"` : ''}:\n` + hits.map((h, i) => `${i + 1}. ${h.name} - ${h.source} (${h.installs.toLocaleString()} installs)`).join('\n') + `\nSay "install ${hits[0].source}@${hits[0].skillId}" to add one.`;
}

async function runSkillsSearch(f) {
  if (!f.query) return { handled: true, reply: 'What should I search skills.sh for? For example: "find a react skill on skills.sh".' };
  try {
    const hits = await searchSkills(f.query, 8);
    return { handled: true, reply: registryReply(f.query, hits), results: hits };
  } catch (e) { return { handled: true, reply: e.message }; }
}

async function runSkillsInstall(f) {
  if (!f.query) return { handled: true, reply: 'Which skill from skills.sh should I install? Say e.g. "install the kicad skill from skills.sh".' };
  try {
    const r = await installFromRegistry(f.query);
    const s = r.skill;
    return { handled: true, reply: `Installed "${s.name}" from skills.sh (${s.source || 'registry'}). Its SKILL.md is saved as instructions and I will follow it when relevant.`, skill: s };
  } catch (e) { return { handled: true, reply: `Could not install from skills.sh: ${String(e.message || e).slice(0, 300)}` }; }
}

function runSkillsList() {
  const all = listSkills();
  if (!all.length) return { handled: true, reply: 'No skills are installed yet. Say "search skills.sh for kicad" and "install ... from skills.sh".' };
  return { handled: true, reply: `Installed skills (${all.length}):\n` + all.slice(0, 25).map(s => `- ${s.name}${s.source && /skills\.sh/.test(s.source) ? ' (skills.sh: ' + s.source + ')' : ''}${s.runner ? '' : ' - instructions'}`).join('\n') };
}

/* ------------------------------- skydive -------------------------------- */

async function runSkydiveStatus(f) {
  let sd = skydiveStatus();
  if (f.probe) {
    try { const { probeSkydive } = await import('../skydive/index.js'); sd = await probeSkydive(); } catch (e) { /* keep */ }
  }
  const recent = skydiveActivity().slice(0, 3);
  const tail = recent.length ? '\nRecent: ' + recent.map(r => `${r.task.slice(0, 50)} (${r.via || 'local'})`).join('; ') : '';
  return { handled: true, reply: sd.lastProbe?.reachable ? `OpenSkydive is reachable at ${sd.baseUrl} (${sd.lastProbe.at}).${tail}` : `OpenSkydive is not reachable at ${sd.baseUrl}${sd.installs?.length ? '' : ' and no local install was found'}. Tasks still run locally through my agent loop.${tail}` };
}

async function runSkydiveTask(f, g) {
  const task = clean(f.task);
  if (!task) return { handled: true, reply: 'What should Skydive do?' };
  const sd = skydiveStatus();
  const outgoing = /\b(?:send|delegate|hand\s*off)\b/i.test(task) || task.startsWith('on ');
  const rest = Boolean(sd.enabled && sd.lastProbe?.reachable);
  // Native runner without a vision planner: say exactly what is missing before asking for approval.
  if (!rest && sd.native?.available) {
    const installed = await ollamaModels();
    const pick = pickVisionModel(installed, sd.native.model || sd.nativeModel || '');
    if (!pick) {
      const cfg = loadSkydive();
      saveSkydive({ ...cfg, nativeModels: installed, nativeVision: null });
      return { handled: true, reply: `Skydive's OpenSkydive brain is installed at ${sd.native.home}, but no vision-capable planner model is installed in Ollama (${installed.join(', ') || 'none'}). Pull one with: ollama pull qwen3-vl:2b-instruct, then ask again.` };
    }
    saveSkydive({ ...loadSkydive(), nativeModels: installed, nativeVision: pick });
  }
  // v1.9.6: run through the REST bridge when reachable, otherwise the installed
  // OpenSkydive brain natively (its CLI agent loop + a local Ollama vision model).
  // Both paths go through `act` so Guard asks, Lockdown refuses, open modes run.
  if (rest || sd.native?.available) {
    const out = await act('skydive_call', { action: 'run', task }, g, `Skydive: ${task.slice(0, 60)}`);
    const bad = blockedReply(out, 'skydive_call');
    if (bad) return { handled: true, reply: bad };
    if (out && out.ok) return { handled: true, reply: `Skydive: ${String(out.result || out.summary || 'task finished').slice(0, 1100)}` };
    if (out && out.native) {
      const why = String(out.error || out.result || 'OpenSkydive stopped before confirming the task was done').slice(0, 800);
      const did = out.turns || out.commands ? ` after ${out.turns || 0} turn(s) and ${out.commands || 0} command(s)` : '';
      return { handled: true, reply: `Skydive did not finish${did}: ${why}` };
    }
    // out.local: engine missing or no vision model; keep the error text for the fallback note below.
    if (!sd.native?.available && rest) return { handled: true, reply: `Skydive did not finish: ${String(out?.error || out?.result || '').slice(0, 800)}` };
  }
  // Local execution through the full tool loop (feature detection skipped).
  const { runTurn } = await import('../core/orchestrator.js');
  const started = Date.now();
  const out = await runTurn({ input: task, agentId: 'main', skipFeatures: true, persist: false });
  const ms = Date.now() - started;
  const text = String(out?.text || '').trim() || 'The task finished without a reply.';
  const prefix = outgoing && !rest ? 'OpenSkydive did not run it remotely, so I ran it locally instead. ' : '';
  // v1.9.5: a fallback-model answer is not work. Report the real blockers instead of returning
  // boilerplate ("suggest a few safe steps") as if Skydive had attempted the task.
  if (out?.fallback) {
    const tools = (out.trace || []).filter(t => /^(?:tool|feature)/.test(String(t.kind || '')) || t.tool).length;
    const engine = sd.native?.available
      ? `OpenSkydive's native runner has no usable vision model (${sd.native.model || 'none installed'}; run "ollama pull qwen3-vl:2b-instruct")`
      : `OpenSkydive is not reachable at ${sd.baseUrl}${sd.installs?.length ? ` (installed at ${sd.installs[0]})` : ''}`;
    const why = [
      engine,
      `the strong reasoning model is offline, so only the local fallback model (${out.model || 'unknown'}) answered`,
    ].join('; ');
    const reply = `Skydive could not run this task: ${why}.${tools ? ` It made ${tools} tool call(s) before giving up.` : ''} Start OpenSkydive's server on ${sd.baseUrl} or reconnect the reasoning model, then ask again.`;
    try { const cfg = loadSkydive(); saveSkydive({ ...cfg, sessions: [...(cfg.sessions || []), { at: Date.now(), task, via: 'jarvis-local', ms, ok: false, error: why }] }); } catch { /* history best effort */ }
    return { handled: true, reply };
  }
  try { const cfg = loadSkydive(); saveSkydive({ ...cfg, sessions: [...(cfg.sessions || []), { at: Date.now(), task, via: 'jarvis-local', ms, ok: true }] }); } catch { /* history best effort */ }
  return { handled: true, reply: prefix + text };
}

/* ------------------------------ automation ------------------------------ */

async function runAutomationAdd(f) {
  return addAutomationReply(f);
}

function addAutomationReply(f) {
  try {
    const task = clean(f.task) || 'Timer finished.';
    const item = addAutomation({ task, when: f.when, repeat: f.repeat, name: task.slice(0, 70) });
    return { handled: true, reply: `Scheduled "${item.name}" for ${formatWhen(item.nextAt)}${item.repeat ? ' (repeats)' : ''}. I'll run it then; say "list automations" or "cancel automation" to manage it.`, automation: item };
  } catch (e) { return { handled: true, reply: e.message }; }
}

async function runAutomationList() {
  const list = listAutomations().filter(a => a.enabled);
  if (!list.length) return { handled: true, reply: 'No automations are scheduled. Try "remind me in 10 minutes to check the build".' };
  return { handled: true, reply: `Scheduled automations (${list.length}):\n` + list.map(a => `- ${a.name} - next ${formatWhen(a.nextAt)}${a.repeat ? ' (repeats)' : ''} [${a.id}]`).join('\n') };
}

async function runAutomationCancel(f) {
  const list = listAutomations().filter(a => a.enabled);
  if (!list.length) return { handled: true, reply: 'There are no scheduled automations to cancel.' };
  const target = clean(String(f.target || '').replace(/^(?:the|my|all|any)\s+/i, '').replace(/\b(?:automation|reminder|timer|alarm)s?\b/gi, ' ').replace(/\s+/g, ' ').trim());
  if (/^(?:all|everything|any)$/i.test(target) || /\b(?:all|everything)\b/i.test(f.target || '')) {
    for (const a of list) removeAutomation(a.id);
    return { handled: true, reply: `Cancelled ${list.length} scheduled automation${list.length === 1 ? '' : 's'}.` };
  }
  if (!target) return { handled: true, reply: `Which one? Scheduled:\n` + list.map(a => `- ${a.name} - ${formatWhen(a.nextAt)} [${a.id}]`).join('\n') + '\nSay "cancel the <name> automation" or "cancel all automations".' };
  const hit = list.filter(a => a.name.toLowerCase().includes(target.toLowerCase()) || a.id === target);
  if (!hit.length) return { handled: true, reply: `No scheduled automation matches "${target}".` };
  for (const a of hit) removeAutomation(a.id);
  return { handled: true, reply: `Cancelled: ${hit.map(a => a.name).join(', ')}.` };
}
