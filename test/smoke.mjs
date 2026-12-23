import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseMarkdownBlocks, parseInlineTokens, sanitizeHref } from '../public/markdown.js';
import {
  buildInteractionRequest,
  clearApiKey,
  getApiKeyState,
  initializeApiKey,
  maskApiKey,
  saveApiKey,
  streamAsk,
} from '../electron/gemini.mjs';
import {
  detectFileSearchIntent,
  isAllowedRevealPath,
  searchLocalFiles,
} from '../electron/file-search.mjs';
import {
  detectAppLaunchIntent,
  isAllowedAppTarget,
  resolveAppLaunch,
} from '../electron/app-launcher.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function runElectronSmoke() {
  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  assert.ok(fs.existsSync(electronExe), `Electron binary missing at ${electronExe}`);

  return new Promise((resolve, reject) => {
    const child = spawn(electronExe, ['.', '--smoke-test'], {
      cwd: ROOT,
      env: { ...process.env, GEMINI_API_KEY: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Electron smoke test timed out.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 25000);

    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        return reject(new Error(`Electron smoke test exited ${code}.\nstdout: ${stdout}\nstderr: ${stderr}`));
      }
      const line = stdout.split(/\r?\n/).find((l) => l.includes('SMOKE_ELECTRON_OK'));
      if (!line) {
        return reject(new Error(`Missing SMOKE_ELECTRON_OK marker.\nstdout: ${stdout}\nstderr: ${stderr}`));
      }
      resolve(line);
    });
  });
}

async function runTests() {
  let passed = 0;
  const pass = (label) => {
    passed += 1;
    console.log(`PASS [${passed}] ${label}`);
  };

  // 1. Markdown parsing
  const mdSample = [
    '# Title',
    '',
    'Hello **world** *italic* `code` [Docs](https://example.com)',
    '',
    '- One',
    '- Two',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```js',
    'const x = 1;',
    '```',
  ].join('\n');
  const blocks = parseMarkdownBlocks(mdSample);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'paragraph');
  assert.equal(blocks[2].type, 'ul');
  assert.equal(blocks[3].type, 'table');
  assert.equal(blocks[4].type, 'code');
  const inline = parseInlineTokens('**b** *i* `c` [Docs](https://example.com)');
  assert.ok(inline.some((t) => t.type === 'strong' && t.value === 'b'));
  assert.ok(inline.some((t) => t.type === 'link' && t.href === 'https://example.com/'));
  pass('markdown.js block and inline parsing');

  // 2. Markdown XSS neutralization
  assert.equal(sanitizeHref('javascript:alert(1)'), null);
  assert.equal(sanitizeHref('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeHref('vbscript:x'), null);
  assert.equal(sanitizeHref('https://aistudio.google.com/apikey'), 'https://aistudio.google.com/apikey');
  const xssTokens = parseInlineTokens('<script>alert(1)</script> [bad](javascript:alert(1))');
  assert.ok(xssTokens.every((t) => t.type !== 'link'));
  assert.ok(xssTokens.map((t) => t.value || '').join('').includes('<script>alert(1)</script>'));
  pass('markdown.js XSS neutralization');

  // 3. electron/gemini.mjs key management (session-only, never touches real .env)
  const savedEnvKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = '';
  try {
    initializeApiKey(path.join(ROOT, '.env.does-not-exist'));
    assert.equal(getApiKeyState().configured, false);
    assert.equal(maskApiKey('AIzaTestKey1234567890'), 'AIza…7890');

    const saved = await saveApiKey('AIzaTestKey1234567890', false, null);
    assert.equal(saved.configured, true);
    assert.equal(saved.source, 'session');
    assert.equal(saved.keyPreview, 'AIza…7890');

    await assert.rejects(() => saveApiKey('   ', false, null));

    const cleared = await clearApiKey(false, null);
    assert.equal(cleared.configured, false);
    assert.equal(cleared.source, 'none');
    pass('electron/gemini.mjs key loading, masking, session save, and clear');

    // 4. Missing API key produces API_KEY_REQUIRED
    let missingCode = null;
    try {
      await streamAsk({ question: 'Test' }, { onEvent: () => {}, isAborted: () => false });
    } catch (err) {
      missingCode = err.code;
    }
    assert.equal(missingCode, 'API_KEY_REQUIRED');
    pass('streamAsk without API key throws API_KEY_REQUIRED');
  } finally {
    if (savedEnvKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedEnvKey;
  }

  // 5. buildInteractionRequest enforces store: false, stateless text-only history, no previous_interaction_id
  const req = buildInteractionRequest({
    question: 'What is failing here?',
    frame: {
      full: { data: Buffer.from('fake-full').toString('base64'), mimeType: 'image/jpeg', label: 'full' },
      region: { data: Buffer.from('fake-crop').toString('base64'), mimeType: 'image/png', label: 'region' },
    },
    history: [
      { role: 'user', text: 'Hi', image: 'SHOULD_BE_STRIPPED', data: 'BAD' },
      { role: 'assistant', text: 'Hello!', extra: 'IGNORED' },
    ],
    model: 'gemini-4-hydrogen',
    resolution: 'ultra_high',
    thinkingLevel: 'medium',
  });
  assert.equal(req.store, false);
  assert.equal(req.stream, true);
  assert.equal('previous_interaction_id' in req, false);
  assert.equal(req.input.length, 3);
  assert.equal(req.input[0].type, 'user_input');
  assert.deepEqual(req.input[0].content, [{ type: 'text', text: 'Hi' }]);
  assert.equal(req.input[1].type, 'model_output');
  assert.deepEqual(req.input[1].content, [{ type: 'text', text: 'Hello!' }]);
  assert.equal(req.input[2].type, 'user_input');
  assert.equal(req.input[2].content.length, 3); // 1 text + 2 transient images
  assert.equal(req.input[2].content[1].resolution, 'ultra_high');
  assert.equal(req.input[2].content[2].mime_type, 'image/png');

  assert.throws(() => buildInteractionRequest({
    question: 'Bad mime',
    frame: { data: 'abc=', mimeType: 'image/svg+xml' },
  }));
  assert.throws(() => buildInteractionRequest({
    question: 'Too many',
    frame: [
      { data: 'abc=', mimeType: 'image/png' },
      { data: 'abc=', mimeType: 'image/png' },
      { data: 'abc=', mimeType: 'image/png' },
    ],
  }));
  pass('buildInteractionRequest enforces store: false, stateless text-only history, and frame validation');

  // 6. Static privacy & zero-screenshot audit
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.mjs'), 'utf8');
  const geminiSrc = fs.readFileSync(path.join(ROOT, 'electron', 'gemini.mjs'), 'utf8');
  const fileSearchSrc = fs.readFileSync(path.join(ROOT, 'electron', 'file-search.mjs'), 'utf8');
  const appLauncherSrc = fs.readFileSync(path.join(ROOT, 'electron', 'app-launcher.mjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

  assert.ok(/store:\s*false/.test(geminiSrc), 'gemini.mjs must enforce store: false');
  assert.ok(!/previous_interaction_id/.test(geminiSrc), 'gemini.mjs must not use previous_interaction_id');
  assert.ok(/thumbnailSize:\s*\{\s*width:\s*0,\s*height:\s*0\s*\}/.test(mainSrc), 'main.mjs must disable desktopCapturer thumbnails');
  assert.ok(mainSrc.includes('setContentProtection'), 'main.mjs must call setContentProtection');
  assert.ok(!/os\.tmpdir|capture-screen\.ps1|a\.download|showSaveFilePicker/.test(mainSrc + geminiSrc + fileSearchSrc + appLauncherSrc + preloadSrc + appSrc));
  assert.ok(!/writeFile|readFile\b/.test(fileSearchSrc), 'file-search.mjs must be metadata-only (no readFile/writeFile)');
  assert.ok(!/writeFile|readFile\b|child_process|\bexec\b|\bspawn\b|powershell/i.test(appLauncherSrc), 'app-launcher.mjs must be metadata-only with zero shell execution');
  assert.ok(!/FileReader|clipboard\.read|lightbox-dialog/.test(appSrc + indexSrc), 'No upload/paste/lightbox screenshot controls allowed');
  assert.ok(!/\.src\s*=.*toDataURL/.test(appSrc), 'Must never assign encoded canvas frames to DOM img.src');
  assert.ok(appSrc.includes('canvas.width = 0'), 'Offscreen canvas must be wiped immediately');
  assert.ok(!/writeFile/.test(appSrc + preloadSrc), 'Renderer/preload must not write files');
  assert.ok(!/writeFile/.test(mainSrc.replace(/fs\.writeFileSync\(getPrefsPath\(\)[\s\S]*?\);/, '')), 'main.mjs must only write text preferences.json');
  pass('Static zero-screenshot & privacy audit across Electron + renderer');

  // 7. Scoped local file-search intent, metadata-only walk, reveal guard, and zero-screenshot enforcement
  assert.equal(detectFileSearchIntent('find my resume.pdf').isFileSearch, true);
  assert.equal(detectFileSearchIntent('where is budget.xlsx').isFileSearch, true);
  assert.equal(detectFileSearchIntent('/find notes').isFileSearch, true);
  assert.equal(detectFileSearchIntent('search downloads for invoice').isFileSearch, true);
  assert.equal(detectFileSearchIntent('what error is on my screen?').isFileSearch, false);
  assert.equal(detectFileSearchIntent('find the bug on screen').isFileSearch, false);

  const tmpSearchDir = path.join(ROOT, 'test', '.tmp-file-search-test');
  fs.rmSync(tmpSearchDir, { recursive: true, force: true });
  try {
    const nmDir = path.join(tmpSearchDir, 'node_modules');
    fs.mkdirSync(nmDir, { recursive: true });
    const reportPath = path.join(tmpSearchDir, 'quarterly-report.pdf');
    const envPath = path.join(tmpSearchDir, '.env');
    const ignoredPath = path.join(nmDir, 'ignored.pdf');
    fs.writeFileSync(reportPath, 'dummy', 'utf8');
    fs.writeFileSync(envPath, 'SECRET=1', 'utf8');
    fs.writeFileSync(ignoredPath, 'ignored', 'utf8');

    const res = await searchLocalFiles('find quarterly-report.pdf', { roots: [tmpSearchDir] });
    assert.equal(res.matchedIntent, true);
    assert.equal(res.matches.length, 1);
    assert.equal(res.matches[0].name, 'quarterly-report.pdf');
    assert.equal(res.matches[0].fullPath, reportPath);
    assert.equal(isAllowedRevealPath(reportPath, [tmpSearchDir]), true);
    assert.equal(isAllowedRevealPath(envPath, [tmpSearchDir]), false);
    assert.equal(isAllowedRevealPath(ignoredPath, [tmpSearchDir]), false);
    assert.equal(isAllowedRevealPath(path.join(ROOT, 'package.json'), [tmpSearchDir]), false);

    const noScreenReq = buildInteractionRequest({
      question: 'find quarterly-report.pdf',
      frame: { data: Buffer.from('should-drop').toString('base64'), mimeType: 'image/png' },
      fileSearchContext: res.contextText,
    });
    assert.equal(noScreenReq.store, false);
    assert.ok(
      noScreenReq.input[0].content.every((c) => c.type !== 'image'),
      'File-search request must never attach a screenshot image block'
    );
  } finally {
    fs.rmSync(tmpSearchDir, { recursive: true, force: true });
  }
  pass('Scoped metadata-only file search, reveal allowlist, and zero-screenshot enforcement');

  // 8. Safe local app launcher intent, matching, and allowlist enforcement
  assert.equal(detectAppLaunchIntent('open Zen browser').isAppLaunch, true);
  assert.equal(detectAppLaunchIntent('launch Spotify').isAppLaunch, true);
  assert.equal(detectAppLaunchIntent('/open notepad').isAppLaunch, true);
  assert.equal(detectAppLaunchIntent('please start VS Code').isAppLaunch, true);
  assert.equal(detectAppLaunchIntent('what is open on my screen?').isAppLaunch, false);
  assert.equal(detectAppLaunchIntent('open resume.pdf').isAppLaunch, false);
  assert.equal(detectAppLaunchIntent('open https://example.com').isAppLaunch, false);
  assert.equal(detectAppLaunchIntent('open chrome and explain this error').isAppLaunch, false);

  const tmpAppDir = path.join(ROOT, 'test', '.tmp-app-launch-test');
  fs.rmSync(tmpAppDir, { recursive: true, force: true });
  try {
    fs.mkdirSync(tmpAppDir, { recursive: true });
    const zenPath = path.join(tmpAppDir, 'Zen.lnk');
    const codePath = path.join(tmpAppDir, 'Visual Studio Code.lnk');
    const evilBat = path.join(tmpAppDir, 'evil.bat');
    fs.writeFileSync(zenPath, 'dummy', 'utf8');
    fs.writeFileSync(codePath, 'dummy', 'utf8');
    fs.writeFileSync(evilBat, '@echo off', 'utf8');

    const zenRes = resolveAppLaunch('open Zen browser', { roots: [tmpAppDir], includeBuiltins: false });
    assert.equal(zenRes.matchedIntent, true);
    assert.equal(zenRes.bestMatch?.name, 'Zen');
    assert.equal(isAllowedAppTarget(zenRes.bestMatch, [tmpAppDir]), true);

    const vsRes = resolveAppLaunch('open vscode', { roots: [tmpAppDir], includeBuiltins: false });
    assert.equal(vsRes.matchedIntent, true);
    assert.equal(vsRes.bestMatch?.name, 'Visual Studio Code');

    assert.equal(isAllowedAppTarget({ kind: 'shortcut', targetPath: evilBat }, [tmpAppDir]), false);
    assert.equal(isAllowedAppTarget({ kind: 'shortcut', targetPath: path.join(tmpAppDir, '..', 'evil.lnk') }, [tmpAppDir]), false);
    assert.equal(isAllowedAppTarget({ kind: 'builtin', targetPath: 'C:\\Temp\\arbitrary.exe' }, [tmpAppDir]), false);
    assert.equal(isAllowedAppTarget({ kind: 'builtin', targetPath: 'ms-settings:' }, [tmpAppDir]), true);
  } finally {
    fs.rmSync(tmpAppDir, { recursive: true, force: true });
  }
  pass('Safe local app launcher intent, matching, and allowlist enforcement');

  // 9. Packaging config, permission/crash resilience, and input edge cases
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.build?.compression, 'maximum', 'build.compression must be maximum');
  assert.equal(pkg.build?.win?.signExecutable, false, 'build.win.signExecutable must be false to keep embedded icon');
  assert.ok(Array.isArray(pkg.build?.files) && pkg.build.files.includes('!.env'), 'build.files must exclude .env');
  assert.ok(pkg.build.files.includes('build/icon.png'), 'build.files must include build/icon.png');
  assert.ok(fs.existsSync(path.join(ROOT, 'build', 'icon.png')), 'build/icon.png must exist');
  assert.equal(pkg.build?.nsis?.artifactName, 'ScreenLens-Setup.exe', 'NSIS artifact name must be ScreenLens-Setup.exe');

  assert.ok(mainSrc.includes('setPermissionRequestHandler'), 'main.mjs must restrict permission requests');
  assert.ok(mainSrc.includes('setPermissionCheckHandler'), 'main.mjs must restrict permission checks');
  assert.ok(mainSrc.includes('render-process-gone'), 'main.mjs must handle renderer crashes');
  assert.ok(mainSrc.includes('unhandledRejection'), 'main.mjs must guard against unhandled rejections');

  assert.equal(isAllowedRevealPath('..\\..\\.env'), false, 'Relative traversal path must be rejected');
  assert.equal(isAllowedRevealPath(''), false, 'Empty reveal path must be rejected');
  assert.equal(detectFileSearchIntent('').isFileSearch, false, 'Empty prompt must not trigger file search');
  assert.equal(detectFileSearchIntent('   ').isFileSearch, false, 'Whitespace prompt must not trigger file search');
  assert.throws(() => buildInteractionRequest({ question: '   ' }), 'Whitespace question must throw');
  assert.throws(() => buildInteractionRequest({ question: 'x'.repeat(20001) }), 'Overlong question must throw');
  assert.throws(
    () => buildInteractionRequest({ question: 'hi', frame: { data: '', mimeType: 'image/png' } }),
    'Empty frame data must throw'
  );
  pass('Packaging config, permission/crash resilience, and input edge cases');

  // 10. Real Electron headless smoke test (top-center liquid glass + zero-storage checks)
  const electronLine = await runElectronSmoke();
  console.log(`  ${electronLine}`);
  const markerIdx = electronLine.indexOf('SMOKE_ELECTRON_OK');
  const electronJson = JSON.parse(electronLine.slice(markerIdx + 'SMOKE_ELECTRON_OK'.length).trim());
  assert.equal(electronJson.topCenterAligned, true, 'Window must be anchored flush at top-center');
  assert.equal(electronJson.domCheck.flushToTopEdge, true, 'Dome must sit flush against top screen edge');
  assert.ok(electronJson.domCheck.compactWidth >= 210 && electronJson.domCheck.compactWidth <= 240, `Expected compact width 210-240, got ${electronJson.domCheck.compactWidth}`);
  assert.ok(electronJson.domCheck.compactHeight >= 72 && electronJson.domCheck.compactHeight <= 88, `Expected compact height 72-88, got ${electronJson.domCheck.compactHeight}`);
  assert.equal(electronJson.domCheck.surfaceIsMinimal, true, 'Surface must omit model selector, source bar, chips, and badges');
  assert.equal(electronJson.domCheck.bodyBgTransparent, true, 'Transparent body required for liquid glass');
  assert.equal(electronJson.domCheck.hasGlassIsland, true, '.glass-island missing');
  assert.equal(electronJson.domCheck.hasLiquidPrism, true, '.liquid-prism missing');
  assert.equal(electronJson.domCheck.hasPrismCanvas, true, 'Expected #prism-canvas for native WebGL2 prism');
  assert.equal(electronJson.domCheck.hasGenieCanvas, true, 'Expected #genie-canvas for native WebGL2 Genie');
  assert.equal(electronJson.domCheck.hasBackdropBlur, true, 'Liquid glass backdrop-filter blur missing');
  assert.equal(electronJson.domCheck.hasFinishHide, true, 'window.screenLens.finishHide missing');
  assert.equal(electronJson.domCheck.hasSetIgnoreMouse, true, 'window.screenLens.setIgnoreMouse missing');
  assert.equal(electronJson.domCheck.hasSetSettingsOpen, true, 'window.screenLens.setSettingsOpen missing');
  assert.equal(electronJson.domCheck.hasSearchFiles, true, 'window.screenLens.searchFiles missing');
  assert.equal(electronJson.domCheck.hasRevealFile, true, 'window.screenLens.revealFile missing');
  assert.equal(electronJson.domCheck.hasLaunchApp, true, 'window.screenLens.launchApp missing');
  assert.equal(electronJson.domCheck.hasHistoryControls, true, 'History modal controls missing');
  assert.equal(electronJson.domCheck.hasA11yControls, true, 'Accessibility controls missing');
  assert.equal(electronJson.allThumbsEmpty, true, 'desktopCapturer thumbnails must be empty');
  assert.equal(electronJson.hotkeyRegistered, true, 'Global hotkey must register');
  assert.equal(electronJson.contentProtectionEnabled, true, 'Content protection must be enabled');
  assert.deepEqual(electronJson.consoleErrors, [], 'Console errors must be empty');
  pass('Real Electron --smoke-test (connected minimal liquid glass dome, optical prism, zero-thumb desktopCapturer, hotkey, 0 console errors)');

  console.log(`\nALL ${passed} CHECKS PASSED`);
}

runTests().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
