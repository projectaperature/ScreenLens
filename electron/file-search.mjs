import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Strictly metadata-only local file location search.
// Zero file-content reads, zero disk writes, zero temp files.

const MAX_DEPTH = 6;
const MAX_ENTRIES = 25000;
const TIMEOUT_MS = 1800;
const MAX_RESULTS = 12;

const BLOCKED_DIRS = new Set([
  'appdata',
  'programdata',
  'windows',
  'program files',
  'program files (x86)',
  '$recycle.bin',
  'system volume information',
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.cache',
  '.npm',
  '.yarn',
  '.pnpm-store',
  '.vscode',
  '.idea',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'obj',
  'win-unpacked',
]);

const BLOCKED_FILE_PATTERNS = [
  /^\.env(?:\.|$)/i,
  /\.(pem|key|pfx|p12|kdbx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /credentials|ntuser\.dat/i,
];

const FOLDER_HINTS = [
  'downloads',
  'desktop',
  'documents',
  'pictures',
  'videos',
  'music',
  'onedrive',
];

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'my', 'me', 'i', 'is', 'are', 'was', 'were', 'do', 'does', 'did',
  'find', 'locate', 'search', 'where', 'which', 'what', 'whose', 'who', 'can', 'you',
  'please', 'help', 'show', 'tell', 'give', 'get', 'list', 'check', 'look', 'for',
  'in', 'on', 'at', 'of', 'to', 'from', 'with', 'about', 'it', 'this', 'that', 'any',
  'have', 'saved', 'save', 'put', 'stored', 'store', 'download', 'downloaded',
  'file', 'files', 'folder', 'folders', 'directory', 'directories', 'path', 'location',
  'computer', 'pc', 'laptop', 'drive', 'disk', 'called', 'named', 'name',
  'downloads', 'desktop', 'documents', 'pictures', 'videos', 'music', 'onedrive',
]);

const FILE_TYPE_EXTENSIONS = [
  [/\bpdfs?\b/i, '.pdf'],
  [/\bword docs?\b|\bdocx\b/i, '.docx'],
  [/\bexcel\b|\bspreadsheets?\b|\bxlsx\b/i, '.xlsx'],
  [/\bpowerpoints?\b|\bpptx\b/i, '.pptx'],
  [/\bzip(?:ped)?\b|\barchives?\b/i, '.zip'],
  [/\binstallers?\b/i, '.exe'],
  [/\bshortcuts?\b/i, '.lnk'],
  [/\brecordings?\b/i, '.mp4'],
];

const EXPLICIT_CMD_RE = /^\/(?:find|search|locate|file)\s+(.+)/i;
const NEGATIVE_SCREEN_RE = /\b(?:on my screen|on screen|on this (?:page|screen|window|tab)|in this (?:screenshot|image|photo|picture|error)|visible here|what(?:'s| is) on my screen)\b/i;
const SEARCH_VERB_RE = /\b(?:find|locate|search|where\s+(?:is|are)|where\s+did\s+i\s+(?:save|put|download)|which\s+folder|what\s+folder|path\s+(?:of|to)|do\s+i\s+have)\b/i;
const FILE_TARGET_RE = /\b(?:file|files|folder|folders|directory|document|documents|download|downloads|desktop|pictures|videos|music|onedrive|pc|computer|drive|disk|saved|location|pdf|word doc|excel|spreadsheet|powerpoint|zip|installer|shortcut|recording)\b/i;
const FILENAME_TOKEN_RE = /(?:^|[\s"'`(\[])([a-z0-9._-]+\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|json|xml|yaml|yml|zip|rar|7z|exe|msi|lnk|png|jpe?g|webp|gif|svg|mp4|mkv|avi|mov|mp3|wav|flac|py|js|mjs|cjs|ts|tsx|jsx|html|css|java|cpp|c|cs|go|rs|sql|log|ini|cfg|bat|ps1))(?:$|[\s"'`)\]?,!])/gi;

function isBlockedFileName(name) {
  return BLOCKED_FILE_PATTERNS.some((re) => re.test(name));
}

function isBlockedDirName(name) {
  return BLOCKED_DIRS.has(String(name || '').toLowerCase());
}

export function getDefaultSearchRoots() {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads'),
    path.join(home, 'Pictures'),
    path.join(home, 'Videos'),
    path.join(home, 'Music'),
    path.join(home, 'OneDrive'),
  ];

  try {
    const entries = fs.readdirSync(home, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && /^onedrive\s*-\s*/i.test(entry.name)) {
        candidates.push(path.join(home, entry.name));
      }
    }
  } catch {
    // Ignore unreadable home directory entries
  }

  const seen = new Set();
  const roots = [];
  for (const dir of candidates) {
    try {
      const resolved = path.resolve(dir);
      const key = resolved.toLowerCase();
      if (seen.has(key)) continue;
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seen.add(key);
        roots.push(resolved);
      }
    } catch {
      // Skip inaccessible roots
    }
  }
  return roots;
}

export function detectFileSearchIntent(question) {
  const raw = typeof question === 'string' ? question.trim() : '';
  if (!raw) return { isFileSearch: false };

  let queryBody = raw;
  let explicit = false;

  const cmdMatch = EXPLICIT_CMD_RE.exec(raw);
  if (cmdMatch) {
    explicit = true;
    queryBody = cmdMatch[1].trim();
  } else {
    if (NEGATIVE_SCREEN_RE.test(raw)) {
      return { isFileSearch: false };
    }
    const hasVerb = SEARCH_VERB_RE.test(raw);
    const hasTarget = FILE_TARGET_RE.test(raw);
    FILENAME_TOKEN_RE.lastIndex = 0;
    const hasFilename = FILENAME_TOKEN_RE.test(raw);
    if (!hasFilename && !(hasVerb && hasTarget)) {
      return { isFileSearch: false };
    }
  }

  const extensions = new Set();
  const filenameTerms = [];
  FILENAME_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = FILENAME_TOKEN_RE.exec(queryBody)) !== null) {
    const token = m[1].toLowerCase();
    const ext = path.extname(token);
    if (ext) extensions.add(ext);
    const stem = ext ? token.slice(0, -ext.length) : token;
    if (stem && stem.length >= 2) filenameTerms.push(stem);
  }

  for (const [re, ext] of FILE_TYPE_EXTENSIONS) {
    if (re.test(queryBody)) extensions.add(ext);
  }

  let folderHint = null;
  const lower = queryBody.toLowerCase();
  for (const hint of FOLDER_HINTS) {
    if (new RegExp(`\\b${hint}\\b`, 'i').test(lower)) {
      folderHint = hint;
      break;
    }
  }

  // Extract meaningful search terms from query body
  const terms = [];
  const seenTerms = new Set();
  const pushTerm = (t) => {
    const clean = t.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (clean.length < 2 || STOP_WORDS.has(clean) || seenTerms.has(clean)) return;
    seenTerms.add(clean);
    terms.push(clean);
  };

  for (const ft of filenameTerms) pushTerm(ft);

  const rawTokens = queryBody
    .replace(/["'`]/g, ' ')
    .split(/[\s,?;:!()[\]{}\\/]+/);

  for (const tok of rawTokens) {
    const ext = path.extname(tok).toLowerCase();
    if (ext && extensions.has(ext)) {
      const stem = tok.slice(0, -ext.length);
      if (stem) pushTerm(stem);
      continue;
    }
    pushTerm(tok);
  }

  // If user didn't pass any terms or extensions on non-explicit prompt, avoid spurious searches
  if (!explicit && terms.length === 0 && extensions.size === 0) {
    return { isFileSearch: false };
  }

  return {
    isFileSearch: true,
    rawQuery: queryBody,
    terms,
    extensions: [...extensions],
    folderHint,
  };
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function scoreCandidate(entryName, isDir, intent) {
  const lower = entryName.toLowerCase();
  const ext = path.extname(lower);
  const stem = isDir || !ext ? lower : lower.slice(0, -ext.length);

  if (intent.extensions.length > 0 && !isDir && !intent.extensions.includes(ext)) {
    return 0;
  }

  if (intent.terms.length === 0) {
    // Extension-only query (e.g., "find pdfs in downloads")
    return intent.extensions.length > 0 && !isDir ? 35 : 0;
  }

  let matchedCount = 0;
  let score = 0;

  for (const term of intent.terms) {
    if (stem === term || lower === term) {
      matchedCount += 1;
      score += 120;
    } else if (stem.startsWith(term) || lower.startsWith(term)) {
      matchedCount += 1;
      score += 80;
    } else if (lower.includes(term)) {
      matchedCount += 1;
      score += 55;
    }
  }

  if (matchedCount === 0) return 0;
  if (matchedCount === intent.terms.length) score += 45;
  if (intent.extensions.length > 0 && intent.extensions.includes(ext)) score += 20;
  return score;
}

export async function searchLocalFiles(question, options = {}) {
  const intent = detectFileSearchIntent(question);
  if (!intent.isFileSearch) {
    return { matchedIntent: false, matches: [], contextText: '' };
  }

  const baseRoots = Array.isArray(options.roots) && options.roots.length > 0
    ? options.roots.map((r) => path.resolve(r))
    : getDefaultSearchRoots();

  const roots = [...baseRoots].sort((a, b) => {
    if (!intent.folderHint) return 0;
    const aHit = path.basename(a).toLowerCase().includes(intent.folderHint) ? 0 : 1;
    const bHit = path.basename(b).toLowerCase().includes(intent.folderHint) ? 0 : 1;
    return aHit - bHit;
  });

  const maxDepth = Number.isInteger(options.maxDepth) ? options.maxDepth : MAX_DEPTH;
  const maxEntries = Number.isInteger(options.maxEntries) ? options.maxEntries : MAX_ENTRIES;
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : TIMEOUT_MS;
  const maxResults = Number.isInteger(options.maxResults) ? options.maxResults : MAX_RESULTS;

  const deadline = Date.now() + timeoutMs;
  let scanned = 0;
  let truncated = false;
  const candidates = [];

  for (const root of roots) {
    if (Date.now() > deadline || scanned >= maxEntries) {
      truncated = true;
      break;
    }

    const stack = [{ dir: root, depth: 0 }];
    while (stack.length > 0) {
      if (Date.now() > deadline || scanned >= maxEntries) {
        truncated = true;
        break;
      }

      const { dir, depth } = stack.pop();
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        scanned += 1;
        if (scanned >= maxEntries) {
          truncated = true;
          break;
        }

        const name = entry.name;
        if (entry.isSymbolicLink()) continue;
        const isDir = entry.isDirectory();
        if (isDir && isBlockedDirName(name)) continue;
        if (!isDir && isBlockedFileName(name)) continue;

        const fullPath = path.join(dir, name);
        const score = scoreCandidate(name, isDir, intent);
        if (score > 0) {
          const hintBonus = intent.folderHint && fullPath.toLowerCase().includes(intent.folderHint) ? 15 : 0;
          candidates.push({
            name,
            fullPath,
            folder: dir,
            isDirectory: isDir,
            score: score + hintBonus,
          });
        }

        if (isDir && depth < maxDepth) {
          stack.push({ dir: fullPath, depth: depth + 1 });
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const topCandidates = candidates.slice(0, maxResults * 3);

  const matches = [];
  for (const c of topCandidates) {
    try {
      const st = await fsp.stat(c.fullPath);
      matches.push({
        name: c.name,
        fullPath: c.fullPath,
        folder: c.folder,
        isDirectory: c.isDirectory,
        sizeBytes: c.isDirectory ? null : st.size,
        modifiedAt: st.mtime.toISOString(),
        score: c.score,
      });
    } catch {
      // Skip vanished or inaccessible files
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.modifiedAt.localeCompare(a.modifiedAt);
  });

  const finalMatches = matches.slice(0, maxResults).map(({ score: _score, ...rest }) => rest);

  const lines = [
    '[LOCAL FILE SEARCH RESULTS — NO SCREENSHOT CAPTURED, NO FILE CONTENTS READ]',
    `Query terms: ${intent.terms.length ? intent.terms.join(', ') : '(extension filter only)'}`,
    `Extensions filter: ${intent.extensions.length ? intent.extensions.join(', ') : 'any'}`,
    `Searched roots: ${roots.join(' | ')}`,
    `Entries scanned: ${scanned}${truncated ? ' (stopped early at safety/time limit)' : ''}`,
    `Matches found: ${finalMatches.length}`,
  ];

  if (finalMatches.length > 0) {
    lines.push('Results:');
    finalMatches.forEach((m, idx) => {
      const kind = m.isDirectory ? 'Folder' : `File, ${formatSize(m.sizeBytes)}`;
      lines.push(`${idx + 1}. ${m.name} (${kind}, modified ${m.modifiedAt}) — Path: ${m.fullPath}`);
    });
  } else {
    lines.push('Results: No matching files or folders were found in the allowed user folders.');
  }

  return {
    matchedIntent: true,
    intent,
    matches: finalMatches,
    truncated,
    scanned,
    contextText: lines.join('\n'),
  };
}

export function isAllowedRevealPath(targetPath, roots = getDefaultSearchRoots()) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  let realTarget;
  try {
    const resolvedTarget = path.resolve(targetPath);
    if (!fs.existsSync(resolvedTarget)) return false;
    realTarget = fs.realpathSync(resolvedTarget);
  } catch {
    return false;
  }

  const targetLower = realTarget.toLowerCase();
  let matchedRoot = null;
  for (const root of roots) {
    let realRoot;
    try {
      realRoot = fs.realpathSync(path.resolve(root));
    } catch {
      continue;
    }
    const rootLower = realRoot.toLowerCase();
    const withSep = rootLower.endsWith(path.sep) ? rootLower : rootLower + path.sep;
    if (targetLower === rootLower || targetLower.startsWith(withSep)) {
      matchedRoot = realRoot;
      break;
    }
  }
  if (!matchedRoot) return false;

  const rel = path.relative(matchedRoot, realTarget);
  const parts = rel.split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const isLast = i === parts.length - 1;
    if (!isLast && isBlockedDirName(part)) return false;
    if (isLast && isBlockedFileName(part)) return false;
  }

  try {
    const st = fs.statSync(realTarget);
    if (st.isDirectory() && isBlockedDirName(path.basename(realTarget))) {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}
