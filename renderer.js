// renderer.js — логика интерфейса. Управляет xterm-терминалом, панелью
// настроек, переключением тем и просмотром чатов Claude Code.
// Node/IPC доступны только через window.api (см. preload.js).

/* global Terminal, FitAddon, WebLinksAddon */

// ---------- Темы для xterm (совпадают с CSS-темами) ----------
const XTERM_THEMES = {
  dark: { background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#89b4fa' },
  light: { background: '#ffffff', foreground: '#4c4f69', cursor: '#1e66f5' },
  dracula: { background: '#282a36', foreground: '#f8f8f2', cursor: '#bd93f9' },
  solarized: { background: '#002b36', foreground: '#93a1a1', cursor: '#268bd2' },
  matrix: { background: '#000000', foreground: '#33ff33', cursor: '#00ff41' },
};

// ---------- Элементы ----------
const el = {
  workdir: document.getElementById('workdir'),
  pickFolder: document.getElementById('pickFolder'),
  model: document.getElementById('model'),
  apiUrl: document.getElementById('apiUrl'),
  apiToken: document.getElementById('apiToken'),
  tokenToggle: document.getElementById('tokenToggle'),
  thinkingToggle: document.getElementById('thinkingToggle'),
  thinkingLabel: document.getElementById('thinkingLabel'),
  theme: document.getElementById('theme'),
  startBtn: document.getElementById('startBtn'),
  stopBtn: document.getElementById('stopBtn'),
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  sidebar: document.getElementById('sidebar'),
  logsToggle: document.getElementById('logsToggle'),
  chatsClose: document.getElementById('chatsClose'),
  refreshLogs: document.getElementById('refreshLogs'),
  logsUl: document.getElementById('logsUl'),
  logsDir: document.getElementById('logsDir'),
  logTitle: document.getElementById('logTitle'),
  chatView: document.getElementById('chatView'),
  deleteLog: document.getElementById('deleteLog'),
  continueChat: document.getElementById('continueChat'),
};

// Человекочитаемое имя модели по её id (для списка выбора).
// claude-opus-4-8 -> Opus 4.8, claude-sonnet-5 -> Sonnet 5.
function prettyModelName(id) {
  if (!id) return '—';
  const m = String(id).match(/claude-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?/i);
  if (!m) return id;
  const family = m[1].charAt(0).toUpperCase() + m[1].slice(1);
  return m[3] ? `${family} ${m[2]}.${m[3]}` : `${family} ${m[2]}`;
}

// Заполняем список моделей из meta:get; сохранённая модель добавляется в
// список, даже если её нет среди стандартных (пользователь мог вписать свою).
function fillModelSelect(models, current) {
  const ids = [...models];
  if (current && !ids.includes(current)) ids.push(current);
  el.model.innerHTML = '';
  for (const id of ids) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = prettyModelName(id);
    opt.title = id;
    el.model.appendChild(opt);
  }
  if (current) el.model.value = current;
}

let term, fitAddon;
let running = false;
let settings = {};
let selectedChatId = null;

// ---------- Инициализация терминала ----------
function initTerminal(theme) {
  term = new Terminal({
    fontFamily: "'Cascadia Code', 'Consolas', monospace",
    fontSize: settings.fontSize || 14,
    cursorBlink: true,
    theme: XTERM_THEMES[theme] || XTERM_THEMES.dark,
    scrollback: 10000,
  });
  fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  try {
    term.loadAddon(new WebLinksAddon.WebLinksAddon());
  } catch (e) {
    /* addon опционален */
  }
  const termEl = document.getElementById('terminal');
  term.open(termEl);
  fit();

  // Ввод пользователя -> pty
  term.onData((data) => {
    if (running) window.api.sendInput(data);
  });

  // ---- Копирование / вставка ----
  // Ctrl+C с выделением — копировать (без выделения — обычный SIGINT).
  // Ctrl+V — вставить текст или скриншот из буфера обмена.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const key = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey && key === 'c' && term.hasSelection()) {
      window.api.copyText(term.getSelection());
      term.clearSelection();
      return false;
    }
    if (e.ctrlKey && !e.altKey && key === 'v') {
      pasteIntoTerminal();
      return false;
    }
    return true;
  });

  // Правый клик: есть выделение — копируем его, нет — вставляем из буфера.
  termEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (term.hasSelection()) {
      window.api.copyText(term.getSelection());
      term.clearSelection();
    } else {
      pasteIntoTerminal();
    }
  });

  // Drag & drop файлов (в т.ч. скриншотов) прямо в терминал —
  // вставляем их пути, Claude Code сам прочитает содержимое.
  termEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  termEl.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!running || !e.dataTransfer.files.length) return;
    const paths = [];
    for (const f of e.dataTransfer.files) {
      const p = window.api.getPathForFile(f);
      if (p) paths.push(quotePath(p));
    }
    if (paths.length) {
      term.paste(paths.join(' ') + ' ');
      term.focus();
    }
  });
}

// Оборачиваем путь в кавычки, если в нём есть пробелы.
function quotePath(p) {
  return /\s/.test(p) ? `"${p}"` : p;
}

// Вставка из буфера обмена: текст вставляем через term.paste (bracketed
// paste — многострочный текст не «отправляется» построчно). Картинка
// сохраняется в PNG, в терминал вставляется её путь.
async function pasteIntoTerminal() {
  if (!running || !term) return;
  const res = await window.api.pasteClipboard(el.workdir.value || '');
  if (!res) return;
  if (res.type === 'image') {
    term.paste(quotePath(res.path) + ' ');
  } else if (res.type === 'text' && res.text) {
    term.paste(res.text);
  } else if (res.type === 'error') {
    term.writeln('\r\n\x1b[31mНе удалось вставить изображение: ' + res.error + '\x1b[0m');
  }
  term.focus();
}

function fit() {
  if (!fitAddon) return;
  try {
    fitAddon.fit();
    if (running && term) window.api.resize(term.cols, term.rows);
  } catch (e) {
    /* ignore */
  }
}

window.addEventListener('resize', fit);

// ---------- Применение темы ----------
function applyTheme(theme) {
  document.body.setAttribute('data-theme', theme);
  if (term) term.options.theme = XTERM_THEMES[theme] || XTERM_THEMES.dark;
}

// ---------- Режим размышлений (toggle ↔ power) ----------
// Выкл → 'low' (0 токенов), Вкл → 'high' (10000 токенов).
function powerFromToggle() {
  return el.thinkingToggle.checked ? 'high' : 'low';
}
function applyThinkingToggle(power) {
  const on = power !== 'low' && power !== undefined; // всё, что не low, считаем «вкл»
  el.thinkingToggle.checked = on;
  el.thinkingLabel.textContent = on ? 'Вкл' : 'Выкл';
}

// ---------- Статус ----------
function setStatus(isRunning) {
  running = isRunning;
  el.statusDot.classList.toggle('on', isRunning);
  el.statusText.textContent = isRunning ? 'Работает' : 'Остановлено';
  el.startBtn.disabled = isRunning;
  el.stopBtn.disabled = !isRunning;
  // Папку, модель и подключение нельзя менять на лету
  el.pickFolder.disabled = isRunning;
  el.model.disabled = isRunning;
  el.apiUrl.disabled = isRunning;
  el.apiToken.disabled = isRunning;
}

// ---------- Сохранение текущих настроек ----------
function collectSettings() {
  return {
    ...settings,
    workdir: el.workdir.value || settings.workdir,
    model: el.model.value || settings.model,
    power: powerFromToggle(),
    theme: el.theme.value,
    connection: {
      ...settings.connection,
      baseUrl: el.apiUrl.value.trim(),
      authToken: el.apiToken.value.trim(),
    },
  };
}

async function persist() {
  settings = collectSettings();
  await window.api.saveSettings(settings);
}

// ---------- Запуск / остановка сессии ----------
async function start(resumeId) {
  if (!el.workdir.value) {
    const picked = await window.api.pickFolder();
    if (picked) el.workdir.value = picked;
    else return;
  }
  await persist();

  showRight('terminal');
  term.reset();
  const res = await window.api.startSession({
    workdir: el.workdir.value,
    model: settings.model,
    power: powerFromToggle(),
    cols: term.cols,
    rows: term.rows,
    resumeId: resumeId || undefined,
  });

  if (res && res.ok) {
    setStatus(true);
    term.focus();
    fit();
  } else {
    term.writeln('\r\n\x1b[31mОшибка запуска: ' + (res && res.error) + '\x1b[0m');
  }
}

async function stop() {
  await window.api.stopSession();
  setStatus(false);
  term.writeln('\r\n\x1b[33m— Сессия остановлена —\x1b[0m');
}

// ---------- Чаты ----------
async function loadChatsList() {
  const { dir, chats } = await window.api.listChats(el.workdir.value || '');
  el.logsDir.textContent = dir ? 'Папка: ' + dir : 'Для этой рабочей папки чатов ещё нет';
  el.logsUl.innerHTML = '';
  if (!chats.length) {
    el.logsUl.innerHTML =
      '<li style="color:var(--text-dim)">Чатов пока нет. Запустите сессию и напишите что-нибудь.</li>';
    return;
  }
  for (const chat of chats) {
    const li = document.createElement('li');
    const date = new Date(chat.mtime).toLocaleString('ru-RU');
    const titleDiv = document.createElement('div');
    titleDiv.textContent = chat.title;
    const metaDiv = document.createElement('div');
    metaDiv.className = 'log-meta';
    metaDiv.textContent = `${date} · ${chat.count} сообщ.`;
    li.appendChild(titleDiv);
    li.appendChild(metaDiv);
    li.addEventListener('click', () => openChat(chat, li));
    el.logsUl.appendChild(li);
  }
}

function renderMessages(messages) {
  el.chatView.innerHTML = '';
  for (const msg of messages) {
    const bubble = document.createElement('div');
    bubble.className = 'chat-msg ' + (msg.role === 'user' ? 'chat-user' : 'chat-assistant');

    const roleEl = document.createElement('div');
    roleEl.className = 'chat-role';
    let roleText = msg.role === 'user' ? 'Вы' : 'Claude';
    if (msg.timestamp) {
      roleText += ' · ' + new Date(msg.timestamp).toLocaleString('ru-RU');
    }
    roleEl.textContent = roleText;

    const textEl = document.createElement('div');
    textEl.className = 'chat-text';
    textEl.textContent = msg.text;

    bubble.appendChild(roleEl);
    bubble.appendChild(textEl);
    el.chatView.appendChild(bubble);
  }
  el.chatView.scrollTop = el.chatView.scrollHeight;
}

async function openChat(chat, liEl) {
  selectedChatId = chat.id;
  document.querySelectorAll('#logsUl li').forEach((l) => l.classList.remove('active'));
  if (liEl) liEl.classList.add('active');
  el.logTitle.textContent = chat.title;
  el.deleteLog.disabled = false;
  el.continueChat.disabled = false;
  showRight('chat');
  el.chatView.innerHTML = '<div style="color:var(--text-dim)">Загрузка...</div>';
  const { messages } = await window.api.readChat(el.workdir.value || '', chat.id);
  if (!messages.length) {
    el.chatView.innerHTML = '<div style="color:var(--text-dim)">Сообщений нет</div>';
    return;
  }
  renderMessages(messages);
}

async function deleteSelectedChat() {
  if (!selectedChatId) return;
  const ok = await window.api.deleteChat(el.workdir.value || '', selectedChatId);
  if (ok) {
    selectedChatId = null;
    el.chatView.innerHTML = '';
    el.logTitle.textContent = 'Выберите чат слева';
    el.deleteLog.disabled = true;
    el.continueChat.disabled = true;
    showRight('terminal');
    loadChatsList();
  }
}

async function continueSelectedChat() {
  if (!selectedChatId) return;
  if (running) await stop();
  el.sidebar.classList.remove('chats-open'); // закрываем панель чатов
  showRight('terminal');
  await start(selectedChatId);
}

// ---------- Плавающие подсказки («?») ----------
// Один общий тултип с position: fixed — не обрезается сайдбаром/терминалом.
function initTooltips() {
  const tip = document.getElementById('tip');
  if (!tip) return;
  const show = (target) => {
    const text = target.getAttribute('data-tip');
    if (!text) return;
    tip.textContent = text;
    const r = target.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 280)) + 'px';
    tip.style.top = r.bottom + 8 + 'px';
    tip.classList.add('show');
  };
  const hide = () => tip.classList.remove('show');
  document.querySelectorAll('.hint').forEach((h) => {
    h.addEventListener('mouseenter', () => show(h));
    h.addEventListener('mouseleave', hide);
    h.addEventListener('focus', () => show(h));
    h.addEventListener('blur', hide);
  });
}

// ---------- Переключение правой области ----------
// mode: 'terminal' | 'chat'
function showRight(mode) {
  document.getElementById('view-terminal').classList.toggle('active', mode === 'terminal');
  document.getElementById('view-chat').classList.toggle('active', mode === 'chat');
  if (mode === 'terminal') setTimeout(fit, 50); // пересчёт размеров xterm
}

// ---------- Начальная загрузка ----------
async function boot() {
  settings = await window.api.getSettings();
  const meta = await window.api.getMeta();

  // Применяем сохранённые значения
  el.workdir.value = settings.workdir || '';
  fillModelSelect(meta.models || [], settings.model);
  const conn = settings.connection || {};
  el.apiUrl.value = conn.baseUrl || '';
  el.apiToken.value = conn.authToken || '';
  applyThinkingToggle(settings.power);
  el.theme.value = settings.theme;

  applyTheme(settings.theme);
  initTerminal(settings.theme);
  setStatus(false);

  term.writeln('\x1b[36mClaude GUI\x1b[0m — выберите папку и нажмите «Запустить».');
  term.writeln('\x1b[90mРежим размышлений применяется при старте сессии.\x1b[0m');
  if (!conn.authToken && conn.baseUrl) {
    term.writeln(
      '\x1b[33mУкажите ваш API-токен в секции «Подключение (API)» слева —\r\n' +
        'без него шлюз ' + conn.baseUrl + ' не примет запросы.\x1b[0m\r\n'
    );
  } else if (!conn.authToken) {
    term.writeln(
      '\x1b[90mПодключение (API) не заполнено — будет использована авторизация claude\r\n' +
        '(вход командой `claude` в терминале или переменные окружения).\x1b[0m\r\n'
    );
  } else {
    term.writeln('');
  }

  // Обработчики
  el.pickFolder.addEventListener('click', async () => {
    const p = await window.api.pickFolder();
    if (p) {
      el.workdir.value = p;
      persist();
    }
  });
  el.theme.addEventListener('change', () => {
    applyTheme(el.theme.value);
    persist();
  });
  el.model.addEventListener('change', persist);
  el.apiUrl.addEventListener('change', persist);
  el.apiToken.addEventListener('change', persist);
  // Показать/скрыть токен
  el.tokenToggle.addEventListener('click', () => {
    el.apiToken.type = el.apiToken.type === 'password' ? 'text' : 'password';
  });
  el.thinkingToggle.addEventListener('change', () => {
    el.thinkingLabel.textContent = el.thinkingToggle.checked ? 'Вкл' : 'Выкл';
    persist();
  });
  el.startBtn.addEventListener('click', () => start());
  el.stopBtn.addEventListener('click', stop);
  // Открыть выезжающую панель чатов (наезжает поверх настроек).
  el.logsToggle.addEventListener('click', () => {
    el.sidebar.classList.add('chats-open');
    loadChatsList();
  });
  // Закрыть панель чатов (уезжает, снова видны настройки).
  el.chatsClose.addEventListener('click', () => {
    el.sidebar.classList.remove('chats-open');
  });
  el.refreshLogs.addEventListener('click', loadChatsList);
  el.deleteLog.addEventListener('click', deleteSelectedChat);
  el.continueChat.addEventListener('click', continueSelectedChat);
  initTooltips();

  // Поток из pty
  window.api.onData((data) => term.write(data));
  window.api.onExit(() => {
    setStatus(false);
    term.writeln('\r\n\x1b[33m— Процесс claude завершился —\x1b[0m');
  });
  window.api.onError((msg) => {
    term.writeln('\r\n\x1b[31m' + msg + '\x1b[0m');
    setStatus(false);
  });
}

boot();
