import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { GoogleGenAI } from '@google/genai';

export const DEFAULT_MODEL = 'gemini-4-hydrogen';

export const MODELS = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Fast & accurate multimodal reasoning (Recommended)',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    description: 'Frontier intelligence for complex code, charts & math',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    description: 'Ultra-fast, lowest-cost live screen Q&A',
  },
];

export const MODEL_ALLOWLIST = new Set(MODELS.map((m) => m.id));
export const RESOLUTION_ALLOWLIST = new Set(['low', 'medium', 'high', 'ultra_high']);
export const THINKING_ALLOWLIST = new Set(['low', 'medium', 'high']);
export const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_IMAGE_PAYLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_HISTORY_TURNS = 12;

export const DEFAULT_SYSTEM_PROMPT = [
  'You are ScreenLens, a crisp, privacy-first desktop overlay assistant that reads the user\'s live screen strictly in memory and answers questions immediately.',
  'Focus directly on what is actually visible right now. Quote exact error text, identifiers, numbers, or UI labels when relevant.',
  'Keep answers concise, clear, and actionable using clean Markdown (short paragraphs, bullet lists, tables for structured data, and fenced code blocks for code/commands).',
  'If two images are attached for the current turn, the first image is the full live screen context and the second image is the zoomed-in region the user highlighted — prioritize the highlighted region.',
  'If text is partially cut off or unreadable, say so explicitly rather than guessing.',
].join(' ');

let activeApiKey = '';
let apiKeySource = 'none'; // 'env' | 'dotenv' | 'session' | 'none'

export function maskApiKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function loadDotEnv(envFile) {
  if (!envFile || !fs.existsSync(envFile)) return {};
  const content = fs.readFileSync(envFile, 'utf8');
  const vars = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

async function persistKeyToDotEnv(envFile, newKey) {
  let lines = [];
  let eol = '\n';
  if (fs.existsSync(envFile)) {
    const existing = await fsp.readFile(envFile, 'utf8');
    if (existing.includes('\r\n')) eol = '\r\n';
    lines = existing.split(/\r?\n/);
  }
  let replaced = false;
  const serialized = newKey ? `GEMINI_API_KEY=${newKey}` : null;
  const nextLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^GEMINI_API_KEY\s*=/.test(trimmed)) {
      if (!replaced && serialized !== null) {
        nextLines.push(serialized);
        replaced = true;
      }
      continue;
    }
    nextLines.push(line);
  }
  if (!replaced && serialized !== null) {
    while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
      nextLines.pop();
    }
    nextLines.push(serialized);
  }
  const output = nextLines.length > 0 ? nextLines.join(eol) + eol : '';
  await fsp.writeFile(envFile, output, 'utf8');
}

export function initializeApiKey(envFile) {
  activeApiKey = '';
  apiKeySource = 'none';
  const envKey = (process.env.GEMINI_API_KEY || '').trim();
  if (envKey) {
    activeApiKey = envKey;
    apiKeySource = 'env';
    return getApiKeyState();
  }
  try {
    const vars = loadDotEnv(envFile);
    const dotKey = (vars.GEMINI_API_KEY || '').trim();
    if (dotKey) {
      activeApiKey = dotKey;
      apiKeySource = 'dotenv';
    }
  } catch {
    // Ignore unreadable .env at startup; user can configure in Settings.
  }
  return getApiKeyState();
}

export function getApiKeyState() {
  return {
    configured: Boolean(activeApiKey),
    source: apiKeySource,
    keyPreview: maskApiKey(activeApiKey),
  };
}

export async function saveApiKey(rawKey, persistToEnv, envFile) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) {
    throw new Error('Please provide a non-empty Gemini API key.');
  }
  if (/[\r\n]/.test(key)) {
    throw new Error('API key cannot contain newline characters.');
  }
  activeApiKey = key;
  if (persistToEnv && envFile) {
    await persistKeyToDotEnv(envFile, key);
    apiKeySource = 'dotenv';
  } else {
    apiKeySource = 'session';
  }
  return getApiKeyState();
}

export async function clearApiKey(persistToEnv, envFile) {
  activeApiKey = '';
  apiKeySource = 'none';
  if (persistToEnv && envFile) {
    await persistKeyToDotEnv(envFile, '');
  }
  return getApiKeyState();
}

export function formatReadableError(err) {
  if (!err) return 'An unexpected error occurred.';
  const raw = err.message || String(err);
  const status = err.status || err.statusCode || err.code;
  if (status === 401 || status === 403 || /API_KEY_INVALID|invalid api key|unauthorized|permission/i.test(raw)) {
    return 'Invalid or unauthorized Gemini API key. Check your key in Settings and try again.';
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return 'Gemini API rate limit or quota exceeded. Please wait a moment and try again.';
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|fetch failed|network/i.test(raw)) {
    return 'Network error reaching the Gemini API. Check your internet connection and retry.';
  }
  return raw.length > 320 ? `${raw.slice(0, 320)}…` : raw;
}

function estimateBase64Bytes(b64) {
  if (typeof b64 !== 'string' || b64.length === 0) return 0;
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return Math.floor((b64.length * 3) / 4) - padding;
}

function normalizeFrames(frame) {
  if (frame == null) return [];
  let list = [];
  if (Array.isArray(frame)) {
    list = frame;
  } else if (typeof frame === 'object') {
    if ('full' in frame || 'region' in frame) {
      if (frame.full) list.push({ ...frame.full, label: frame.full.label || 'full' });
      if (frame.region) list.push({ ...frame.region, label: frame.region.label || 'region' });
    } else if ('data' in frame || 'mimeType' in frame) {
      list.push(frame);
    }
  } else {
    throw new Error('Invalid frame payload.');
  }

  if (list.length > 2) {
    throw new Error('A maximum of 2 transient frames (full screen + focus region) is supported.');
  }

  const normalized = [];
  let totalBytes = 0;
  for (const item of list) {
    if (!item || typeof item.data !== 'string' || typeof item.mimeType !== 'string') {
      throw new Error('Each frame must include base64 data and mimeType.');
    }
    const mimeType = item.mimeType.trim().toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new Error(`Unsupported frame MIME type: ${mimeType}`);
    }
    const cleanData = item.data.replace(/^data:[^;]+;base64,/, '').trim();
    const bytes = estimateBase64Bytes(cleanData);
    if (bytes <= 0) {
      throw new Error('Transient frame data is empty.');
    }
    totalBytes += bytes;
    if (totalBytes > MAX_IMAGE_PAYLOAD_BYTES) {
      throw new Error('Live frame payload exceeds the 20 MB limit.');
    }
    normalized.push({
      data: cleanData,
      mimeType,
      label: typeof item.label === 'string' ? item.label.slice(0, 40) : '',
    });
  }
  return normalized;
}

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const steps = [];
  const recent = history.slice(-MAX_HISTORY_TURNS);
  for (const turn of recent) {
    if (!turn || typeof turn !== 'object') continue;
    const text = typeof turn.text === 'string' ? turn.text.trim() : '';
    if (!text) continue;
    if (turn.role === 'user') {
      steps.push({
        type: 'user_input',
        content: [{ type: 'text', text: text.slice(0, 16000) }],
      });
    } else if (turn.role === 'assistant') {
      steps.push({
        type: 'model_output',
        content: [{ type: 'text', text: text.slice(0, 24000) }],
      });
    }
  }
  return steps;
}

/**
 * Build a strictly stateless (store: false) Gemini Interactions API request.
 * Prior turns are text-only; transient live frame(s) attach solely to the current turn.
 */
export function buildInteractionRequest({
  question,
  frame = null,
  fileSearchContext = null,
  history = [],
  model = DEFAULT_MODEL,
  resolution = 'high',
  thinkingLevel = 'low',
  systemInstruction = DEFAULT_SYSTEM_PROMPT,
} = {}) {
  const cleanQuestion = typeof question === 'string' ? question.trim() : '';
  if (!cleanQuestion) {
    throw new Error('Please enter a question.');
  }
  if (cleanQuestion.length > 20000) {
    throw new Error('Question is too long (max 20,000 characters).');
  }

  const safeModel = typeof model === 'string' && MODEL_ALLOWLIST.has(model)
    ? model
    : DEFAULT_MODEL;
  const safeResolution = typeof resolution === 'string' && RESOLUTION_ALLOWLIST.has(resolution)
    ? resolution
    : 'high';
  const safeThinking = typeof thinkingLevel === 'string' && THINKING_ALLOWLIST.has(thinkingLevel)
    ? thinkingLevel
    : 'low';
  const safeSystem = typeof systemInstruction === 'string' && systemInstruction.trim()
    ? systemInstruction.trim().slice(0, 8000)
    : DEFAULT_SYSTEM_PROMPT;

  const hasFileSearch = typeof fileSearchContext === 'string' && fileSearchContext.trim().length > 0;
  // Defense-in-depth: never attach a screenshot on a local file-search request
  const frames = hasFileSearch ? [] : normalizeFrames(frame);
  const inputSteps = sanitizeHistory(history);

  let composedPrompt = cleanQuestion;
  if (hasFileSearch) {
    composedPrompt = [
      cleanQuestion,
      '',
      fileSearchContext.trim().slice(0, 12000),
      '',
      '(Note: Answer the user\'s file-location question directly from the metadata-only local search results above. Do not refer to the screen — no screenshot was captured or sent.)',
    ].join('\n');
  } else if (frames.length === 2) {
    composedPrompt = [
      cleanQuestion,
      '',
      '(Live view note: Image 1 is the full live screen context. Image 2 is a zoomed-in region highlighted by the user — prioritize Image 2 when answering.)',
    ].join('\n');
  } else if (frames.length === 1 && frames[0].label === 'region') {
    composedPrompt = [
      cleanQuestion,
      '',
      '(Live view note: The attached transient frame is a region highlighted by the user on the live screen.)',
    ].join('\n');
  }

  const currentContent = [{ type: 'text', text: composedPrompt }];
  for (const img of frames) {
    currentContent.push({
      type: 'image',
      data: img.data,
      mime_type: img.mimeType,
      resolution: safeResolution,
    });
  }

  inputSteps.push({
    type: 'user_input',
    content: currentContent,
  });

  return {
    model: safeModel,
    input: inputSteps,
    system_instruction: safeSystem,
    generation_config: { thinking_level: safeThinking },
    store: false,
    stream: true,
  };
}

export async function testApiKey(candidateKey) {
  const key = (typeof candidateKey === 'string' && candidateKey.trim())
    ? candidateKey.trim()
    : activeApiKey;
  if (!key) {
    return { ok: false, error: 'No API key provided or configured.' };
  }

  const startedAt = Date.now();
  try {
    const ai = new GoogleGenAI({ apiKey: key });
    await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: 'Reply with OK.',
      generation_config: { thinking_level: 'minimal', max_output_tokens: 16 },
      store: false,
    });
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch (err) {
    return { ok: false, error: formatReadableError(err) };
  }
}

export async function streamAsk(params, { onEvent, isAborted }) {
  if (!activeApiKey) {
    const err = new Error('Please configure your Gemini API key in Settings first.');
    err.code = 'API_KEY_REQUIRED';
    throw err;
  }

  let request = buildInteractionRequest(params);
  // Drop caller reference to frame data immediately
  if (params && typeof params === 'object') {
    params.frame = null;
  }

  try {
    const ai = new GoogleGenAI({ apiKey: activeApiKey });
    const stream = await ai.interactions.create(request);
    // Clear request payload reference ASAP so transient image bytes can be GC'd while streaming
    request = null;

    for await (const event of stream) {
      if (isAborted?.()) break;
      if (!event || !event.event_type) continue;

      if (event.event_type === 'step.start' && event.step?.type === 'thought') {
        onEvent({ type: 'thinking' });
      } else if (event.event_type === 'step.delta' && event.delta?.type === 'text' && typeof event.delta.text === 'string') {
        onEvent({ type: 'delta', text: event.delta.text });
      } else if (event.event_type === 'interaction.completed') {
        onEvent({
          type: 'done',
          usage: event.interaction?.usage ?? null,
        });
      } else if (event.event_type === 'error') {
        onEvent({
          type: 'error',
          message: formatReadableError(event.error || { message: 'Model returned an error.' }),
        });
      }
    }
  } catch (err) {
    request = null;
    if (!isAborted?.()) {
      onEvent({
        type: 'error',
        message: formatReadableError(err),
      });
    }
  }
}
