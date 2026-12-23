/* Assistant modes and their two forms.

   Modes (settings.mode):
   - safe: Computer Safe Mode — approval gate + hard block on catastrophic operations.
   - unrestricted: No Restriction Mode — dangerous tools run without asking (Madara Uchiha's Mangekyo Sharingan eye).
   - sharingan: Sharingan Mode (Kakashi's Mangekyō) — reverse-engineering focus:
     runs every tool without asking and adds the re_analyze / re_strings / re_disasm toolkit.

   Forms (settings.tier) — every mode has two switchable forms:
   - standard: the mode's base behaviour / eye.
   - awakened: the mode's enhanced form:
       safe · Guard      -> safe · Lockdown  (every dangerous tool refused outright, read-only only)
       unrestricted · Mangekyo -> unrestricted · Eternal Mangekyo (Madara's Eternal Mangekyo with gap bars, deeper crimson, halo + cross-flare always lit)
       sharingan · Mangekyō -> sharingan · Eternal Mangekyō (Madara's four-blade pinwheel, ringed pupil, violet thread) */

export const ASSISTANT_MODES = ['safe', 'unrestricted', 'sharingan'];
export const ASSISTANT_TIERS = ['standard', 'awakened'];

export const FORM_NAMES = {
  safe: { standard: 'Guard', awakened: 'Lockdown' },
  unrestricted: { standard: 'Mangekyo', awakened: 'Eternal' },
  sharingan: { standard: 'Mangekyō', awakened: 'Eternal' },
};

export function modeOf(settings) {
  const m = settings && settings.mode;
  return ASSISTANT_MODES.includes(m) ? m : 'safe';
}

export function tierOf(settings) {
  return settings && settings.tier === 'awakened' ? 'awakened' : 'standard';
}

const SAFE_SHELL_RULES = [
  { re: /\bformat(?:-volume)?\s+[a-z]:/i, why: 'formatting a drive' },
  { re: /\b(diskpart|clear-disk|remove-partition|initialize-disk)\b/i, why: 'disk partitioning' },
  { re: /\b(bcdedit|cipher\s+\/w|wbadmin\s+delete|vssadmin\s+delete|manage-bde\s+-off)\b/i, why: 'boot, recovery or encryption tampering' },
  { re: /\breg(?:\.exe)?\s+delete\s+(?:hklm|hkcr|hku|hkey_local_machine|hkey_classes_root|hkey_users)\b/i, why: 'deleting machine registry keys' },
  { re: /\b(shutdown|restart-computer|stop-computer)\b/i, why: 'shutting down or restarting the computer' },
  { re: /\b(remove-item|ri|rm|del|erase|rd|rmdir)\b[^\n]*(?:-recurse|-r\b|\/s\b)[^\n]*(?:[a-z]:\\?(?:\s|$|["'])|[a-z]:\\(?:windows|system32|program files|users)(?:\\|\s|$|["']))/i, why: 'recursively deleting a drive or system path' },
  { re: /\b(icacls|takeown|set-acl)\b/i, why: 'changing system permissions' },
  { re: /\bnet\s+user\b[^\n]*\/add\b|\bnew-localuser\b/i, why: 'creating user accounts' },
  { re: /\b(wevtutil\s+cl|set-mppreference[^\n]*disable|add-mppreference[^\n]*exclusion)\b/i, why: 'disabling security or audit trails' },
];

/** Returns a human reason when Computer Safe Mode must refuse the call, else null. */
export function safeViolation(tool, args) {
  const a = args || {};
  if (tool === 'shell') {
    const cmd = String(a.command || '');
    for (const r of SAFE_SHELL_RULES) if (r.re.test(cmd)) return `Computer Safe Mode blocked shell: ${r.why}`;
    return null;
  }
  if (tool === 'fs_delete') {
    const p = String(a.path || '').replace(/\//g, '\\').trim().toLowerCase();
    if (!p) return null;
    const full = p.replace(/^"|"$/g, '');
    if (/^[a-z]:\\?$/.test(full)) return 'Computer Safe Mode blocked fs_delete: cannot delete a drive root';
    if (/^[a-z]:\\(windows|program files|program files \(x86\)|users)(\\?$|\\[^\\]+\\?$)/.test(full)) return 'Computer Safe Mode blocked fs_delete: protected system or user folder';
    if (/^[a-z]:\\(windows|system32)(\\|$)/.test(full)) return 'Computer Safe Mode blocked fs_delete: Windows folder';
  }
  return null;
}

/** Computer Safe · Lockdown form (safe + awakened): every dangerous tool is refused outright. */
export function tierViolation(settings, dangerous, tool) {
  if (!dangerous || modeOf(settings) !== 'safe' || tierOf(settings) !== 'awakened') return null;
  return `Computer Safe Lockdown blocked ${tool || 'tool'}: dangerous tools are disabled in the Lockdown form`;
}

/** Dangerous tools need the approval prompt only in Computer Safe · Guard (standard) form;
    never in No Restriction or Sharingan, and never in Lockdown (which blocks them instead). */
const ROUTINE_TOOLS = new Set(['browser', 'app_open']);

/** Routine, easily reversed actions (opening a web page or search, launching an installed app,
    checking Skydive status) do not interrupt Computer Safe - Guard with a prompt. Important
    operations (shell, file writes/deletes, typing/clicking the computer, MCP writes, Skydive
    runs, unknown tools) still ask. Lockdown refuses every dangerous tool regardless. */
export function routineTool(tool, args = {}) {
  if (!tool) return false;
  if (ROUTINE_TOOLS.has(tool)) return true;
  if (tool === 'skydive_call') return !['run', 'configure'].includes(String(args && args.action || 'status').toLowerCase());
  return false;
}

export function approvalNeeded(settings, dangerous, tool, args = {}) {
  if (!Boolean(dangerous) || modeOf(settings) !== 'safe' || tierOf(settings) !== 'standard') return false;
  if (routineTool(tool, args)) return false;
  return true;
}
