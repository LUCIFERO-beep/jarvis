/* J.A.R.V.I.S — Sharingan reverse-engineering toolkit.
   Zero-dependency static analysis: file format detection, PE/ELF/ZIP/APK/.NET inspection,
   hashes + entropy, strings (ASCII/UTF-16LE), and optional external disassemblers/decompilers. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const MAX_FILE = 256 * 1024 * 1024;
const isWin = process.platform === 'win32';

function readTarget(p) {
  const full = path.resolve(String(p || '').replace(/^~/, process.env.USERPROFILE || process.env.HOME || ''));
  const st = fs.statSync(full);
  if (!st.isFile()) throw new Error('not a file: ' + full);
  if (st.size > MAX_FILE) throw new Error(`file too large for analysis (${st.size} bytes, limit ${MAX_FILE})`);
  return { full, buf: fs.readFileSync(full) };
}

const hash = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');

export function entropy(buf) {
  if (!buf.length) return 0;
  const freq = new Array(256).fill(0);
  for (let i = 0; i < buf.length; i++) freq[buf[i]]++;
  let e = 0;
  for (const c of freq) if (c) { const p = c / buf.length; e -= p * Math.log2(p); }
  return Math.round(e * 1000) / 1000;
}

const MACHINES = {
  0x014c: 'x86 (I386)', 0x8664: 'x64 (AMD64)', 0x01c0: 'ARM', 0x01c4: 'ARMv7 (Thumb-2)',
  0xaa64: 'ARM64', 0x0200: 'IA64', 0x01f0: 'PowerPC', 0x0ebc: 'EFI Byte Code',
};
const PE_CHARS = [
  [0x0002, 'executable'], [0x0020, 'large-address-aware'], [0x0100, '32-bit'], [0x2000, 'DLL'],
];
const SUBSYSTEMS = { 1: 'native', 2: 'Windows GUI', 3: 'Windows console', 7: 'POSIX console', 9: 'Windows CE', 10: 'EFI application', 11: 'EFI boot service driver', 12: 'EFI runtime driver', 13: 'EFI ROM', 14: 'Xbox', 16: 'Windows boot application' };
const PACKER_SECTIONS = /^(UPX\d?|\.aspack|\.adata|\.themida|\.vmp\d?|\.enigma\d?|\.petite|\.mpress\d?|\.nsp\d?|\.yP|\.RLPack)$/i;
const SUSPICIOUS_APIS = [
  'VirtualAlloc', 'VirtualAllocEx', 'VirtualProtect', 'VirtualProtectEx', 'WriteProcessMemory', 'ReadProcessMemory',
  'CreateRemoteThread', 'CreateRemoteThreadEx', 'OpenProcess', 'LoadLibraryA', 'LoadLibraryW', 'LoadLibraryExA', 'LoadLibraryExW',
  'GetProcAddress', 'SetWindowsHookExA', 'SetWindowsHookExW', 'IsDebuggerPresent', 'CheckRemoteDebuggerPresent',
  'NtUnmapViewOfSection', 'ZwUnmapViewOfSection', 'URLDownloadToFileA', 'URLDownloadToFileW', 'WinExec', 'ShellExecuteA', 'ShellExecuteW',
  'CryptEncrypt', 'CryptDecrypt', 'RegSetValueExA', 'RegSetValueExW', 'AdjustTokenPrivileges', 'LookupPrivilegeValueA', 'CreateProcessA', 'CreateProcessW',
  'lstrcatA', 'lstrcpyA', 'GetAsyncKeyState', 'SetWindowsHookEx', 'NtQueryInformationProcess',
];

const rvaReader = (buf, sections, is64) => {
  const toOff = (rva) => {
    for (const s of sections) {
      const span = Math.max(s.virtualSize, s.rawSize);
      if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
        const off = s.rawPointer + (rva - s.virtualAddress);
        return off >= 0 && off < buf.length ? off : -1;
      }
    }
    return -1;
  };
  const cstr = (rva, max = 300) => {
    const off = toOff(rva);
    if (off < 0) return null;
    return buf.toString('latin1', off, Math.min(buf.length, off + max)).split('\0')[0] || null;
  };
  return { toOff, cstr, is64 };
};

function parsePE(buf) {
  if (buf.length < 0x40 || buf.toString('latin1', 0, 2) !== 'MZ') return null;
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff < 0x40 || peOff + 24 > buf.length) return null;
  if (buf.toString('latin1', peOff, peOff + 4) !== 'PE\0\0') return null;
  const coff = peOff + 4;
  const machine = buf.readUInt16LE(coff);
  const sectionCount = buf.readUInt16LE(coff + 2);
  const timestamp = buf.readUInt32LE(coff + 4);
  const optSize = buf.readUInt16LE(coff + 16);
  const characteristics = buf.readUInt16LE(coff + 18);
  const opt = coff + 20;
  const magic = opt + 2 <= buf.length ? buf.readUInt16LE(opt) : 0;
  const is64 = magic === 0x20b;
  const bits = is64 ? 64 : magic === 0x10b ? 32 : null;
  const res = {
    machine: MACHINES[machine] || `0x${machine.toString(16)}`,
    bits,
    timestamp: timestamp ? new Date(timestamp * 1000).toISOString() : null,
    characteristics: PE_CHARS.filter(([f]) => characteristics & f).map(([, n]) => n),
    sections: [], imports: {}, exports: [], directories: {},
    richHeader: buf.subarray(0x40, peOff).includes(Buffer.from('Rich', 'latin1')),
  };
  let epRva = 0, imageBase = 0, subsystem = 0, dllChars = 0;
  try {
    if (opt + 96 <= buf.length) {
      epRva = buf.readUInt32LE(opt + 16);
      imageBase = is64 ? Number(buf.readBigUInt64LE(opt + 24)) : buf.readUInt32LE(opt + 28);
      subsystem = buf.readUInt16LE(opt + 68);
      dllChars = buf.readUInt16LE(opt + 70);
    }
  } catch {}
  res.entryPointRva = '0x' + epRva.toString(16);
  res.imageBase = '0x' + imageBase.toString(16);
  res.subsystem = SUBSYSTEMS[subsystem] || String(subsystem);
  res.dllCharacteristics = dllChars;
  // data directories
  const dirBase = opt + (is64 ? 112 : 96);
  const dirCount = opt + (is64 ? 108 : 92) + 4 <= buf.length ? buf.readUInt32LE(opt + (is64 ? 108 : 92)) : 0;
  const dirs = [];
  for (let i = 0; i < Math.min(dirCount, 16); i++) {
    const at = dirBase + i * 8;
    dirs.push(at + 8 <= buf.length ? { rva: buf.readUInt32LE(at), size: buf.readUInt32LE(at + 4) } : { rva: 0, size: 0 });
  }
  const dirNames = ['export', 'import', 'resource', 'exception', 'security', 'basereloc', 'debug', 'architecture', 'globalptr', 'tls', 'load_config', 'bound_import', 'iat', 'delay_import', 'clr', 'reserved'];
  dirNames.forEach((n, i) => { if (dirs[i] && (dirs[i].rva || dirs[i].size)) res.directories[n] = { rva: '0x' + dirs[i].rva.toString(16), size: dirs[i].size }; });
  // sections
  const secStart = opt + optSize;
  const secCount = Math.min(sectionCount, 96);
  for (let i = 0; i < secCount; i++) {
    const at = secStart + i * 40;
    if (at + 40 > buf.length) break;
    const name = buf.toString('latin1', at, at + 8).replace(/\0+$/, '');
    const s = {
      name,
      virtualSize: buf.readUInt32LE(at + 8),
      virtualAddress: buf.readUInt32LE(at + 12),
      rawSize: buf.readUInt32LE(at + 16),
      rawPointer: buf.readUInt32LE(at + 20),
      characteristics: buf.readUInt32LE(at + 36),
    };
    s.entropy = s.rawPointer + s.rawSize <= buf.length && s.rawSize > 0 ? entropy(buf.subarray(s.rawPointer, s.rawPointer + s.rawSize)) : null;
    res.sections.push(s);
  }
  const rr = rvaReader(buf, res.sections, is64);
  // imports
  const impDir = dirs[1];
  if (impDir && impDir.rva) {
    let off = rr.toOff(impDir.rva);
    for (let d = 0; off >= 0 && off + 20 <= buf.length && d < 128; d++, off += 20) {
      const oft = buf.readUInt32LE(off), nameRva = buf.readUInt32LE(off + 12), ft = buf.readUInt32LE(off + 16);
      if (!oft && !nameRva && !ft) break;
      const dll = rr.cstr(nameRva) || `dll@0x${nameRva.toString(16)}`;
      const thunkRva = oft || ft;
      let toff = rr.toOff(thunkRva);
      const names = [];
      const step = is64 ? 8 : 4;
      for (let t = 0; toff >= 0 && toff + step <= buf.length && t < 400; t++, toff += step) {
        const val = is64 ? buf.readBigUInt64LE(toff) : BigInt(buf.readUInt32LE(toff));
        if (val === 0n) break;
        if (is64 ? (val & 0x8000000000000000n) : (val & 0x80000000n)) { names.push('#' + (val & 0xffffn).toString()); continue; }
        const n = rr.cstr(Number(val) + 2);
        if (n) names.push(n);
      }
      if (Object.keys(res.imports).length < 80) res.imports[dll] = names;
    }
  }
  // exports
  const expDir = dirs[0];
  if (expDir && expDir.rva) {
    const off = rr.toOff(expDir.rva);
    if (off >= 0 && off + 40 <= buf.length) {
      const numNames = buf.readUInt32LE(off + 24), namesRva = buf.readUInt32LE(off + 32);
      const noff = rr.toOff(namesRva);
      for (let i = 0; noff >= 0 && i < Math.min(numNames, 500) && noff + i * 4 + 4 <= buf.length; i++) {
        const n = rr.cstr(buf.readUInt32LE(noff + i * 4));
        if (n) res.exports.push(n);
      }
    }
  }
  // .NET metadata hint
  const clr = dirs[14];
  res.dotnet = !!(clr && (clr.rva || clr.size));
  if (res.dotnet) {
    const off = rr.toOff(clr.rva);
    if (off >= 0) {
      try {
        const mdRva = buf.readUInt32LE(off + 8), mdSize = buf.readUInt32LE(off + 12);
        res.clr = { metadataRva: '0x' + mdRva.toString(16), metadataSize: mdSize };
        const moff = rr.toOff(mdRva);
        if (moff >= 0 && buf.toString('latin1', moff, moff + 4) === 'BSJB') res.clr.signature = 'BSJB (.NET metadata)';
      } catch {}
    }
  }
  // overlay + findings
  let end = 0;
  for (const s of res.sections) if (s.rawPointer && s.rawSize) end = Math.max(end, s.rawPointer + s.rawSize);
  res.overlaySize = end > 0 && buf.length > end ? buf.length - end : 0;
  const allImports = Object.values(res.imports).flat();
  res.suspiciousImports = allImports.filter(n => SUSPICIOUS_APIS.includes(n));
  res.packerSections = res.sections.filter(s => PACKER_SECTIONS.test(s.name)).map(s => s.name);
  res.tls = !!(dirs[9] && (dirs[9].rva || dirs[9].size));
  return res;
}

function parseELF(buf) {
  if (buf.length < 0x34 || buf.readUInt32BE(0) !== 0x7f454c46) return null;
  const cls = buf[4], data = buf[5];
  const le = data === 1;
  const is64 = cls === 2;
  const u16 = (o) => le ? buf.readUInt16LE(o) : buf.readUInt16BE(o);
  const u32 = (o) => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
  const u64 = (o) => le ? Number(buf.readBigUInt64LE(o)) : Number(buf.readBigUInt64BE(o));
  const etype = u16(16), machine = u16(18);
  const types = { 1: 'relocatable object', 2: 'executable', 3: 'shared object (PIE/library)', 4: 'core dump' };
  const machines = { 3: 'x86', 40: 'ARM', 62: 'x86-64', 183: 'ARM64 (AArch64)', 243: 'RISC-V', 8: 'MIPS', 20: 'PowerPC', 21: 'PowerPC64' };
  const res = {
    class: is64 ? 'ELF64' : 'ELF32', endian: le ? 'little' : 'big', type: types[etype] || String(etype),
    machine: machines[machine] || `EM_${machine}`, entryPoint: '0x' + (is64 ? u64(24) : u32(24)).toString(16),
    bits: is64 ? 64 : 32, sections: [], needed: [],
  };
  try {
    const shoff = is64 ? u64(0x28) : u32(0x20);
    const shentsize = is64 ? u16(0x3a) : u16(0x2e);
    const shnum = is64 ? u16(0x3c) : u16(0x30);
    const shstrndx = is64 ? u16(0x3e) : u16(0x32);
    if (shoff && shnum && shentsize && shoff + shnum * shentsize <= buf.length) {
      const strAt = shoff + shstrndx * shentsize;
      const strOff = is64 ? u64(strAt + 24) : u32(strAt + 16);
      const secs = [];
      for (let i = 0; i < Math.min(shnum, 160); i++) {
        const at = shoff + i * shentsize;
        const nameOff = u32(at), name = strOff ? buf.toString('latin1', strOff + nameOff, strOff + nameOff + 80).split('\0')[0] : '';
        const off = is64 ? u64(at + 24) : u32(at + 16);
        const size = is64 ? u64(at + 32) : u32(at + 20);
        const shType = u32(at + 4);
        secs.push({ name, type: shType, size, off });
        const s = { name, type: shType, size };
        if (shType === 8) s.entropy = entropy(buf.subarray(off, off + size));
        res.sections.push(s);
      }
      const dynstr = secs.find(s => s.name === '.dynstr');
      const dynamic = secs.find(s => s.name === '.dynamic');
      if (dynstr && dynamic && dynamic.off + dynamic.size <= buf.length) {
        const step = is64 ? 16 : 8;
        for (let d = dynamic.off; d + step <= dynamic.off + dynamic.size; d += step) {
          const tag = is64 ? buf.readBigUInt64LE(d) : BigInt(buf.readUInt32LE(d));
          const val = is64 ? buf.readBigUInt64LE(d + 8) : BigInt(buf.readUInt32LE(d + 4));
          if (tag === 0n) break;
          if (tag === 1n) { // DT_NEEDED
            const so = dynstr.off + Number(val);
            const nm = buf.toString('latin1', so, so + 120).split('\0')[0];
            if (nm && res.needed.length < 60) res.needed.push(nm);
          }
        }
      }
    }
  } catch {}
  return res;
}

function parseZip(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  let total = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOff === 0xffffffff) return { total, entries: [], zip64: true };
  const entries = [];
  let at = cdOff, totalUncompressed = 0, totalCompressed = 0, encrypted = 0;
  for (let i = 0; i < total && at + 46 <= buf.length && entries.length < 300; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(at + 8), method = buf.readUInt16LE(at + 10);
    const csize = buf.readUInt32LE(at + 20), usize = buf.readUInt32LE(at + 24);
    const nlen = buf.readUInt16LE(at + 28), elen = buf.readUInt16LE(at + 30), clen = buf.readUInt16LE(at + 32);
    const name = buf.toString('utf8', at + 46, at + 46 + nlen);
    if (flags & 1) encrypted++;
    entries.push({ name, method, csize, usize, encrypted: !!(flags & 1) });
    totalUncompressed += usize; totalCompressed += csize;
    at += 46 + nlen + elen + clen;
    if (at <= cdOff || at > buf.length) break;
  }
  return { total, listed: entries.length, entries, zip64: false, totalUncompressed, totalCompressed, encryptedCount: encrypted, commentBytes: buf.readUInt16LE(eocd + 20) };
}

function looksText(buf) {
  const n = Math.min(buf.length, 4096);
  if (!n) return false;
  let printable = 0;
  for (let i = 0; i < n; i++) { const c = buf[i]; if (c === 9 || c === 10 || c === 13 || (c >= 32 && c !== 127 && c < 240)) printable++; }
  if (printable / n < 0.92) return false;
  if (buf.includes(0, 0, Math.min(n, 1024))) return false;
  return true;
}

export function analyzeFile(filePath) {
  const { full, buf } = readTarget(filePath);
  const out = {
    path: full, size: buf.length, entropy: entropy(buf),
    sha256: hash('sha256', buf), sha1: hash('sha1', buf), md5: hash('md5', buf),
    magic: buf.subarray(0, 16).toString('hex'), findings: [],
  };
  const pe = parsePE(buf);
  if (pe) {
    out.format = pe.dotnet ? '.NET PE' : 'PE';
    out.description = `${pe.bits || '?'}-bit ${pe.machine} Windows ${pe.characteristics.includes('DLL') ? 'DLL' : 'executable'}${pe.dotnet ? ' (.NET managed assembly)' : ''}`;
    out.bits = pe.bits; out.arch = pe.machine; out.pe = pe;
    if (pe.richHeader) out.findings.push('MSVC Rich header present (linked with Microsoft toolchain)');
    if (pe.dotnet) out.findings.push('Managed .NET assembly — decompile with ilspycmd / dnSpy / dotnet-ildasm');
    if (pe.directories.security) out.findings.push(`Authenticode signature table present (${pe.directories.security.size} bytes)`);
    else out.findings.push('No Authenticode signature directory');
    if (pe.overlaySize > 0) out.findings.push(`Overlay data after last section: ${pe.overlaySize} bytes (installer, bundle or packed payload)`);
    for (const s of pe.sections) {
      if (s.entropy !== null && s.entropy > 7.2 && s.rawSize > 4096) out.findings.push(`High entropy section ${s.name} (${s.entropy}) — packed or encrypted`);
      if ((s.characteristics & 0x20000000) && (s.characteristics & 0x80000000)) out.findings.push(`Writable+executable section ${s.name}`);
    }
    if (pe.packerSections.length) out.findings.push('Packer-like section names: ' + pe.packerSections.join(', '));
    if (pe.suspiciousImports.length) out.findings.push('Notable imports: ' + [...new Set(pe.suspiciousImports)].slice(0, 30).join(', '));
    if (pe.tls) out.findings.push('TLS directory present (callbacks may run before entry point)');
    return out;
  }
  const elf = parseELF(buf);
  if (elf) {
    out.format = 'ELF'; out.description = `${elf.class} ${elf.endian}-endian ${elf.machine} ${elf.type}`;
    out.bits = elf.bits; out.arch = elf.machine; out.elf = elf;
    for (const s of elf.sections) if (s.entropy > 7.2 && s.size > 4096) out.findings.push(`High entropy section ${s.name} (${s.entropy}) — packed or encrypted`);
    return out;
  }
  if (buf.length >= 4 && [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(buf.readUInt32BE(0))) {
    out.format = 'Mach-O'; out.description = 'macOS / Darwin Mach-O binary';
    const m = buf.readUInt32BE(0);
    out.arch = m === 0xfeedfacf || m === 0xcffaedfe ? 'x86-64/ARM64' : m === 0xcafebabe || m === 0xbebafeca ? 'universal (fat)' : '32-bit';
    return out;
  }
  const zip = parseZip(buf);
  if (zip) {
    const names = zip.entries.map(e => e.name);
    const has = (s) => names.some(n => n === s || n.endsWith('/' + s));
    let fmt = 'ZIP';
    if (names.includes('AndroidManifest.xml') && zip.entries.some(e => /^classes\d*\.dex$/.test(e.name))) fmt = 'APK';
    else if (has('META-INF/MANIFEST.MF') && names.some(n => n.endsWith('.class'))) fmt = 'JAR';
    else if (names.includes('[Content_Types].xml')) fmt = 'Office Open XML (docx/xlsx/pptx)';
    else if (names.some(n => n.endsWith('.nuspec'))) fmt = 'NuGet package';
    else if (names.some(n => n.endsWith('AndroidManifest.xml'))) fmt = 'Android archive (AAB/APK-like)';
    out.format = fmt;
    out.description = `${fmt} archive, ${zip.total} entries${zip.zip64 ? ' (ZIP64)' : ''}`;
    out.archive = zip;
    const abis = new Set();
    for (const n of names) { const m = /^lib\/([^/]+)\//.exec(n); if (m) abis.add(m[1]); }
    if (abis.size) out.findings.push('Native libraries for ABIs: ' + [...abis].join(', '));
    if (zip.entries.some(e => /^classes\d*\.dex$/.test(e.name))) out.findings.push('DEX bytecode present: ' + names.filter(n => /^classes\d*\.dex$/.test(n)).join(', '));
    if (zip.entries.some(e => /META-INF\/.*\.(RSA|DSA|EC|SF)$/i.test(e.name))) out.findings.push('JAR/APK signature block present');
    if (zip.encryptedCount) out.findings.push(`${zip.encryptedCount} encrypted archive entries`);
    if (zip.total > zip.entries.length) out.findings.push(`Archive listing truncated (${zip.entries.length} of ${zip.total} entries shown)`);
    return out;
  }
  if (buf.length >= 8 && buf.toString('latin1', 0, 4) === 'dex\n') {
    out.format = 'DEX'; out.description = 'Android Dalvik executable (classes.dex)';
    return out;
  }
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x0061736d) { out.format = 'WebAssembly'; out.description = 'WASM module'; return out; }
  if (buf.toString('latin1', 0, 5) === '%PDF-') { out.format = 'PDF'; out.description = 'PDF document'; return out; }
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0xd0cf11e0) { out.format = 'OLE compound file'; out.description = 'MS Office legacy / MSI / OLE container'; return out; }
  if (buf.length >= 3 && buf[0] === 0x1f && buf[1] === 0x8b) { out.format = 'GZIP'; out.description = 'gzip compressed stream'; return out; }
  if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b) { out.format = 'ZIP'; out.description = 'ZIP-like archive (central directory not found — truncated, self-extracting or ZIP64 end)'; return out; }
  if (looksText(buf)) {
    const txt = buf.toString('utf8', 0, Math.min(buf.length, 4096));
    const ext = path.extname(full).toLowerCase();
    let desc = 'plain text';
    if (txt.startsWith('#!')) desc = 'script (' + txt.split('\n')[0].slice(2).trim() + ')';
    else if (/^\s*[\[{]/.test(txt)) desc = 'JSON-like text';
    else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') desc = 'JavaScript source';
    else if (ext === '.py') desc = 'Python source';
    else if (ext === '.ps1') desc = 'PowerShell script';
    else if (ext === '.cs') desc = 'C# source';
    else if (ext === '.html' || ext === '.htm') desc = 'HTML document';
    out.format = 'text'; out.description = desc;
    return out;
  }
  out.format = 'binary'; out.description = 'unrecognised binary';
  if (out.entropy > 7.2) out.findings.push(`High overall entropy (${out.entropy}) — encrypted, compressed or obfuscated`);
  return out;
}

const ASCII_RE = /[\x20-\x7e]{4,}/g;
const INTERESTING = {
  urls: /https?:\/\/[^\s"'<>]{4,200}/i,
  ips: /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
  registry: /\b(?:HKEY_|HKLM|HKCU|HKCR|HKU|HKCC)[\\\/][^\s"'<>]{2,160}/i,
  emails: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  dlls: /\b[\w.-]+\.(?:dll|exe|sys|ocx|cpl|scr)\b/i,
  apis: new RegExp('\\b(?:' + SUSPICIOUS_APIS.join('|') + ')\\b'),
  secrets: /\b(?:password|passwd|pwd|secret|api[_-]?key|token|connectionstring|bearer)\b/i,
};

export function extractStrings(filePath, { min = 4, max = 300, encoding = 'both' } = {}) {
  const { full, buf } = readTarget(filePath);
  const minLen = Math.max(3, Math.min(64, Number(min) || 4));
  const maxOut = Math.max(10, Math.min(2000, Number(max) || 300));
  const found = [];
  const seen = new Map();
  if (encoding !== 'wide') {
    ASCII_RE.lastIndex = 0;
    // scan in 16 MB chunks so huge files stay bounded
    const step = 16 * 1024 * 1024;
    for (let base = 0; base < buf.length; base += step) {
      const end = Math.min(buf.length, base + step);
      const slice = buf.toString('latin1', base, end);
      let m;
      while ((m = ASCII_RE.exec(slice))) {
        if (m[0].length < minLen) continue;
        const key = 'a:' + m[0];
        if (seen.has(key)) { seen.get(key).count++; continue; }
        if (found.length >= maxOut) { seen.set(key, { off: base + m.index, enc: 'ascii', text: m[0].slice(0, 500), count: 1 }); continue; }
        const item = { off: base + m.index, enc: 'ascii', text: m[0].slice(0, 500), count: 1 };
        found.push(item); seen.set(key, item);
      }
    }
  }
  if (encoding !== 'ascii' && buf.length > 1) {
    // UTF-16LE printable run: char + 0x00
    let start = -1, chars = '';
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const c = buf[i], hi = buf[i + 1];
      if (hi === 0 && c >= 0x20 && c <= 0x7e) {
        if (start < 0) { start = i; chars = ''; }
        chars += String.fromCharCode(c);
      } else {
        if (start >= 0 && chars.length >= minLen) {
          const key = 'w:' + chars;
          if (seen.has(key)) seen.get(key).count++;
          else if (found.length >= maxOut) seen.set(key, { count: 1 });
          else { const item = { off: start, enc: 'utf16le', text: chars.slice(0, 500), count: 1 }; found.push(item); seen.set(key, item); }
        }
        start = -1; chars = '';
      }
    }
    if (start >= 0 && chars.length >= minLen) {
      const key = 'w:' + chars;
      if (seen.has(key)) seen.get(key).count++;
      else if (found.length < maxOut) { const item = { off: start, enc: 'utf16le', text: chars.slice(0, 500), count: 1 }; found.push(item); seen.set(key, item); }
    }
  }
  found.sort((a, b) => a.off - b.off);
  const interesting = {};
  for (const [cat, re] of Object.entries(INTERESTING)) {
    const hits = [];
    for (const s of found) if (re.test(s.text) && !hits.includes(s.text)) { hits.push(s.text.slice(0, 200)); if (hits.length >= 25) break; }
    if (hits.length) interesting[cat] = hits;
  }
  return { path: full, size: buf.length, uniqueShown: found.length, strings: found, interesting };
}

const DISASM_CANDIDATES = [
  { cmd: 'dumpbin', args: (f) => ['/nologo', '/disasm:NOBYTES', f], name: 'dumpbin' },
  { cmd: 'objdump', args: (f) => ['-d', '--no-show-raw-insn', f], name: 'objdump' },
  { cmd: 'llvm-objdump', args: (f) => ['-d', '--no-show-raw-insn', f], name: 'llvm-objdump' },
  { cmd: 'r2', args: (f) => ['-q', '-c', 'aaa;pdf @@ entry0', f], name: 'radare2' },
  { cmd: 'radare2', args: (f) => ['-q', '-c', 'aaa;pdf @@ entry0', f], name: 'radare2' },
];
const DECOMP_CANDIDATES = [
  { cmd: 'ilspycmd', args: (f) => [f], name: 'ilspycmd' },
  { cmd: 'ildasm', args: (f) => ['/text', f], name: 'ildasm' },
  { cmd: 'monodis', args: (f) => [f], name: 'monodis' },
];
const JAVA_CANDIDATES = [
  { cmd: 'javap', args: (f) => ['-c', '-p', '-classpath', f, '-'], name: 'javap' },
];

const VS_ROOTS = [
  'C:\\Program Files\\Microsoft Visual Studio',
  'C:\\Program Files (x86)\\Microsoft Visual Studio',
];
/** Fast lookup of MSVC's dumpbin via the standard VC\Tools\MSVC\<ver>\bin\Host*\ layout. */
function quickDumpbin() {
  const cands = [];
  for (const envRoot of [process.env.VSINSTALLDIR, process.env.VCINSTALLDIR]) {
    if (!envRoot) continue;
    const vc = path.join(envRoot, 'Tools', 'MSVC');
    cands.push(vc);
  }
  for (const root of VS_ROOTS) {
    let years = [];
    try { years = fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()); } catch { continue; }
    for (const y of years) {
      let eds = [];
      try { eds = fs.readdirSync(path.join(root, y.name), { withFileTypes: true }).filter(e => e.isDirectory()); } catch { continue; }
      for (const ed of eds) cands.push(path.join(root, y.name, ed.name, 'VC', 'Tools', 'MSVC'));
    }
  }
  const hosts = [['Hostx64', 'x64'], ['Hostx64', 'x86'], ['Hostx86', 'x64'], ['Hostx86', 'x86']];
  for (const base of cands) {
    let vers = [];
    try { vers = fs.readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory()); } catch { continue; }
    for (const v of vers) for (const [h, arch] of hosts) {
      const p = path.join(base, v.name, 'bin', h, arch, 'dumpbin.exe');
      try { if (fs.statSync(p).isFile()) return p; } catch {}
    }
  }
  return null;
}

let dumpbinCache;
function findDumpbin() {
  if (dumpbinCache !== undefined) return dumpbinCache;
  dumpbinCache = quickDumpbin();
  if (dumpbinCache) return dumpbinCache;
  const roots = [
    process.env.VSINSTALLDIR && path.join(process.env.VSINSTALLDIR, 'VC'),
    process.env.VCINSTALLDIR,
    ...VS_ROOTS,
  ].filter(Boolean);
  const walk = (dir, depth) => {
    if (dumpbinCache || depth > 9) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isFile() && /^dumpbin\.exe$/i.test(e.name)) { dumpbinCache = p; return; }
      if (e.isDirectory() && depth < 9) walk(p, depth + 1);
      if (dumpbinCache) return;
    }
  };
  for (const r of roots) { if (fs.existsSync(r)) walk(r, 0); if (dumpbinCache) break; }
  return dumpbinCache;
}

function findOnPath(cmd) {
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const d of dirs) for (const e of exts) {
    const p = path.join(d, cmd + e);
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  if (cmd === 'dumpbin') return findDumpbin();
  return null;
}

function runTool(exe, args, timeout = 30000) {
  return new Promise((resolve) => {
    const env = { ...process.env, PATH: path.dirname(exe) + path.delimiter + (process.env.PATH || process.env.Path || '') };
    execFile(exe, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout || ''), stderr: String(stderr || '').slice(0, 2000) });
    });
  });
}

export async function disassembleFile(filePath, { tool, filter, limit = 400, timeout = 30000 } = {}) {
  const { full, buf } = readTarget(filePath);
  const info = analyzeFile(full);
  const ext = path.extname(full).toLowerCase();
  let pool;
  if (info.format === '.NET PE') pool = DECOMP_CANDIDATES;
  else if (info.format === 'JAR' || ext === '.class') pool = JAVA_CANDIDATES;
  else pool = DISASM_CANDIDATES;
  if (tool) pool = pool.filter(c => c.name.toLowerCase() === String(tool).toLowerCase());
  const available = [];
  let chosen = null;
  for (const c of pool) {
    const exe = findOnPath(c.cmd);
    if (exe) { available.push(c.name); if (!chosen) chosen = { ...c, exe }; }
  }
  const installed = [...DISASM_CANDIDATES, ...DECOMP_CANDIDATES, ...JAVA_CANDIDATES].filter(c => findOnPath(c.cmd)).map(c => c.name);
  if (!chosen) {
    const preview = { note: 'No matching disassembler/decompiler is installed; static analysis, strings and archive inspection still work. Install one of: ' + pool.map(c => c.name).join(', ') + (info.format === '.NET PE' ? ' (e.g. dotnet tool install -g ilspycmd)' : ''), installed };
    if (info.pe && info.pe.entryPointRva) {
      const rva = Number(info.pe.entryPointRva);
      let off = -1;
      for (const s of info.pe.sections) { if (rva >= s.virtualAddress && rva < s.virtualAddress + Math.max(s.virtualSize, s.rawSize)) { off = s.rawPointer + (rva - s.virtualAddress); break; } }
      if (off >= 0 && off < buf.length) preview.entryPointOffset = '0x' + off.toString(16);
      if (off >= 0) preview.entryPointHex = buf.subarray(off, off + 64).toString('hex').replace(/(..)/g, '$1 ').trim();
    } else if (buf.length) {
      preview.entryPointHex = buf.subarray(0, 64).toString('hex').replace(/(..)/g, '$1 ').trim();
    }
    return { path: full, format: info.format, description: info.description, ok: false, error: 'no disassembler installed', available: installed, preview };
  }
  const args = chosen.args(full);
  if (chosen.name === 'javap' && args[args.length - 1] === '-') {
    // javap needs a class name; list class files inside the archive instead.
    const names = (info.archive?.entries || []).map(e => e.name).filter(n => n.endsWith('.class')).slice(0, 60);
    return { path: full, format: info.format, tool: 'javap', ok: true, output: names.join('\n') || '(no .class entries)', note: 'class list from archive — run javap with classpath to disassemble a class' };
  }
  const r = await runTool(chosen.exe, args, timeout);
  let text = r.stdout || r.stderr || '';
  if (filter) {
    try {
      const re = new RegExp(filter, 'i');
      text = text.split(/\r?\n/).filter(l => re.test(l)).join('\n');
    } catch (e) { return { path: full, tool: chosen.name, ok: false, error: 'bad filter regex: ' + e.message }; }
  }
  const lines = text.split(/\r?\n/);
  const maxLines = Math.max(10, Math.min(2000, Number(limit) || 400));
  const sliced = lines.slice(0, maxLines).join('\n');
  return {
    path: full, format: info.format, description: info.description, tool: chosen.name, ok: r.ok, code: r.code,
    truncated: lines.length > maxLines, lines: lines.length, output: sliced.slice(0, 30000), stderr: r.stderr || undefined,
    available,
  };
}

/** Which external RE tools exist on this machine (useful for the Sharingan mode status). */
export function reToolInventory() {
  const disassemblers = DISASM_CANDIDATES.filter(c => c.cmd === 'dumpbin' ? (findOnPath('dumpbin') || quickDumpbin()) : findOnPath(c.cmd)).map(c => c.name);
  return { disassemblers, decompilers: DECOMP_CANDIDATES.filter(c => findOnPath(c.cmd)).map(c => c.name), java: JAVA_CANDIDATES.filter(c => findOnPath(c.cmd)).map(c => c.name) };
}
