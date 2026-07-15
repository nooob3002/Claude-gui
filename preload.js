// preload.js — безопасный мост между рендерером и главным процессом.
// contextIsolation включён, поэтому весь доступ к Node/IPC идёт через этот API.

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Настройки
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),

  // Метаданные (уровни мощности, список моделей)
  getMeta: () => ipcRenderer.invoke('meta:get'),

  // Выбор рабочей папки
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),

  // Управление сессией (opts.resumeId — продолжить существующий чат)
  startSession: (opts) => ipcRenderer.invoke('session:start', opts),
  stopSession: () => ipcRenderer.invoke('session:stop'),

  // Поток терминала
  sendInput: (data) => ipcRenderer.send('pty:input', data),
  resize: (cols, rows) => ipcRenderer.send('pty:resize', { cols, rows }),
  onData: (cb) => ipcRenderer.on('pty:data', (_e, data) => cb(data)),
  onExit: (cb) => ipcRenderer.on('pty:exit', (_e, code) => cb(code)),
  onError: (cb) => ipcRenderer.on('pty:error', (_e, msg) => cb(msg)),

  // Буфер обмена (копирование/вставка текста и скриншотов в терминал)
  copyText: (text) => ipcRenderer.invoke('clipboard:copy', text),
  pasteClipboard: (workdir) => ipcRenderer.invoke('clipboard:paste', workdir),

  // Абсолютный путь файла, перетащенного в окно (drag & drop)
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (e) {
      return file && file.path ? file.path : null;
    }
  },

  // Чаты (сессии Claude Code из ~/.claude/projects)
  listChats: (workdir) => ipcRenderer.invoke('chats:list', workdir),
  readChat: (workdir, sessionId) => ipcRenderer.invoke('chats:read', { workdir, sessionId }),
  deleteChat: (workdir, sessionId) => ipcRenderer.invoke('chats:delete', { workdir, sessionId }),
});
