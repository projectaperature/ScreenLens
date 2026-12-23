import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Strictly metadata-only local Windows app launcher.
// Zero file-content reads, zero disk writes, zero shell/command execution.

const MAX_DEPTH = 4;
const MAX_ENTRIES = 2000;
const MAX_CANDIDATES = 4;
const MIN_MATCH_SCORE = 60;

const EXPLICIT_CMD_RE = /^\/(?:open|launch|start)\s+(.+)$/i;
const NATURAL_LAUNCH_RE =
  /^(?:please\s+|can you\s+|could you\s+|would you\s+)?(?:open|launch|start|run)\s+(?:up\s+)?(?:the\s+)?(.+?)(?:\s+(?:app|application|program|software))?(?:\s+for me)?[.!?]*$/i;

const NEGATIVE_SCREEN_RE =
  /\b(?:on my screen|on screen|this tab|this window|this link|this page|screenshot|image|photo|picture|what is|explain|how to|why)\b/i;
const MULTI_ACTION_RE = /\s+(?:and|then|to check|to see|to find|to read|to view)\s+/i;
const URL_RE = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|org|net|io|dev|edu|gov|app|co|me)\b)/i;
const DOC_EXT_RE =
  /\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|json|xml|yaml|yml|py|js|mjs|cjs|ts|tsx|jsx|html|css|java|cpp|c|cs|go|rs|sql|log|png|jpe?g|webp|gif|svg|mp4|mkv|avi|mov|mp3|wav|flac|zip|rar|7z|bat|ps1|cmd|sh)$/i;
const IGNORED_SHORTCUT_RE = /\b(?:uninstall|remove|help|readme|manual|documentation|website|web page|license|changelog|release notes|repair|reset|update)\b/i;

const APP_ALIASES = new Map([
  ['vscode', 'visual studio code'],
  ['vs code', 'visual studio code'],
  ['code', 'visual studio code'],
  ['zen browser', 'zen'],
  ['chrome', 'google chrome'],
  ['edge', 'microsoft edge'],
  ['ms edge', 'microsoft edge'],
  ['word', 'microsoft word'],
  ['excel', 'microsoft excel'],
  ['powerpoint', 'microsoft powerpoint'],
  ['ppt', 'microsoft powerpoint'],
  ['outlook', 'microsoft outlook'],
  ['teams', 'microsoft teams'],
  ['obs', 'obs studio'],
  ['explorer', 'file explorer'],
  ['calc', 'calculator'],
  ['terminal', 'windows terminal'],
  ['wt', 'windows terminal'],
  ['settings', 'windows settings'],
  ['cmd', 'command prompt'],
  ['taskmgr', 'task manager'],
  ['snip', 'snipping tool'],
]);

const GENERIC_CATEGORY_WORDS = new Set([
  'browser',
  'editor',
  'player',
  'client',
  'messenger',
  'ide',
  'app',
  'application',
  'program',
  'software',
  'desktop',
]);

function getWindowsBuiltins() {
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const system32 = path.join(windir, 'System32');
  const candidates = [
    { id: 'builtin:notepad', name: 'Notepad', kind: 'builtin', targetPath: path.join(system32, 'notepad.exe') },
    { id: 'builtin:calculator', name: 'Calculator', kind: 'builtin', targetPath: path.join(system32, 'calc.exe') },
    { id: 'builtin:paint', name: 'Paint', kind: 'builtin', targetPath: path.join(system32, 'mspaint.exe') },
    { id: 'builtin:explorer', name: 'File Explorer', kind: 'builtin', targetPath: path.join(windir, 'explorer.exe') },
    { id: 'builtin:taskmgr', name: 'Task Manager', kind: 'builtin', targetPath: path.join(system32, 'Taskmgr.exe') },
    { id: 'builtin:snippingtool', name: 'Snipping Tool', kind: 'builtin', targetPath: path.join(system32, 'SnippingTool.exe') },
    { id: 'builtin:control', name: 'Control Panel', kind: 'builtin', targetPath: path.join(system32, 'control.exe') },
    { id: 'builtin:cmd', name: 'Command Prompt', kind: 'builtin', targetPath: path.join(system32, 'cmd.exe') },
    { id: 'builtin:settings', name: 'Windows Settings', kind: 'builtin', targetPath: 'ms-settings:' },
  ];

  const available = [];
  for (const entry of candidates) {
    if (entry.targetPath === 'ms-settings:') {
      available.push(entry);
    } else {
      try {
        if (fs.existsSync(entry.targetPath)) {
          available.push(entry);
        }
      } catch {
        // Skip inaccessible built-ins
      }
    }
  }
  return available;
}

function getAllowedBuiltinPaths() {
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const system32 = path.join(windir, 'System32');
  return new Set([
    path.normalize(path.join(system32, 'notepad.exe')).toLowerCase(),
    path.normalize(path.join(system32, 'calc.exe')).toLowerCase(),
    path.normalize(path.join(system32, 'mspaint.exe')).toLowerCase(),
    path.normalize(path.join(windir, 'explorer.exe')).toLowerCase(),
    path.normalize(path.join(system32, 'Taskmgr.exe')).toLowerCase(),
    path.normalize(path.join(system32, 'SnippingTool.exe')).toLowerCase(),
    path.normalize(path.join(system32, 'control.exe')).toLowerCase(),
    path.normalize(path.join(system32, 'cmd.exe')).toLowerCase(),
    'ms-settings:',
  ]);
}

function normalizeLabel(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9\s.+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripCategoryWords(normalized) {
  const parts = normalized.split(' ').filter((w) => w && !GENERIC_CATEGORY_WORDS.has(w));
  return parts.join(' ').trim();
}

export function detectAppLaunchIntent(question) {
  const raw = typeof question === 'string' ? question.trim() : '';
  if (!raw) return { isAppLaunch: false, target: '' };

  let target = '';
  const explicitMatch = raw.match(EXPLICIT_CMD_RE);
  if (explicitMatch) {
    target = explicitMatch[1].trim().replace(/[.!?]+$/, '').trim();
  } else {
    const naturalMatch = raw.match(NATURAL_LAUNCH_RE);
    if (!naturalMatch) {
      return { isAppLaunch: false, target: '' };
    }
    target = naturalMatch[1].trim();
  }

  if (!target || target.length > 60) {
    return { isAppLaunch: false, target: '' };
  }
  if (NEGATIVE_SCREEN_RE.test(raw) || NEGATIVE_SCREEN_RE.test(target)) {
    return { isAppLaunch: false, target: '' };
  }
  if (MULTI_ACTION_RE.test(target)) {
    return { isAppLaunch: false, target: '' };
  }
  if (URL_RE.test(target)) {
    return { isAppLaunch: false, target: '' };
  }
  if (DOC_EXT_RE.test(target)) {
    return { isAppLaunch: false, target: '' };
  }

  return { isAppLaunch: true, target };
}

export function getTrustedShortcutRoots() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const programData = process.env.ProgramData || 'C:\\ProgramData';
  const publicDir = process.env.PUBLIC || path.join(path.dirname(home), 'Public');

  const candidates = [
    path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(home, 'Desktop'),
    path.join(publicDir, 'Desktop'),
  ];

  const seen = new Set();
  const roots = [];
  for (const dir of candidates) {
    try {
      const real = fs.realpathSync(dir);
      const key = real.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        roots.push(real);
      }
    } catch {
      // Ignore missing shortcut directories
    }
  }
  return roots;
}

export function discoverInstalledApps({ roots = null, includeBuiltins = true } = {}) {
  const searchRoots = Array.isArray(roots) ? roots : getTrustedShortcutRoots();
  const apps = [];
  const seenKeys = new Set();
  let visited = 0;

  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH || visited >= MAX_ENTRIES) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (visited >= MAX_ENTRIES) break;
      visited += 1;

      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
        continue;
      }

      if (!entry.isFile() || !/\.lnk$/i.test(entry.name)) continue;
      const baseName = entry.name.replace(/\.lnk$/i, '').trim();
      if (!baseName || IGNORED_SHORTCUT_RE.test(baseName)) continue;

      const normKey = `shortcut:${normalizeLabel(baseName)}`;
      if (seenKeys.has(normKey)) continue;
      seenKeys.add(normKey);

      apps.push({
        id: normKey,
        name: baseName,
        kind: 'shortcut',
        targetPath: fullPath,
      });
    }
  };

  for (const root of searchRoots) {
    walk(root, 0);
  }

  if (includeBuiltins) {
    for (const builtin of getWindowsBuiltins()) {
      const normKey = `builtin:${normalizeLabel(builtin.name)}`;
      if (!seenKeys.has(normKey)) {
        seenKeys.add(normKey);
        apps.push(builtin);
      }
    }
  }

  return apps;
}

function scoreCandidate(queryNorm, queryCore, aliasNorm, appName) {
  const nameNorm = normalizeLabel(appName);
  const nameCore = stripCategoryWords(nameNorm);
  if (!nameNorm) return 0;

  let best = 0;
  const targets = [queryNorm];
  if (aliasNorm && aliasNorm !== queryNorm) targets.push(aliasNorm);
  if (queryCore && queryCore !== queryNorm) targets.push(queryCore);

  for (let i = 0; i < targets.length; i += 1) {
    const q = targets[i];
    const penalty = i === 0 ? 0 : i === 1 ? 2 : 8;
    if (!q) continue;

    if (nameNorm === q) {
      best = Math.max(best, 100 - penalty);
    } else if (nameCore && nameCore === q) {
      best = Math.max(best, 94 - penalty);
    } else if (nameNorm.startsWith(`${q} `) || nameNorm.startsWith(q)) {
      best = Math.max(best, 84 - penalty);
    } else if (nameNorm.split(' ').includes(q)) {
      best = Math.max(best, 76 - penalty);
    } else if (q.length >= 3 && nameNorm.includes(q)) {
      best = Math.max(best, 66 - penalty);
    } else if (nameNorm.length >= 3 && q.startsWith(nameNorm) && q.includes(' ')) {
      best = Math.max(best, 64 - penalty);
    } else {
      const qTokens = q.split(' ').filter((t) => t.length >= 2);
      if (qTokens.length >= 2) {
        const nameTokens = new Set(nameNorm.split(' '));
        const matched = qTokens.filter((t) => nameTokens.has(t)).length;
        if (matched === qTokens.length) {
          best = Math.max(best, 80 - penalty);
        } else if (matched > 0 && matched / qTokens.length >= 0.6) {
          best = Math.max(best, 62 - penalty);
        }
      }
    }
  }

  return best;
}

export function matchInstalledApps(target, apps) {
  const queryNorm = normalizeLabel(target);
  if (!queryNorm || !Array.isArray(apps)) return [];

  const aliasNorm = APP_ALIASES.get(queryNorm) || '';
  const queryCore = stripCategoryWords(queryNorm);

  const scored = [];
  for (const app of apps) {
    const score = scoreCandidate(queryNorm, queryCore, aliasNorm, app.name);
    if (score >= MIN_MATCH_SCORE) {
      scored.push({
        id: app.id,
        name: app.name,
        kind: app.kind,
        targetPath: app.targetPath,
        score,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.name.length - b.name.length;
  });

  return scored.slice(0, MAX_CANDIDATES);
}

export function isAllowedAppTarget(targetObj, customRoots = null) {
  if (!targetObj || typeof targetObj !== 'object') return false;
  const kind = targetObj.kind;
  const rawPath = typeof targetObj.targetPath === 'string' ? targetObj.targetPath.trim() : '';
  if (!rawPath || rawPath.includes('\0')) return false;

  if (kind === 'builtin') {
    const allowed = getAllowedBuiltinPaths();
    if (rawPath === 'ms-settings:') {
      return allowed.has('ms-settings:');
    }
    const normalized = path.normalize(rawPath).toLowerCase();
    return allowed.has(normalized);
  }

  if (kind === 'shortcut') {
    if (!/\.lnk$/i.test(rawPath)) return false;
    const roots = Array.isArray(customRoots) ? customRoots : getTrustedShortcutRoots();
    let realTarget;
    try {
      realTarget = fs.realpathSync(rawPath);
    } catch {
      return false;
    }
    const targetLower = realTarget.toLowerCase();
    for (const root of roots) {
      let realRoot;
      try {
        realRoot = fs.realpathSync(root);
      } catch {
        continue;
      }
      const rootLower = realRoot.toLowerCase();
      const prefix = rootLower.endsWith(path.sep) ? rootLower : rootLower + path.sep;
      if (targetLower.startsWith(prefix) && /\.lnk$/i.test(realTarget)) {
        return true;
      }
    }
    return false;
  }

  return false;
}

export function resolveAppLaunch(question, options = {}) {
  const intent = detectAppLaunchIntent(question);
  if (!intent.isAppLaunch) {
    return { matchedIntent: false, target: '', bestMatch: null, candidates: [] };
  }

  const apps = discoverInstalledApps(options);
  const candidates = matchInstalledApps(intent.target, apps);
  return {
    matchedIntent: true,
    target: intent.target,
    bestMatch: candidates[0] || null,
    candidates,
  };
}
