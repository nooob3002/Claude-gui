// main.js — главный процесс Electron.
// Запускает CLI `claude` внутри псевдотерминала (node-pty), управляет выбором
// рабочей папки, настройками подключения (API), темами и чтением чатов
// Claude Code (~/.claude/projects).

const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
// @lydell/node-pty — форк node-pty с готовыми бинарниками (N-API), не требует
// компиляции node-gyp и работает под Electron «из коробки».
const pty = require('@lydell/node-pty');

// --- Пути хранения данных приложения --------------------------------------
const DATA_DIR = app.getPath('userData');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

// Папка, где Claude Code сам хранит все сессии (чаты) в формате JSONL.
const CLAUDE_PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

function ensureDirs() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {
    console.error('Не удалось создать папку', DATA_DIR, e);
  }
}

// --- Конфигурация подключения -----------------------------------------------
// Приложение ориентировано на шлюз freemodel: Base URL задан по умолчанию,
// токен пользователь вписывает свой в секции «Подключение (API)».
// Если очистить оба поля, claude использует собственную авторизацию
// (логин `claude` / переменные окружения ANTHROPIC_AUTH_TOKEN и т.д.).
const DEFAULT_CONNECTION = {
  authToken: '',
  baseUrl: 'https://cc.freemodel.dev',
  disableExperimentalBetas: '1',
};

// Уровни «мощности» — бюджет размышлений модели (MAX_THINKING_TOKENS).
const POWER_LEVELS = {
  low: 0,
  medium: 4000,
  high: 10000,
  max: 32000,
};

const MODELS = [
  'claude-opus-4-8',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
  'claude-haiku-4-5',
];

const DEFAULT_SETTINGS = {
  theme: 'dark',
  model: 'claude-opus-4-8',
  power: 'high',
  workdir: os.homedir(),
  fontSize: 14,
  connection: { ...DEFAULT_CONNECTION },
};

// --- Работа с настройками --------------------------------------------------
function loadSettings() {
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      connection: { ...DEFAULT_CONNECTION, ...(parsed.connection || {}) },
    };
  } catch (e) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settings) {
  try {
    const merged = { ...DEFAULT_SETTINGS, ...settings };
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2), 'utf8');
    return true;
  } catch (e) {
    console.error('Не удалось сохранить настройки', e);
    return false;
  }
}

// --- Чаты Claude Code -------------------------------------------------------
// Claude Code хранит каждую сессию как <session-id>.jsonl в папке
// ~/.claude/projects/<закодированный-путь-рабочей-папки>/.
// Кодировка пути: все символы, кроме букв и цифр, заменяются на «-».
// Пример: C:\Users\Nick\Documents\CLO -> C--Users-Nick-Documents-CLO

function encodeProjectDir(workdir) {
  return String(workdir).replace(/[^a-zA-Z0-9]/g, '-');
}

// Находим папку проекта для указанной рабочей директории.
// Сначала точное совпадение, затем без учёта регистра (Windows).
function findProjectDir(workdir) {
  const encoded = encodeProjectDir(workdir);
  const exact = path.join(CLAUDE_PROJECTS_DIR, encoded);
  if (fs.existsSync(exact)) return exact;
  try {
    const dirs = fs.readdirSync(CLAUDE_PROJECTS_DIR);
    const found = dirs.find((d) => d.toLowerCase() === encoded.toLowerCase());
    if (found) return path.join(CLAUDE_PROJECTS_DIR, found);
  } catch (e) {
    /* папки может ещё не быть */
  }
  return null;
}

// Достаём текст из content-поля сообщения (строка или массив блоков).
function extractText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && block.text) {
      parts.push(block.text);
    } else if (block.type === 'tool_use') {
      parts.push(`[Инструмент: ${block.name || 'tool'}]`);
    }
    // tool_result пропускаем — это технический вывод инструментов
  }
  return parts.join('\n');
}

// Читаем JSONL-файл сессии и превращаем в список сообщений.
function parseSessionFile(fullPath) {
  const messages = [];
  let summary = null;
  let raw;
  try {
    raw = fs.readFileSync(fullPath, 'utf8');
  } catch (e) {
    return { messages, summary };
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch (e) {
      continue; // повреждённая строка — пропускаем
    }
    if (entry.type === 'summary' && entry.summary) {
      summary = entry.summary;
      continue;
    }
    if (entry.isMeta) continue;
    if (entry.type !== 'user' && entry.type !== 'assistant') continue;
    const msg = entry.message;
    if (!msg || !msg.content) continue;
    const text = extractText(msg.content);
    if (!text.trim()) continue;
    // Служебные вставки Claude Code (command-выводы и т.п.) пропускаем
    if (text.startsWith('<command-name>') || text.startsWith('<local-command')) continue;
    messages.push({
      role: entry.type,
      text,
      timestamp: entry.timestamp || null,
    });
  }
  return { messages, summary };
}

// Список чатов для рабочей папки: id, заголовок, дата, кол-во сообщений.
function listChats(workdir) {
  const projectDir = findProjectDir(workdir);
  if (!projectDir) return { dir: null, chats: [] };
  let files;
  try {
    files = fs.readdirSync(projectDir).filter((f) => f.endsWith('.jsonl'));
  } catch (e) {
    return { dir: projectDir, chats: [] };
  }
  const chats = [];
  for (const f of files) {
    const full = path.join(projectDir, f);
    let st;
    try {
      st = fs.statSync(full);
    } catch (e) {
      continue;
    }
    const { messages, summary } = parseSessionFile(full);
    if (!messages.length) continue; // пустые сессии не показываем
    const firstUser = messages.find((m) => m.role === 'user');
    let title = summary || (firstUser ? firstUser.text : 'Без названия');
    title = title.replace(/\s+/g, ' ').trim();
    if (title.length > 80) title = title.slice(0, 80) + '…';
    chats.push({
      id: path.basename(f, '.jsonl'),
      title,
      mtime: st.mtimeMs,
      size: st.size,
      count: messages.length,
    });
  }
  chats.sort((a, b) => b.mtime - a.mtime);
  return { dir: projectDir, chats };
}

// Полное содержимое одного чата.
function readChat(workdir, sessionId) {
  const projectDir = findProjectDir(workdir);
  if (!projectDir) return { messages: [], summary: null };
  const safe = path.basename(sessionId); // защита от path traversal
  const full = path.join(projectDir, safe + '.jsonl');
  return parseSessionFile(full);
}

function deleteChat(workdir, sessionId) {
  const projectDir = findProjectDir(workdir);
  if (!projectDir) return false;
  try {
    const safe = path.basename(sessionId);
    fs.unlinkSync(path.join(projectDir, safe + '.jsonl'));
    return true;
  } catch (e) {
    return false;
  }
}

// --- Состояние текущей сессии ----------------------------------------------
let mainWindow = null;
let ptyProcess = null;

// --- Запуск / остановка pty ------------------------------------------------
function startSession(opts) {
  // opts: { workdir, model, power, cols, rows, connection, resumeId }
  if (ptyProcess) {
    stopSession();
  }

  const settings = loadSettings();
  const workdir = opts.workdir || settings.workdir || os.homedir();
  const model = opts.model || settings.model;
  const powerKey = opts.power || settings.power;
  const thinkingTokens = POWER_LEVELS[powerKey] ?? POWER_LEVELS.high;
  const connection = { ...settings.connection, ...(opts.connection || {}) };

  const env = {
    ...process.env,
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: connection.disableExperimentalBetas,
    ANTHROPIC_MODEL: model,
    MAX_THINKING_TOKENS: String(thinkingTokens),
    FORCE_COLOR: '1',
    TERM: 'xterm-256color',
  };
  // Токен и Base URL задаём только если пользователь их указал — иначе claude
  // использует свою авторизацию (логин или переменные окружения системы).
  if (connection.authToken) env.ANTHROPIC_AUTH_TOKEN = connection.authToken;
  if (connection.baseUrl) env.ANTHROPIC_BASE_URL = connection.baseUrl;

  const isWin = process.platform === 'win32';
  const shell = isWin ? 'cmd.exe' : 'bash';

  // Если передан resumeId — продолжаем существующий чат.
  let args;
  if (opts.resumeId) {
    const safeId = String(opts.resumeId).replace(/[^a-zA-Z0-9-]/g, '');
    args = isWin
      ? ['/c', 'claude', '--resume', safeId]
      : ['-lc', `claude --resume ${safeId}`];
  } else {
    args = isWin ? ['/c', 'claude'] : ['-lc', 'claude'];
  }

  try {
    ptyProcess = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: opts.cols || 120,
      rows: opts.rows || 30,
      cwd: workdir,
      env,
    });
  } catch (e) {
    if (mainWindow) {
      mainWindow.webContents.send('pty:error', `Не удалось запустить claude: ${e.message}`);
    }
    ptyProcess = null;
    return { ok: false, error: e.message };
  }

  ptyProcess.onData((data) => {
    if (mainWindow) mainWindow.webContents.send('pty:data', data);
  });

  ptyProcess.onExit(({ exitCode }) => {
    if (mainWindow) mainWindow.webContents.send('pty:exit', exitCode);
    ptyProcess = null;
  });

  return { ok: true, workdir, model, power: powerKey, thinkingTokens };
}

function stopSession() {
  if (ptyProcess) {
    try {
      ptyProcess.kill();
    } catch (e) {
      /* ignore */
    }
    ptyProcess = null;
  }
}

// --- IPC-обработчики --------------------------------------------------------
function registerIpc() {
  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:save', (_e, settings) => saveSettings(settings));

  ipcMain.handle('meta:get', () => ({
    powerLevels: POWER_LEVELS,
    models: MODELS,
  }));

  ipcMain.handle('dialog:pickFolder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите рабочую папку для Claude',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('session:start', (_e, opts) => startSession(opts || {}));
  ipcMain.handle('session:stop', () => {
    stopSession();
    return { ok: true };
  });

  ipcMain.on('pty:input', (_e, data) => {
    if (ptyProcess) {
      try {
        ptyProcess.write(data);
      } catch (err) {
        /* ignore */
      }
    }
  });

  ipcMain.on('pty:resize', (_e, size) => {
    if (ptyProcess && size && size.cols && size.rows) {
      try {
        ptyProcess.resize(size.cols, size.rows);
      } catch (err) {
        /* ignore */
      }
    }
  });

  // --- Буфер обмена ---
  // Копирование выделенного текста из терминала.
  ipcMain.handle('clipboard:copy', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  // Вставка в терминал. Если в буфере картинка (скриншот) — сохраняем её
  // в PNG-файл внутри рабочей папки и возвращаем путь, чтобы Claude Code
  // смог прочитать изображение. Если текст — возвращаем текст.
  ipcMain.handle('clipboard:paste', (_e, workdir) => {
    const img = clipboard.readImage();
    if (!img.isEmpty()) {
      try {
        const base =
          workdir && fs.existsSync(workdir) ? workdir : os.tmpdir();
        const dir = path.join(base, '.claude-gui', 'images');
        fs.mkdirSync(dir, { recursive: true });
        const stamp = new Date()
          .toISOString()
          .replace(/[:.]/g, '-')
          .slice(0, 19);
        const file = path.join(dir, `screenshot-${stamp}.png`);
        fs.writeFileSync(file, img.toPNG());
        return { type: 'image', path: file };
      } catch (e) {
        return { type: 'error', error: e.message };
      }
    }
    const text = clipboard.readText();
    return { type: 'text', text };
  });

  // --- Чаты (сессии Claude Code) ---
  ipcMain.handle('chats:list', (_e, workdir) => listChats(workdir));
  ipcMain.handle('chats:read', (_e, { workdir, sessionId }) => readChat(workdir, sessionId));
  ipcMain.handle('chats:delete', (_e, { workdir, sessionId }) => deleteChat(workdir, sessionId));
}

// --- Окно -------------------------------------------------------------------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    backgroundColor: '#1e1e2e',
    title: 'Claude GUI',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');

  mainWindow.on('closed', () => {
    stopSession();
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  ensureDirs();
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopSession();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => stopSession());
