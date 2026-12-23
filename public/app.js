import { renderMarkdownToFragment } from './markdown.js';
import { createGenieRenderer, createPrismRenderer } from './gl-effects.js';

const STORAGE_KEY = 'screenlens.ui.prefs.v3';
const HISTORY_STORAGE_KEY = 'screenlens.sessions.v1';
const MAX_HISTORY_SESSIONS = 30;
const MAX_SESSION_MESSAGES = 40;
const MAX_FULL_EDGE = 2560;
const GENIE_OPEN_MS = 380;
const GENIE_CLOSE_MS = 260;

const api = window.screenLens;
const systemReducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
let prefersReducedMotion = systemReducedMotion;
const TYPING_IDLE_MS = 6500;

const el = {
  liveVideo: document.getElementById('live-video'),
  bezelGlow: document.getElementById('bezel-glow'),
  genieCanvas: document.getElementById('genie-canvas'),
  glassWrap: document.getElementById('glass-wrap'),
  glassIsland: document.getElementById('glass-island'),
  fillets: [...document.querySelectorAll('.fillet')],
  ghostControls: document.querySelector('.ghost-controls'),
  islandBody: document.getElementById('island-body'),
  liquidPrism: document.getElementById('liquid-prism'),
  prismCanvas: document.getElementById('prism-canvas'),
  crownSpecular: document.getElementById('crown-specular'),

  newChatBtn: document.getElementById('new-chat-btn'),
  historyBtn: document.getElementById('history-btn'),
  settingsBtn: document.getElementById('settings-btn'),
  keyAlertDot: document.getElementById('key-alert-dot'),
  hideBtn: document.getElementById('hide-btn'),

  messages: document.getElementById('messages'),
  noticeBanner: document.getElementById('notice-banner'),
  noticeText: document.getElementById('notice-text'),
  noticeClose: document.getElementById('notice-close'),

  composerForm: document.getElementById('composer-form'),
  liveDot: document.getElementById('live-dot'),
  questionInput: document.getElementById('question-input'),
  sendBtn: document.getElementById('send-btn'),

  historyDialog: document.getElementById('history-dialog'),
  historyCloseBtn: document.getElementById('history-close-btn'),
  historyDoneBtn: document.getElementById('history-done-btn'),
  historySearchInput: document.getElementById('history-search-input'),
  historyList: document.getElementById('history-list'),
  historyClearBtn: document.getElementById('history-clear-btn'),
  historyNewBtn: document.getElementById('history-new-btn'),

  settingsDialog: document.getElementById('settings-dialog'),
  settingsCloseBtn: document.getElementById('settings-close-btn'),
  settingsDoneBtn: document.getElementById('settings-done-btn'),
  openAiStudioBtn: document.getElementById('open-aistudio-btn'),
  apiKeyInput: document.getElementById('api-key-input'),
  toggleKeyVisibility: document.getElementById('toggle-key-visibility'),
  persistEnvCheckbox: document.getElementById('persist-env-checkbox'),
  keyCurrentHint: document.getElementById('key-current-hint'),
  saveKeyBtn: document.getElementById('save-key-btn'),
  testKeyBtn: document.getElementById('test-key-btn'),
  clearKeyBtn: document.getElementById('clear-key-btn'),
  settingsFeedback: document.getElementById('settings-feedback'),

  hotkeySelect: document.getElementById('hotkey-select'),
  hotkeyFeedback: document.getElementById('hotkey-feedback'),
  sourceSelect: document.getElementById('source-select'),
  refreshSourcesBtn: document.getElementById('refresh-sources-btn'),
  modelSelect: document.getElementById('model-select'),
  resolutionSelect: document.getElementById('resolution-select'),
  thinkingSelect: document.getElementById('thinking-select'),

  readLiveCheckbox: document.getElementById('read-live-checkbox'),
  highContrastCheckbox: document.getElementById('high-contrast-checkbox'),
  largeTextCheckbox: document.getElementById('large-text-checkbox'),
  reduceTransparencyCheckbox: document.getElementById('reduce-transparency-checkbox'),
  reduceMotionCheckbox: document.getElementById('reduce-motion-checkbox'),
  contentProtectionCheckbox: document.getElementById('content-protection-checkbox'),
  stopOnHideCheckbox: document.getElementById('stop-on-hide-checkbox'),
  alwaysOnTopCheckbox: document.getElementById('always-on-top-checkbox'),
  hideOnBlurCheckbox: document.getElementById('hide-on-blur-checkbox'),
  allowFileSearchCheckbox: document.getElementById('allow-file-search-checkbox'),
  allowAppLaunchCheckbox: document.getElementById('allow-app-launch-checkbox'),
  readAloudCheckbox: document.getElementById('read-aloud-checkbox'),

  systemPromptInput: document.getElementById('system-prompt-input'),
  resetPromptBtn: document.getElementById('reset-prompt-btn'),
};

const state = {
  models: [],
  hotkeyOptions: [],
  defaultModel: 'gemini-4-hydrogen',
  defaultSystemPrompt: '',
  apiConfigured: false,
  apiSource: 'none',
  apiKeyPreview: '',

  windowPrefs: {
    hotkey: 'CommandOrControl+Shift+Space',
    alwaysOnTop: true,
    contentProtection: true,
    stopStreamOnHide: true,
    hideOnBlur: true,
    allowFileSearch: true,
    allowAppLaunch: true,
  },

  stream: null,
  selectedSourceId: 'auto',
  expanded: false,
  visualState: 'idle',

  // Strictly text-only conversation history (zero images, zero screen frames)
  activeSessionId: null,
  conversationHistory: [],
  turnCount: 0,
  isStreaming: false,
  isSpeaking: false,
  activeRequestId: null,
  activeStreamHandler: null,
  markCurrentStopped: null,

  uiPrefs: {
    model: 'gemini-4-hydrogen',
    resolution: 'high',
    thinkingLevel: 'low',
    systemPrompt: '',
    readLiveOnSend: true,
    readAloud: false,
    highContrast: false,
    largeText: false,
    reduceTransparency: false,
    reduceMotion: false,
  },
};

let noticeTimer = null;
let typingTimer = null;
let lastIgnoreMouse = false;
let mouseRaf = null;
let lastPointerX = 0;
let lastPointerY = 0;
let genieRaf = null;
let genieGlowFactor = 0;
let prismRaf = null;
let prismGl = null;
let genieGl = null;
const startedHidden = new URLSearchParams(window.location.search).get('hidden') === '1';
let isOverlayVisible = !startedHidden;
let prismStart = performance.now();
let targetEnergy = 0;
let currentEnergy = 0;
let pulsePhase = 0;

// ---------------------------------------------------------------------------
// Smooth GPU-Composited Elastic Genie Morph (anti-aliased, zero clip-path!)
// ---------------------------------------------------------------------------
function easeInQuad(t) {
  return t * t;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutQuart(t) {
  return 1 - Math.pow(1 - t, 4);
}

function applyGenieFrame(raw, isClosing = false) {
  const clampRaw = Math.max(0, Math.min(1, raw));
  let scaleX;
  let scaleY;
  let ty;
  let opacity;
  let contentOp;
  let filletOp;

  if (!isClosing) {
    const syBase = 1 - Math.pow(1 - clampRaw, 3.6);
    const syOvershoot = Math.sin(clampRaw * Math.PI) * (1 - clampRaw) * 0.07;
    scaleY = 0.08 + 0.92 * syBase + syOvershoot;

    const sxEase = easeOutCubic(Math.pow(clampRaw, 1.25));
    scaleX = 0.28 + 0.72 * sxEase;

    ty = (1 - easeOutCubic(clampRaw)) * -6;
    opacity = easeOutCubic(Math.min(1, clampRaw * 2.4));
    contentOp = Math.max(0, Math.min(1, (clampRaw - 0.28) / 0.5));
    filletOp = Math.max(0, Math.min(1, (clampRaw - 0.35) / 0.5));
    genieGlowFactor = easeOutCubic(clampRaw);
  } else {
    const sxClose = 1 - easeInOutCubic(Math.min(1, clampRaw * 1.15));
    scaleX = 0.24 + 0.76 * sxClose;

    const syClose = 1 - Math.pow(clampRaw, 2.35);
    scaleY = 0.06 + 0.94 * syClose;

    ty = -6 * Math.pow(clampRaw, 1.8);
    opacity = clampRaw <= 0.45 ? 1 : 1 - easeInQuad((clampRaw - 0.45) / 0.55);
    contentOp = Math.max(0, 1 - clampRaw / 0.35);
    filletOp = Math.max(0, 1 - clampRaw / 0.3);
    genieGlowFactor = Math.max(0, 1 - Math.pow(clampRaw, 1.6));
  }

  el.glassWrap.style.transform = `translate3d(0, ${ty.toFixed(2)}px, 0) scale3d(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)}, 1)`;
  el.glassWrap.style.opacity = opacity.toFixed(3);

  const cOpStr = contentOp.toFixed(3);
  if (el.composerForm) el.composerForm.style.opacity = cOpStr;
  if (el.ghostControls) el.ghostControls.style.opacity = cOpStr;
  if (el.islandBody && state.expanded) el.islandBody.style.opacity = cOpStr;

  const fOpStr = filletOp.toFixed(3);
  for (const fillet of el.fillets) {
    fillet.style.opacity = fOpStr;
  }

  if (el.bezelGlow) {
    const e = Math.max(0, Math.min(1, currentEnergy));
    const glowScaleX = (0.35 + 0.65 * genieGlowFactor) * (1 + e * 0.24);
    const glowScaleY = 1 + e * 0.28;
    el.bezelGlow.style.transform = `translate3d(-50%, 0, 0) scale(${glowScaleX.toFixed(3)}, ${glowScaleY.toFixed(3)})`;
    el.bezelGlow.style.opacity = ((0.4 + e * 0.52) * genieGlowFactor).toFixed(3);
  }
}

function easeInCubic(t) {
  return t * t * t;
}

function getGenieGl() {
  if (!genieGl && el.genieCanvas) {
    genieGl = createGenieRenderer(el.genieCanvas);
  }
  return genieGl;
}

function hideGenieCanvas() {
  if (el.genieCanvas) {
    el.genieCanvas.style.opacity = '0';
  }
  genieGl?.clear?.();
}

function clearGenieStyles() {
  hideGenieCanvas();
  el.glassWrap.classList.remove('is-hidden', 'is-entering', 'is-closing');
  el.glassWrap.style.transform = '';
  el.glassWrap.style.opacity = '';
  if (el.composerForm) el.composerForm.style.opacity = '';
  if (el.ghostControls) el.ghostControls.style.opacity = '';
  if (el.islandBody) el.islandBody.style.opacity = '';
  for (const fillet of el.fillets) {
    fillet.style.opacity = '';
  }
  genieGlowFactor = 1;
}

function syncBezelGlowForGenie() {
  if (!el.bezelGlow) return;
  const e = Math.max(0, Math.min(1, currentEnergy));
  const glowScaleX = (0.35 + 0.65 * genieGlowFactor) * (1 + e * 0.24);
  const glowScaleY = 1 + e * 0.28;
  el.bezelGlow.style.transform = `translate3d(-50%, 0, 0) scale(${glowScaleX.toFixed(3)}, ${glowScaleY.toFixed(3)})`;
  el.bezelGlow.style.opacity = ((0.26 + e * 0.34) * genieGlowFactor).toFixed(3);
}

function playGenieOpen() {
  isOverlayVisible = true;
  startPrismLoop();
  if (genieRaf) {
    cancelAnimationFrame(genieRaf);
    genieRaf = null;
  }
  hideGenieCanvas();
  updateIgnoreMouse(false);
  el.glassWrap.classList.remove('is-closing', 'is-entering', 'is-hidden');

  if (prefersReducedMotion) {
    clearGenieStyles();
    el.questionInput.focus();
    return;
  }

  // Native WebGL2 macOS Genie S-curve funnel shader (zero video lag, full RGBA color)
  const renderer = !state.expanded ? getGenieGl() : null;
  if (renderer?.isReady && el.genieCanvas) {
    el.glassWrap.style.transform = '';
    el.glassWrap.style.opacity = '0';
    genieGlowFactor = 0;
    syncBezelGlowForGenie();

    renderer.render(1, 0);
    el.genieCanvas.style.opacity = '1';

    let start = null;
    const tick = (now) => {
      if (start === null) start = now;
      const raw = Math.min(1, (now - start) / GENIE_OPEN_MS);
      const openT = Math.min(1, raw / 0.88);
      const warpProgress = 1 - easeOutCubic(openT);
      const warpOpacity = Math.min(1, raw / 0.14);

      genieGlowFactor = easeOutCubic(raw);
      syncBezelGlowForGenie();

      // Seamless crossfade onto live DOM over the final 24%
      const fadeT = raw <= 0.76 ? 0 : (raw - 0.76) / 0.24;
      renderer.render(warpProgress, warpOpacity * (1 - fadeT));
      el.glassWrap.style.opacity = fadeT.toFixed(3);
      el.genieCanvas.style.opacity = (1 - fadeT).toFixed(3);

      if (raw < 1) {
        genieRaf = requestAnimationFrame(tick);
      } else {
        genieRaf = null;
        clearGenieStyles();
        el.questionInput.focus();
      }
    };
    genieRaf = requestAnimationFrame(tick);
    return;
  }

  // Expanded mode / no-WebGL2 fallback: 2-axis GPU transform morph
  applyGenieFrame(0, false);

  let start = null;
  const tick = (now) => {
    if (start === null) start = now;
    const raw = Math.min(1, (now - start) / GENIE_OPEN_MS);
    applyGenieFrame(raw, false);
    if (raw < 1) {
      genieRaf = requestAnimationFrame(tick);
    } else {
      genieRaf = null;
      clearGenieStyles();
      el.questionInput.focus();
    }
  };
  genieRaf = requestAnimationFrame(tick);
}

function playGenieClose() {
  clearTyping();
  if (state.windowPrefs.stopStreamOnHide && state.stream) {
    stopLiveStream();
  }
  if (el.settingsDialog.open) {
    el.settingsDialog.close();
  }
  if (el.historyDialog.open) {
    el.historyDialog.close();
  }
  if (genieRaf) {
    cancelAnimationFrame(genieRaf);
    genieRaf = null;
  }
  hideGenieCanvas();
  el.glassWrap.classList.remove('is-entering');

  if (prefersReducedMotion) {
    isOverlayVisible = false;
    genieGlowFactor = 0;
    el.glassWrap.classList.add('is-hidden');
    if (el.bezelGlow) el.bezelGlow.style.opacity = '0';
    stopPrismLoop();
    api.finishHide?.();
    return;
  }

  // Native WebGL2 macOS Genie S-curve funnel shader
  const renderer = !state.expanded ? getGenieGl() : null;
  if (renderer?.isReady && el.genieCanvas) {
    renderer.render(0, 1);
    el.genieCanvas.style.opacity = '1';

    let start = null;
    const tick = (now) => {
      if (start === null) start = now;
      const raw = Math.min(1, (now - start) / GENIE_CLOSE_MS);
      const domFade = Math.max(0, 1 - raw / 0.14);
      el.glassWrap.style.opacity = domFade.toFixed(3);

      const warpProgress = easeInCubic(raw);
      const fadeOut = raw <= 0.72 ? 1 : Math.max(0, 1 - (raw - 0.72) / 0.28);
      renderer.render(warpProgress, fadeOut);
      el.genieCanvas.style.opacity = fadeOut.toFixed(3);

      genieGlowFactor = Math.max(0, 1 - Math.pow(raw, 1.6));
      syncBezelGlowForGenie();

      if (raw < 1) {
        genieRaf = requestAnimationFrame(tick);
      } else {
        genieRaf = null;
        hideGenieCanvas();
        isOverlayVisible = false;
        genieGlowFactor = 0;
        el.glassWrap.classList.add('is-hidden');
        el.glassWrap.style.opacity = '';
        if (el.bezelGlow) el.bezelGlow.style.opacity = '0';
        stopPrismLoop();
        api.finishHide?.();
      }
    };
    genieRaf = requestAnimationFrame(tick);
    return;
  }

  let start = null;
  const tick = (now) => {
    if (start === null) start = now;
    const raw = Math.min(1, (now - start) / GENIE_CLOSE_MS);
    applyGenieFrame(raw, true);
    if (raw < 1) {
      genieRaf = requestAnimationFrame(tick);
    } else {
      genieRaf = null;
      isOverlayVisible = false;
      genieGlowFactor = 0;
      el.glassWrap.classList.add('is-hidden');
      if (el.bezelGlow) el.bezelGlow.style.opacity = '0';
      stopPrismLoop();
      api.finishHide?.();
    }
  };
  genieRaf = requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Native WebGL2 Optical Prism Shader (Zero Video Decode, Full RGBA Color)
// ---------------------------------------------------------------------------
function triggerResponsePulse(textChunk) {
  if (!textChunk) return;
  const s = String(textChunk);
  // Modulate energy from actual incoming text cadence (punctuation = dips, words = swells)
  const hasSentenceEnd = /[.!?]\s*$/.test(s);
  const hasCommaPause = /[,;:]\s*$/.test(s);
  const wordDensity = Math.min(1, s.replace(/\s+/g, '').length / 6);

  if (hasSentenceEnd) {
    targetEnergy = Math.max(targetEnergy * 0.65, 0.42);
  } else if (hasCommaPause) {
    targetEnergy = Math.max(targetEnergy * 0.78, 0.56);
  } else {
    targetEnergy = Math.min(1, Math.max(targetEnergy, 0.52 + wordDensity * 0.48));
  }
  pulsePhase += 0.55;
}

function getPrismGl() {
  if (!prismGl && el.prismCanvas) {
    prismGl = createPrismRenderer(el.prismCanvas);
  }
  return prismGl;
}

function stopPrismLoop() {
  if (prismRaf) {
    cancelAnimationFrame(prismRaf);
    prismRaf = null;
  }
}

function startPrismLoop() {
  const renderer = getPrismGl();
  if (prefersReducedMotion) {
    if (renderer && el.liquidPrism) {
      renderer.resize(el.liquidPrism.clientWidth || 224, el.liquidPrism.clientHeight || 36);
      renderer.render(0, 0, 0);
    }
    return;
  }
  if (prismRaf || !isOverlayVisible) return;
  prismStart = performance.now();

  const frame = (now) => {
    if (!isOverlayVisible) {
      prismRaf = null;
      return;
    }
    const t = (now - prismStart) / 1000;

    if (state.visualState === 'thinking') {
      const thinkWave = 0.46 + 0.24 * Math.sin(t * 5.2);
      targetEnergy = Math.max(targetEnergy, thinkWave);
    } else if (state.isSpeaking) {
      const speakWave = 0.48 + 0.34 * Math.abs(Math.sin(t * 7.8 + pulsePhase));
      targetEnergy = Math.max(targetEnergy, speakWave);
    } else if (state.visualState !== 'streaming') {
      targetEnergy *= 0.9;
    }

    currentEnergy += (targetEnergy - currentEnergy) * 0.26;
    targetEnergy *= 0.92;
    const e = Math.max(0, Math.min(1, currentEnergy));

    if (renderer && el.liquidPrism) {
      renderer.resize(el.liquidPrism.clientWidth || 224, el.liquidPrism.clientHeight || 36);
      renderer.render(t, e, pulsePhase);
    }

    const vibX = (Math.sin(t * 27.0 + pulsePhase) * 3.8 + Math.sin(t * 41.0) * 1.6) * e;

    if (el.bezelGlow) {
      const glowScaleX = (0.35 + 0.65 * genieGlowFactor) * (1 + e * 0.24);
      const glowScaleY = 1 + e * 0.28;
      el.bezelGlow.style.transform = `translate3d(-50%, 0, 0) scale(${glowScaleX.toFixed(3)}, ${glowScaleY.toFixed(3)})`;
      el.bezelGlow.style.opacity = ((0.26 + e * 0.34) * genieGlowFactor).toFixed(3);
    }

    if (el.crownSpecular) {
      const specShift = Math.sin(t * 1.7) * 6 + vibX * 0.8;
      el.crownSpecular.style.transform = `translate(-50%, 0) translate3d(${specShift.toFixed(1)}px, ${(e * 1.4).toFixed(1)}px, 0) scaleX(${(1 + e * 0.08).toFixed(3)})`;
      el.crownSpecular.style.opacity = (0.42 + e * 0.22).toFixed(3);
    }

    prismRaf = requestAnimationFrame(frame);
  };

  prismRaf = requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// App State & UI helpers
// ---------------------------------------------------------------------------
function loadUiPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      Object.assign(state.uiPrefs, JSON.parse(raw));
    }
  } catch {
    // Ignore storage read errors
  }
}

function saveUiPrefs() {
  try {
    // Strictly lightweight UI settings — zero screen or frame data
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      model: state.uiPrefs.model,
      resolution: state.uiPrefs.resolution,
      thinkingLevel: state.uiPrefs.thinkingLevel,
      systemPrompt: state.uiPrefs.systemPrompt,
      readLiveOnSend: Boolean(state.uiPrefs.readLiveOnSend),
      readAloud: Boolean(state.uiPrefs.readAloud),
      highContrast: Boolean(state.uiPrefs.highContrast),
      largeText: Boolean(state.uiPrefs.largeText),
      reduceTransparency: Boolean(state.uiPrefs.reduceTransparency),
      reduceMotion: Boolean(state.uiPrefs.reduceMotion),
    }));
  } catch {
    // Ignore storage errors
  }
}

function applyA11yPrefs() {
  const root = document.documentElement;
  root.classList.toggle('a11y-high-contrast', Boolean(state.uiPrefs.highContrast));
  root.classList.toggle('a11y-large-text', Boolean(state.uiPrefs.largeText));
  root.classList.toggle('a11y-reduce-transparency', Boolean(state.uiPrefs.reduceTransparency));
  const nextReduced = systemReducedMotion || Boolean(state.uiPrefs.reduceMotion);
  if (nextReduced !== prefersReducedMotion) {
    prefersReducedMotion = nextReduced;
    if (prefersReducedMotion) {
      stopPrismLoop();
      startPrismLoop();
    } else if (isOverlayVisible) {
      startPrismLoop();
    }
  }
}

function markTyping() {
  el.glassIsland.classList.add('is-typing');
  if (typingTimer) clearTimeout(typingTimer);
  typingTimer = setTimeout(clearTyping, TYPING_IDLE_MS);
}

function clearTyping() {
  if (typingTimer) {
    clearTimeout(typingTimer);
    typingTimer = null;
  }
  el.glassIsland.classList.remove('is-typing');
}

function setVisualState(next) {
  state.visualState = next;
  el.glassWrap.dataset.state = next;
  el.glassIsland.dataset.state = next;
  el.bezelGlow.dataset.state = next;
}

function setExpanded(expanded) {
  state.expanded = Boolean(expanded);
  el.glassWrap.dataset.expanded = String(state.expanded);
  el.glassIsland.dataset.expanded = String(state.expanded);
  el.newChatBtn.hidden = !state.expanded && state.turnCount === 0;
}

function isAnyDialogOpen() {
  return Boolean(el.settingsDialog.open || el.historyDialog.open);
}

// ---------------------------------------------------------------------------
// Text-Only Local Conversation History (zero images, zero screen frames)
// ---------------------------------------------------------------------------
function loadHistorySessions() {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages))
      .map((s) => ({
        id: s.id,
        title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 80) : 'Conversation',
        updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : Date.now(),
        messages: s.messages
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
          .slice(-MAX_SESSION_MESSAGES)
          .map((m) => ({ role: m.role, text: m.text })),
      }))
      .filter((s) => s.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_HISTORY_SESSIONS);
  } catch {
    return [];
  }
}

function saveHistorySessions(sessions) {
  try {
    const clean = (Array.isArray(sessions) ? sessions : [])
      .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages) && s.messages.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_HISTORY_SESSIONS)
      .map((s) => ({
        id: s.id,
        title: String(s.title || 'Conversation').slice(0, 80),
        updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : Date.now(),
        messages: s.messages
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
          .slice(-MAX_SESSION_MESSAGES)
          .map((m) => ({ role: m.role, text: m.text })),
      }));
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota or write errors
  }
}

function upsertCurrentSession() {
  if (!state.conversationHistory.length) return;
  const firstUser = state.conversationHistory.find((m) => m.role === 'user')?.text || 'Conversation';
  const title = firstUser.replace(/\s+/g, ' ').trim().slice(0, 64) || 'Conversation';
  if (!state.activeSessionId) {
    state.activeSessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  const sessions = loadHistorySessions().filter((s) => s.id !== state.activeSessionId);
  sessions.unshift({
    id: state.activeSessionId,
    title,
    updatedAt: Date.now(),
    messages: state.conversationHistory.slice(-MAX_SESSION_MESSAGES).map((m) => ({
      role: m.role,
      text: m.text,
    })),
  });
  saveHistorySessions(sessions);
}

function formatRelativeTime(timestamp) {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d ago`;
  try {
    return new Date(timestamp).toLocaleDateString();
  } catch {
    return 'Earlier';
  }
}

function attachCopyHandler(btn, text) {
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
    } catch {
      btn.textContent = 'Failed';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
    }
  });
}

function loadHistorySession(session) {
  if (!session || !Array.isArray(session.messages) || session.messages.length === 0) return;
  if (state.activeRequestId) {
    api.askAbort(state.activeRequestId);
    state.activeRequestId = null;
  }
  state.activeStreamHandler = null;
  state.markCurrentStopped = null;
  state.isSpeaking = false;
  globalThis.speechSynthesis?.cancel();

  state.activeSessionId = session.id;
  state.conversationHistory = session.messages
    .slice(-MAX_SESSION_MESSAGES)
    .map((m) => ({ role: m.role, text: m.text }));
  state.turnCount = state.conversationHistory.filter((m) => m.role === 'user').length;

  el.messages.replaceChildren();
  for (const m of state.conversationHistory) {
    if (m.role === 'user') {
      appendUserMessage(m.text);
    } else {
      const msg = createAssistantMessage();
      msg.body.replaceChildren(renderMarkdownToFragment(m.text));
      attachCopyHandler(msg.copyBtn, m.text);
      msg.footer.hidden = false;
    }
  }
  setExpanded(true);
  setStreamingUi(false);
  el.newChatBtn.hidden = false;
  scrollToBottom();
  if (el.historyDialog.open) el.historyDialog.close();
  el.questionInput.focus();
}

function deleteHistorySession(sessionId) {
  const sessions = loadHistorySessions().filter((s) => s.id !== sessionId);
  saveHistorySessions(sessions);
  if (state.activeSessionId === sessionId) {
    state.activeSessionId = null;
  }
  renderHistoryList(el.historySearchInput.value);
}

function clearAllHistory() {
  saveHistorySessions([]);
  state.activeSessionId = null;
  renderHistoryList('');
  el.historySearchInput.value = '';
}

function renderHistoryList(query = '') {
  const needle = String(query || '').trim().toLowerCase();
  const all = loadHistorySessions();
  const filtered = needle
    ? all.filter((s) =>
        s.title.toLowerCase().includes(needle) ||
        s.messages.some((m) => m.text.toLowerCase().includes(needle))
      )
    : all;

  el.historyList.replaceChildren();
  el.historyClearBtn.disabled = all.length === 0;

  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = all.length === 0
      ? 'No saved conversations yet.'
      : 'No conversations match your search.';
    el.historyList.appendChild(empty);
    return;
  }

  for (const session of filtered) {
    const item = document.createElement('div');
    item.className = `history-item${session.id === state.activeSessionId ? ' is-active' : ''}`;
    item.setAttribute('role', 'listitem');

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'history-item-main';
    mainBtn.addEventListener('click', () => loadHistorySession(session));

    const titleEl = document.createElement('span');
    titleEl.className = 'history-item-title';
    titleEl.textContent = session.title;

    const metaEl = document.createElement('span');
    metaEl.className = 'history-item-meta';
    const turnCount = session.messages.filter((m) => m.role === 'user').length;
    metaEl.textContent = `${turnCount} ${turnCount === 1 ? 'prompt' : 'prompts'} · ${formatRelativeTime(session.updatedAt)}`;
    if (session.id === state.activeSessionId) {
      const pill = document.createElement('span');
      pill.className = 'history-active-pill';
      pill.textContent = 'Current';
      metaEl.appendChild(pill);
    }

    mainBtn.appendChild(titleEl);
    mainBtn.appendChild(metaEl);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'history-delete-btn';
    delBtn.title = 'Delete conversation';
    delBtn.setAttribute('aria-label', `Delete ${session.title}`);
    delBtn.textContent = '×';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteHistorySession(session.id);
    });

    item.appendChild(mainBtn);
    item.appendChild(delBtn);
    el.historyList.appendChild(item);
  }
}

function openHistoryModal() {
  if (el.settingsDialog.open) el.settingsDialog.close();
  el.historySearchInput.value = '';
  renderHistoryList('');
  api.setSettingsOpen?.(true);
  updateIgnoreMouse(false);
  el.historyDialog.showModal();
  el.historySearchInput.focus();
}

function updateIgnoreMouse(ignore) {
  const target = isAnyDialogOpen() ? false : Boolean(ignore);
  if (target === lastIgnoreMouse) return;
  lastIgnoreMouse = target;
  api.setIgnoreMouse?.(target);
}

function showNotice(text, timeoutMs = 4200) {
  el.noticeText.textContent = text;
  el.noticeBanner.hidden = false;
  if (noticeTimer) clearTimeout(noticeTimer);
  if (timeoutMs > 0) {
    noticeTimer = setTimeout(() => { el.noticeBanner.hidden = true; }, timeoutMs);
  }
}

function hideNotice() {
  el.noticeBanner.hidden = true;
  if (noticeTimer) clearTimeout(noticeTimer);
}

function setFeedback(targetEl, message, isError = false) {
  targetEl.textContent = message;
  targetEl.className = `settings-feedback ${isError ? 'is-error' : 'is-ok'}`;
  targetEl.hidden = !message;
}

function formatHotkeyLabel(accel) {
  return state.hotkeyOptions.find((h) => h.id === accel)?.label
    || String(accel || 'CommandOrControl+Shift+Space').replace('CommandOrControl', 'Ctrl').replace(/\+/g, ' + ');
}

function updateApiStatusUi() {
  el.keyAlertDot.hidden = state.apiConfigured;
  if (state.apiConfigured) {
    const src = state.apiSource === 'env'
      ? 'environment'
      : state.apiSource === 'dotenv'
        ? 'local .env'
        : 'session';
    el.keyCurrentHint.textContent = `Active (${state.apiKeyPreview || 'saved'} · ${src})`;
  } else {
    el.keyCurrentHint.textContent = 'No key configured yet';
  }
}

function updateWindowPrefsUi() {
  el.alwaysOnTopCheckbox.checked = Boolean(state.windowPrefs.alwaysOnTop);
  el.hideOnBlurCheckbox.checked = Boolean(state.windowPrefs.hideOnBlur);
  el.allowFileSearchCheckbox.checked = Boolean(state.windowPrefs.allowFileSearch);
  el.allowAppLaunchCheckbox.checked = Boolean(state.windowPrefs.allowAppLaunch);
  el.contentProtectionCheckbox.checked = Boolean(state.windowPrefs.contentProtection);
  el.stopOnHideCheckbox.checked = Boolean(state.windowPrefs.stopStreamOnHide);
  el.hotkeySelect.value = state.windowPrefs.hotkey;
}

function updateLiveDot() {
  const isLive = Boolean(state.stream);
  el.liveDot.classList.toggle('is-live', isLive);
  el.liveDot.title = isLive ? 'Live stream active (RAM-only)' : 'Standby';
  if (!state.isStreaming) {
    setVisualState(isLive ? 'live' : 'idle');
  }
}

async function waitForVideoFrame(timeoutMs = 3500) {
  if (el.liveVideo.videoWidth > 0 && el.liveVideo.readyState >= 2) return true;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      el.liveVideo.removeEventListener('loadeddata', done);
      resolve(el.liveVideo.videoWidth > 0);
    };
    const timer = setTimeout(() => {
      el.liveVideo.removeEventListener('loadeddata', done);
      resolve(false);
    }, timeoutMs);
    el.liveVideo.addEventListener('loadeddata', done);
  });
}

async function startLiveStream() {
  if (state.stream) return true;
  try {
    await api.selectSource(state.selectedSourceId);
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { cursor: 'always' },
      audio: false,
    });
    const track = stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener('ended', () => stopLiveStream());
    }
    state.stream = stream;
    el.liveVideo.srcObject = stream;
    await el.liveVideo.play().catch(() => {});
    const ready = await waitForVideoFrame(3500);
    updateLiveDot();
    return ready;
  } catch (err) {
    showNotice(`Could not read screen: ${err?.message || err}`);
    stopLiveStream();
    return false;
  }
}

function stopLiveStream() {
  if (state.stream) {
    for (const track of state.stream.getTracks()) {
      track.stop();
    }
    state.stream = null;
  }
  el.liveVideo.pause?.();
  el.liveVideo.srcObject = null;
  updateLiveDot();
}

async function refreshSources() {
  try {
    const sources = await api.listSources();
    const prev = state.selectedSourceId;
    el.sourceSelect.replaceChildren();

    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = 'Active Display (Auto)';
    el.sourceSelect.appendChild(autoOpt);

    for (const src of sources) {
      const opt = document.createElement('option');
      opt.value = src.id;
      opt.textContent = `${src.kind === 'screen' ? 'Display' : 'Window'}: ${src.name}`;
      el.sourceSelect.appendChild(opt);
    }

    const stillExists = [...el.sourceSelect.options].some((o) => o.value === prev);
    state.selectedSourceId = stillExists ? prev : 'auto';
    el.sourceSelect.value = state.selectedSourceId;
  } catch {
    // Ignore transient source list failures
  }
}

/**
 * Sample a single transient frame from live <video> into RAM strictly on submit.
 * Immediately clears & zeroes the offscreen <canvas> so no frame persists anywhere.
 */
function sampleTransientFrameFromLiveVideo() {
  const vw = el.liveVideo.videoWidth;
  const vh = el.liveVideo.videoHeight;
  if (!state.stream || !vw || !vh) return null;

  let outW = vw;
  let outH = vh;
  const longest = Math.max(vw, vh);
  if (longest > MAX_FULL_EDGE) {
    const scale = MAX_FULL_EDGE / longest;
    outW = Math.max(1, Math.round(vw * scale));
    outH = Math.max(1, Math.round(vh * scale));
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(el.liveVideo, 0, 0, outW, outH);
  const encoded = canvas.toDataURL('image/jpeg', 0.88);
  ctx.clearRect(0, 0, outW, outH);
  canvas.width = 0;
  canvas.height = 0;
  const base64 = encoded.slice(encoded.indexOf(',') + 1);
  return { mimeType: 'image/jpeg', data: base64, label: 'full' };
}

function appendUserMessage(question) {
  setExpanded(true);
  const wrap = document.createElement('div');
  wrap.className = 'msg msg-user';
  const bubble = document.createElement('div');
  bubble.className = 'msg-user-bubble';
  bubble.textContent = question;
  wrap.appendChild(bubble);
  el.messages.appendChild(wrap);
  scrollToBottom();
}

function createAssistantMessage() {
  const wrap = document.createElement('div');
  wrap.className = 'msg msg-assistant';

  const body = document.createElement('div');
  body.className = 'msg-body';

  const status = document.createElement('div');
  status.className = 'msg-status';
  const dot = document.createElement('span');
  dot.className = 'pulse-dot';
  const statusText = document.createElement('span');
  statusText.textContent = 'Reading…';
  status.appendChild(dot);
  status.appendChild(statusText);
  body.appendChild(status);

  const footer = document.createElement('div');
  footer.className = 'msg-footer';
  footer.hidden = true;

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'msg-copy-btn';
  copyBtn.textContent = 'Copy';

  footer.appendChild(copyBtn);
  wrap.appendChild(body);
  wrap.appendChild(footer);
  el.messages.appendChild(wrap);
  scrollToBottom();

  return { wrap, body, statusText, footer, copyBtn };
}

function isNearBottom() {
  return el.messages.scrollHeight - el.messages.scrollTop - el.messages.clientHeight < 48;
}

function scrollToBottom() {
  el.messages.scrollTop = el.messages.scrollHeight;
}

function setStreamingUi(streaming) {
  state.isStreaming = streaming;
  el.sendBtn.classList.toggle('is-streaming', streaming);
  if (streaming) {
    el.sendBtn.type = 'button';
    el.sendBtn.setAttribute('aria-label', 'Stop response');
    setVisualState('thinking');
  } else {
    el.sendBtn.type = 'submit';
    el.sendBtn.setAttribute('aria-label', 'Send question');
    setVisualState(state.stream ? 'live' : 'idle');
  }
}

function speakText(text) {
  if (!state.uiPrefs.readAloud || !globalThis.speechSynthesis) return;
  try {
    globalThis.speechSynthesis.cancel();
    const clean = text
      .replace(/```[\s\S]*?```/g, 'Code block omitted.')
      .replace(/[#*_>`~]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();
    if (!clean) return;
    const utter = new SpeechSynthesisUtterance(clean.slice(0, 1200));
    utter.onstart = () => {
      state.isSpeaking = true;
      targetEnergy = 0.72;
    };
    utter.onboundary = () => {
      // Punch prism in lockstep with every spoken word!
      targetEnergy = 1.0;
      pulsePhase += 0.9;
    };
    utter.onend = () => {
      state.isSpeaking = false;
    };
    utter.onerror = () => {
      state.isSpeaking = false;
    };
    globalThis.speechSynthesis.speak(utter);
  } catch {
    state.isSpeaking = false;
  }
}

function resetChat() {
  if (state.activeRequestId) {
    api.askAbort(state.activeRequestId);
    state.activeRequestId = null;
  }
  state.activeStreamHandler = null;
  state.markCurrentStopped = null;
  state.isSpeaking = false;
  globalThis.speechSynthesis?.cancel();
  state.activeSessionId = null;
  state.conversationHistory = [];
  state.turnCount = 0;
  el.messages.replaceChildren();
  setExpanded(false);
  setStreamingUi(false);
  el.questionInput.focus();
}

function syncTextareaHeight() {
  el.questionInput.style.height = 'auto';
  el.questionInput.style.height = `${Math.min(88, el.questionInput.scrollHeight)}px`;
}

function openSettingsModal() {
  if (el.historyDialog.open) el.historyDialog.close();
  setFeedback(el.settingsFeedback, '');
  setFeedback(el.hotkeyFeedback, '');
  api.setSettingsOpen?.(true);
  updateIgnoreMouse(false);
  el.settingsDialog.showModal();
  refreshSources();
}

async function submitQuestion() {
  if (state.isStreaming) return;
  const question = el.questionInput.value.trim();
  if (!question) return;
  clearTyping();

  // Check local app launch intent first — executes locally with ZERO screenshot & NO API key required
  if (api.launchApp) {
    let appRes = null;
    try {
      appRes = await api.launchApp(question);
    } catch {
      appRes = null;
    }

    if (appRes?.matchedIntent) {
      hideNotice();
      el.questionInput.value = '';
      syncTextareaHeight();
      appendUserMessage(question);
      const msg = createAssistantMessage();

      let replyMd = '';
      let extraButtons = [];

      if (appRes.disabled) {
        replyMd = 'Opening local apps is currently disabled. Enable **Allow opening local apps** in **Settings** (or the tray menu) to use this command.';
      } else if (appRes.launched && appRes.app) {
        replyMd = `Opened **${appRes.app.name}** *(local app · zero screenshot sent)*.`;
      } else if (appRes.error) {
        replyMd = `Could not open **${appRes.target}**: ${appRes.error}`;
      } else if (Array.isArray(appRes.candidates) && appRes.candidates.length > 0) {
        replyMd = `Found multiple matching apps for **${appRes.target}**. Pick one to open:`;
        extraButtons = appRes.candidates;
      } else {
        replyMd = `No installed app matching **${appRes.target}** was found in Start Menu, Desktop, or Windows built-ins.`;
      }

      msg.body.replaceChildren(renderMarkdownToFragment(replyMd));
      attachCopyHandler(msg.copyBtn, replyMd);

      for (const candidate of extraButtons) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'msg-file-btn';
        btn.title = candidate.targetPath;
        btn.textContent = `Open ${candidate.name}`;
        btn.addEventListener('click', async () => {
          const openRes = await api.openAppTarget?.(candidate);
          if (openRes?.ok) {
            btn.textContent = `Opened ${candidate.name}`;
            btn.disabled = true;
          } else {
            showNotice(openRes?.error || `Could not open ${candidate.name}.`);
          }
        });
        msg.footer.insertBefore(btn, msg.copyBtn);
      }

      msg.footer.hidden = false;
      state.conversationHistory.push({ role: 'user', text: question });
      state.conversationHistory.push({ role: 'assistant', text: replyMd });
      if (state.conversationHistory.length > MAX_SESSION_MESSAGES) {
        state.conversationHistory = state.conversationHistory.slice(-MAX_SESSION_MESSAGES);
      }
      while (el.messages.children.length > MAX_SESSION_MESSAGES) {
        el.messages.firstElementChild?.remove();
      }
      state.turnCount += 1;
      el.newChatBtn.hidden = false;
      upsertCurrentSession();
      triggerResponsePulse(replyMd);
      speakText(replyMd);
      scrollToBottom();
      return;
    }
  }

  if (!state.apiConfigured) {
    openSettingsModal();
    setFeedback(el.settingsFeedback, 'Add your Gemini API key first.', true);
    el.apiKeyInput.focus();
    return;
  }

  hideNotice();
  el.questionInput.value = '';
  syncTextareaHeight();

  let fileSearch = null;
  if (state.windowPrefs.allowFileSearch && api.searchFiles) {
    try {
      fileSearch = await api.searchFiles(question);
    } catch {
      fileSearch = null;
    }
  }

  const isFileSearch = Boolean(fileSearch?.matchedIntent);
  let frame = null;

  // Never capture or send a screenshot when the user asks to search/locate a local file
  if (!isFileSearch && state.uiPrefs.readLiveOnSend) {
    if (!state.stream) {
      const ok = await startLiveStream();
      if (!ok) {
        showNotice('Live screen unavailable — sent as text only.');
      }
    }
    if (state.stream) {
      frame = sampleTransientFrameFromLiveVideo();
    }
  }

  appendUserMessage(question);
  const msg = createAssistantMessage();
  if (isFileSearch) {
    msg.statusText.textContent = 'Searching files…';
  } else if (!frame) {
    msg.statusText.textContent = 'Thinking…';
  }

  const model = state.uiPrefs.model || state.defaultModel;
  let fullText = '';
  let renderPending = false;
  let gotText = false;
  let hadError = false;
  let stopped = false;

  const scheduleRender = () => {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      const wasNearBottom = isNearBottom();
      msg.body.replaceChildren(renderMarkdownToFragment(fullText));
      if (wasNearBottom) scrollToBottom();
    });
  };

  setStreamingUi(true);

  const revealMatches = isFileSearch && Array.isArray(fileSearch?.matches)
    ? fileSearch.matches.slice(0, 3).map((m) => ({ name: m.name, fullPath: m.fullPath }))
    : [];
  const fileSearchContext = isFileSearch ? fileSearch.contextText : null;
  fileSearch = null;

  const historySnapshot = [...state.conversationHistory];
  let startResult;
  try {
    startResult = await api.askStart({
      question,
      frame: isFileSearch ? null : frame,
      fileSearchContext,
      history: historySnapshot,
      model,
      resolution: state.uiPrefs.resolution || 'high',
      thinkingLevel: state.uiPrefs.thinkingLevel || 'low',
      systemInstruction: state.uiPrefs.systemPrompt || state.defaultSystemPrompt,
    });
  } catch (err) {
    frame = null;
    state.markCurrentStopped = null;
    msg.wrap.classList.add('is-error');
    const p = document.createElement('p');
    p.className = 'md-paragraph';
    p.textContent = err?.message || 'Failed to start request.';
    msg.body.replaceChildren(p);
    setStreamingUi(false);
    return;
  }
  frame = null;

  const reqId = startResult.requestId;
  state.activeRequestId = reqId;
  state.markCurrentStopped = () => { stopped = true; };

  state.activeStreamHandler = (event) => {
    if (event.requestId !== reqId) return;

    if (event.type === 'thinking') {
      if (!gotText) msg.statusText.textContent = 'Thinking…';
      setVisualState('thinking');
    } else if (event.type === 'delta' && typeof event.text === 'string') {
      if (!gotText) setVisualState('streaming');
      gotText = true;
      fullText += event.text;
      triggerResponsePulse(event.text);
      scheduleRender();
    } else if (event.type === 'error') {
      hadError = true;
      if (event.code === 'API_KEY_REQUIRED') {
        state.apiConfigured = false;
        updateApiStatusUi();
        openSettingsModal();
      }
      msg.wrap.classList.add('is-error');
      const p = document.createElement('p');
      p.className = 'md-paragraph';
      p.textContent = event.message || 'Gemini returned an error.';
      msg.body.replaceChildren(p);
    } else if (event.type === 'end') {
      if (!hadError) {
        if (fullText) {
          msg.body.replaceChildren(renderMarkdownToFragment(fullText));
          state.conversationHistory.push({ role: 'user', text: question });
          state.conversationHistory.push({ role: 'assistant', text: fullText });
          if (state.conversationHistory.length > MAX_SESSION_MESSAGES) {
            state.conversationHistory = state.conversationHistory.slice(-MAX_SESSION_MESSAGES);
          }
          while (el.messages.children.length > MAX_SESSION_MESSAGES) {
            el.messages.firstElementChild?.remove();
          }
          state.turnCount += 1;
          el.newChatBtn.hidden = false;
          upsertCurrentSession();
          attachCopyHandler(msg.copyBtn, fullText);
          if (revealMatches.length > 0 && api.revealFile) {
            for (const match of revealMatches) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'msg-file-btn';
              btn.title = match.fullPath;
              btn.textContent = `Show ${match.name}`;
              btn.addEventListener('click', () => {
                api.revealFile(match.fullPath);
              });
              msg.footer.insertBefore(btn, msg.copyBtn);
            }
          }
          msg.footer.hidden = false;
          speakText(fullText);
        } else if (stopped) {
          const p = document.createElement('p');
          p.className = 'md-paragraph';
          p.textContent = 'Stopped.';
          msg.body.replaceChildren(p);
        } else {
          const p = document.createElement('p');
          p.className = 'md-paragraph';
          p.textContent = '(No text output received.)';
          msg.body.replaceChildren(p);
        }
      }

      if (state.activeRequestId === reqId) {
        state.activeRequestId = null;
        state.activeStreamHandler = null;
        state.markCurrentStopped = null;
        setStreamingUi(false);
        if (isNearBottom()) scrollToBottom();
      }
    }
  };
}

function abortActiveStream() {
  if (!state.activeRequestId) return;
  state.markCurrentStopped?.();
  api.askAbort(state.activeRequestId);
}

async function saveKey() {
  const key = el.apiKeyInput.value.trim();
  if (!key) {
    setFeedback(el.settingsFeedback, 'Paste a Gemini API key first.', true);
    return;
  }
  el.saveKeyBtn.disabled = true;
  try {
    const res = await api.saveApiKey(key, el.persistEnvCheckbox.checked);
    state.apiConfigured = res.configured;
    state.apiSource = res.source;
    state.apiKeyPreview = res.keyPreview;
    el.apiKeyInput.value = '';
    updateApiStatusUi();
    setFeedback(
      el.settingsFeedback,
      el.persistEnvCheckbox.checked
        ? 'API key saved to local .env.'
        : 'API key stored for this session.'
    );
  } catch (err) {
    setFeedback(el.settingsFeedback, err?.message || 'Failed to save API key.', true);
  } finally {
    el.saveKeyBtn.disabled = false;
  }
}

async function testKey() {
  el.testKeyBtn.disabled = true;
  setFeedback(el.settingsFeedback, 'Testing connection…');
  try {
    const res = await api.testApiKey(el.apiKeyInput.value.trim() || undefined);
    if (!res.ok) throw new Error(res.error || 'Connection test failed.');
    setFeedback(el.settingsFeedback, `Connection OK (${res.latencyMs} ms).`);
  } catch (err) {
    setFeedback(el.settingsFeedback, err?.message || 'Connection test failed.', true);
  } finally {
    el.testKeyBtn.disabled = false;
  }
}

async function clearKey() {
  el.clearKeyBtn.disabled = true;
  try {
    const res = await api.clearApiKey(el.persistEnvCheckbox.checked);
    state.apiConfigured = Boolean(res.configured);
    state.apiSource = res.source || 'none';
    state.apiKeyPreview = '';
    el.apiKeyInput.value = '';
    updateApiStatusUi();
    setFeedback(el.settingsFeedback, 'API key cleared.');
  } catch (err) {
    setFeedback(el.settingsFeedback, err?.message || 'Could not clear key.', true);
  } finally {
    el.clearKeyBtn.disabled = false;
  }
}

async function updateWindowPref(patch, showHotkeyMsg = false) {
  try {
    const res = await api.updatePrefs(patch);
    if (res.prefs) {
      state.windowPrefs = res.prefs;
      updateWindowPrefsUi();
    }
    if (showHotkeyMsg) {
      if (res.ok) {
        setFeedback(el.hotkeyFeedback, `Active: ${formatHotkeyLabel(state.windowPrefs.hotkey)}`);
      } else {
        setFeedback(el.hotkeyFeedback, res.error || 'Could not register hotkey.', true);
      }
    }
  } catch (err) {
    if (showHotkeyMsg) {
      setFeedback(el.hotkeyFeedback, err?.message || 'Failed to update hotkey.', true);
    }
  }
}

function bindEvents() {
  document.addEventListener('pointermove', (e) => {
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    if (mouseRaf) return;
    mouseRaf = requestAnimationFrame(() => {
      mouseRaf = null;
      if (isAnyDialogOpen()) {
        updateIgnoreMouse(false);
        return;
      }
      const rect = el.glassIsland.getBoundingClientRect();
      const inside = (
        lastPointerX >= rect.left &&
        lastPointerX <= rect.right &&
        lastPointerY >= rect.top &&
        lastPointerY <= rect.bottom
      );
      updateIgnoreMouse(!inside);
    });
  }, { passive: true });

  document.addEventListener('pointerdown', (e) => {
    if (isAnyDialogOpen() || !state.windowPrefs.hideOnBlur) return;
    const target = e.target;
    if (target instanceof Element && !target.closest('.glass-island')) {
      api.hideWindow();
    }
  });

  el.newChatBtn.addEventListener('click', resetChat);
  el.historyBtn.addEventListener('click', openHistoryModal);
  el.settingsBtn.addEventListener('click', openSettingsModal);
  el.hideBtn.addEventListener('click', () => api.hideWindow());
  el.noticeClose.addEventListener('click', hideNotice);

  el.questionInput.addEventListener('input', () => {
    syncTextareaHeight();
    markTyping();
  });
  el.questionInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitQuestion();
    }
  });

  el.composerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.isStreaming) {
      abortActiveStream();
      return;
    }
    submitQuestion();
  });

  el.sendBtn.addEventListener('click', () => {
    if (state.isStreaming) abortActiveStream();
  });

  document.addEventListener('keydown', (e) => {
    if (isAnyDialogOpen()) return;
    if (e.key === 'Escape') {
      api.hideWindow();
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'n' || k === 'l') {
        e.preventDefault();
        resetChat();
      } else if (k === 'h') {
        e.preventDefault();
        openHistoryModal();
      }
    }
  });

  el.historyDialog.addEventListener('click', (e) => {
    if (e.target === el.historyDialog) el.historyDialog.close();
  });
  el.historyDialog.addEventListener('close', () => {
    if (!isAnyDialogOpen()) api.setSettingsOpen?.(false);
    updateIgnoreMouse(false);
  });
  el.historyCloseBtn.addEventListener('click', () => el.historyDialog.close());
  el.historyDoneBtn.addEventListener('click', () => el.historyDialog.close());
  el.historySearchInput.addEventListener('input', () => {
    renderHistoryList(el.historySearchInput.value);
  });
  el.historyClearBtn.addEventListener('click', clearAllHistory);
  el.historyNewBtn.addEventListener('click', () => {
    el.historyDialog.close();
    resetChat();
  });

  el.settingsDialog.addEventListener('click', (e) => {
    if (e.target === el.settingsDialog) el.settingsDialog.close();
  });
  el.settingsDialog.addEventListener('close', () => {
    if (!isAnyDialogOpen()) api.setSettingsOpen?.(false);
    updateIgnoreMouse(false);
  });
  el.settingsCloseBtn.addEventListener('click', () => el.settingsDialog.close());
  el.settingsDoneBtn.addEventListener('click', () => el.settingsDialog.close());
  el.openAiStudioBtn.addEventListener('click', () => api.openExternal('https://aistudio.google.com/apikey'));

  el.toggleKeyVisibility.addEventListener('click', () => {
    const hidden = el.apiKeyInput.type === 'password';
    el.apiKeyInput.type = hidden ? 'text' : 'password';
    el.toggleKeyVisibility.textContent = hidden ? 'Hide' : 'Show';
  });

  el.saveKeyBtn.addEventListener('click', saveKey);
  el.testKeyBtn.addEventListener('click', testKey);
  el.clearKeyBtn.addEventListener('click', clearKey);

  el.hotkeySelect.addEventListener('change', () => {
    updateWindowPref({ hotkey: el.hotkeySelect.value }, true);
  });

  el.sourceSelect.addEventListener('change', async () => {
    state.selectedSourceId = el.sourceSelect.value;
    await api.selectSource(state.selectedSourceId);
    if (state.stream) {
      stopLiveStream();
      await startLiveStream();
    }
  });
  el.refreshSourcesBtn.addEventListener('click', refreshSources);

  el.modelSelect.addEventListener('change', () => {
    state.uiPrefs.model = el.modelSelect.value;
    saveUiPrefs();
  });
  el.resolutionSelect.addEventListener('change', () => {
    state.uiPrefs.resolution = el.resolutionSelect.value;
    saveUiPrefs();
  });
  el.thinkingSelect.addEventListener('change', () => {
    state.uiPrefs.thinkingLevel = el.thinkingSelect.value;
    saveUiPrefs();
  });

  el.readLiveCheckbox.addEventListener('change', () => {
    state.uiPrefs.readLiveOnSend = el.readLiveCheckbox.checked;
    saveUiPrefs();
  });
  el.highContrastCheckbox.addEventListener('change', () => {
    state.uiPrefs.highContrast = el.highContrastCheckbox.checked;
    saveUiPrefs();
    applyA11yPrefs();
  });
  el.largeTextCheckbox.addEventListener('change', () => {
    state.uiPrefs.largeText = el.largeTextCheckbox.checked;
    saveUiPrefs();
    applyA11yPrefs();
  });
  el.reduceTransparencyCheckbox.addEventListener('change', () => {
    state.uiPrefs.reduceTransparency = el.reduceTransparencyCheckbox.checked;
    saveUiPrefs();
    applyA11yPrefs();
  });
  el.reduceMotionCheckbox.addEventListener('change', () => {
    state.uiPrefs.reduceMotion = el.reduceMotionCheckbox.checked;
    saveUiPrefs();
    applyA11yPrefs();
  });
  el.contentProtectionCheckbox.addEventListener('change', () => {
    updateWindowPref({ contentProtection: el.contentProtectionCheckbox.checked });
  });
  el.stopOnHideCheckbox.addEventListener('change', () => {
    updateWindowPref({ stopStreamOnHide: el.stopOnHideCheckbox.checked });
  });
  el.alwaysOnTopCheckbox.addEventListener('change', () => {
    updateWindowPref({ alwaysOnTop: el.alwaysOnTopCheckbox.checked });
  });
  el.hideOnBlurCheckbox.addEventListener('change', () => {
    updateWindowPref({ hideOnBlur: el.hideOnBlurCheckbox.checked });
  });
  el.allowFileSearchCheckbox.addEventListener('change', () => {
    updateWindowPref({ allowFileSearch: el.allowFileSearchCheckbox.checked });
  });
  el.allowAppLaunchCheckbox.addEventListener('change', () => {
    updateWindowPref({ allowAppLaunch: el.allowAppLaunchCheckbox.checked });
  });
  el.readAloudCheckbox.addEventListener('change', () => {
    state.uiPrefs.readAloud = el.readAloudCheckbox.checked;
    if (!state.uiPrefs.readAloud) {
      state.isSpeaking = false;
      globalThis.speechSynthesis?.cancel();
    }
    saveUiPrefs();
  });

  el.systemPromptInput.addEventListener('input', () => {
    state.uiPrefs.systemPrompt = el.systemPromptInput.value;
    saveUiPrefs();
  });
  el.resetPromptBtn.addEventListener('click', () => {
    el.systemPromptInput.value = state.defaultSystemPrompt;
    state.uiPrefs.systemPrompt = state.defaultSystemPrompt;
    saveUiPrefs();
  });

  api.onAskEvent((evt) => state.activeStreamHandler?.(evt));

  api.onOverlayVisibility((payload) => {
    if (payload?.visible) {
      playGenieOpen();
    } else if (payload?.animate) {
      playGenieClose();
    } else {
      isOverlayVisible = false;
      genieGlowFactor = 0;
      el.glassWrap.classList.add('is-hidden');
      if (el.bezelGlow) el.bezelGlow.style.opacity = '0';
      stopPrismLoop();
      if (state.windowPrefs.stopStreamOnHide && state.stream) {
        stopLiveStream();
      }
    }
  });

  api.onOpenSettings(openSettingsModal);
  api.onOpenHistory?.(openHistoryModal);

  window.addEventListener('beforeunload', () => {
    clearTyping();
    if (mouseRaf) cancelAnimationFrame(mouseRaf);
    if (genieRaf) cancelAnimationFrame(genieRaf);
    if (prismRaf) cancelAnimationFrame(prismRaf);
    if (noticeTimer) clearTimeout(noticeTimer);
    stopLiveStream();
    globalThis.speechSynthesis?.cancel();
    prismGl?.destroy?.();
    prismGl = null;
    genieGl?.destroy?.();
    genieGl = null;
  });
}

async function init() {
  loadUiPrefs();

  el.readLiveCheckbox.checked = Boolean(state.uiPrefs.readLiveOnSend);
  el.readAloudCheckbox.checked = Boolean(state.uiPrefs.readAloud);
  el.highContrastCheckbox.checked = Boolean(state.uiPrefs.highContrast);
  el.largeTextCheckbox.checked = Boolean(state.uiPrefs.largeText);
  el.reduceTransparencyCheckbox.checked = Boolean(state.uiPrefs.reduceTransparency);
  el.reduceMotionCheckbox.checked = Boolean(state.uiPrefs.reduceMotion);
  el.resolutionSelect.value = state.uiPrefs.resolution || 'high';
  el.thinkingSelect.value = state.uiPrefs.thinkingLevel || 'low';
  applyA11yPrefs();

  bindEvents();
  updateLiveDot();
  if (!startedHidden) {
    startPrismLoop();
    playGenieOpen();
  }

  try {
    const cfg = await api.getConfig();
    state.models = Array.isArray(cfg.models) ? cfg.models : [];
    state.hotkeyOptions = Array.isArray(cfg.hotkeyOptions) ? cfg.hotkeyOptions : [];
    state.defaultModel = cfg.defaultModel || 'gemini-4-hydrogen';
    state.defaultSystemPrompt = cfg.defaultSystemPrompt || '';
    state.apiConfigured = Boolean(cfg.configured);
    state.apiSource = cfg.source || 'none';
    state.apiKeyPreview = cfg.keyPreview || '';
    if (cfg.prefs) state.windowPrefs = { ...state.windowPrefs, ...cfg.prefs };
    state.selectedSourceId = cfg.selectedSourceId || 'auto';

    if (state.models.length > 0) {
      el.modelSelect.replaceChildren();
      for (const m of state.models) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        opt.title = m.description || m.label;
        el.modelSelect.appendChild(opt);
      }
      const valid = state.models.some((m) => m.id === state.uiPrefs.model);
      state.uiPrefs.model = valid ? state.uiPrefs.model : state.defaultModel;
      el.modelSelect.value = state.uiPrefs.model;
    }

    if (state.hotkeyOptions.length > 0) {
      el.hotkeySelect.replaceChildren();
      for (const hk of state.hotkeyOptions) {
        const opt = document.createElement('option');
        opt.value = hk.id;
        opt.textContent = hk.label;
        el.hotkeySelect.appendChild(opt);
      }
    }

    if (!state.uiPrefs.systemPrompt) {
      state.uiPrefs.systemPrompt = state.defaultSystemPrompt;
    }
    el.systemPromptInput.value = state.uiPrefs.systemPrompt;

    updateApiStatusUi();
    updateWindowPrefsUi();
    if (!startedHidden) {
      await refreshSources();
    }
  } catch (err) {
    showNotice(`Initialization error: ${err?.message || err}`);
  }
}

init();
