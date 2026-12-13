const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  minimize: () => ipcRenderer.send("window-minimize"),
  maximize: () => ipcRenderer.send("window-maximize"),
  close: () => ipcRenderer.send("window-close"),
  restartPc: () => ipcRenderer.invoke("pc:restart"),
  shutdownPc: () => ipcRenderer.invoke("pc:shutdown"),

  onUpdateStatus: (cb) =>
    ipcRenderer.on("update-status", (_, data) => cb(data)),
  onUpdateProgress: (cb) =>
    ipcRenderer.on("update-progress", (_, data) => cb(data)),
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  getAppUpdateState: () => ipcRenderer.invoke("app-update:get-state"),
  checkAppUpdate: () => ipcRenderer.invoke("app-update:check"),
  updateApp: () => ipcRenderer.invoke("app-update:update"),
  onAppUpdateStatus: (cb) =>
    ipcRenderer.on("app-update-status", (_, data) => cb(data)),
  onAppUpdateProgress: (cb) =>
    ipcRenderer.on("app-update-progress", (_, data) => cb(data)),
  reportError: (message, details) => ipcRenderer.send("renderer-log", { level: "ERROR", message, details }),
  getSystemIdleState: () => ipcRenderer.invoke("get-system-idle-state"),
  onSystemIdleState: (callback) =>
    ipcRenderer.on("system-idle-state", (_, state) => callback(state)),

  launchGame: (gameId, launchMethod, appId, title) =>
    ipcRenderer.send("launch-game", gameId, launchMethod, appId, title),
  launchGameAsHost: (data) => ipcRenderer.send("launch-game-as-host", data),
  launchGameHostJoin: (room) =>
    ipcRenderer.invoke("launch-game-host-join", room),
  stopGame: (gameId) => ipcRenderer.send("stop-game", gameId),
  isGameRunning: (gameId) => ipcRenderer.invoke("is-game-running", gameId),
  getElapsedTime: (gameId) => ipcRenderer.invoke("get-elapsed-time", gameId),

  scanForGames: () => ipcRenderer.invoke("scan-for-games"),

  onGameStarted: (callback) =>
    ipcRenderer.on("game-started", (_, data) => callback(data)),
  onGameStopped: (callback) =>
    ipcRenderer.on("game-stopped", (_, data) => callback(data)),
  onLaunchFailed: (callback) =>
    ipcRenderer.on("launch-failed", (_, data) => callback(data)),
  onLaunchStatus: (callback) =>
    ipcRenderer.on("launch-status", (_, data) => callback(data)),

  removeAllListeners: (channel) => ipcRenderer.removeAllListeners(channel),

  getGames: () => ipcRenderer.invoke("db-get-games"),
  getGameLibrarySorting: () => ipcRenderer.invoke("game-library:get-sorting"),
  saveGameLibraryOrder: (ids) => ipcRenderer.invoke("game-library:save-order", ids),
  saveGameLibrarySort: (mode) => ipcRenderer.invoke("game-library:save-sort", mode),
  getLeft4Dead2Maps: () => ipcRenderer.invoke("db-get-left4dead2-maps"),
  getPcSpecs: () => ipcRenderer.invoke("db-get-pc-specs"),
  savePcSpec: (pcSpec, originalPcIp) =>
    ipcRenderer.invoke("db-save-pc-spec", pcSpec, originalPcIp),
  deletePcSpec: (pcIp) => ipcRenderer.invoke("db-delete-pc-spec", pcIp),
  saveCoverImage: (params) => ipcRenderer.invoke("save-cover-image", params),
  addGame: (game) => ipcRenderer.invoke("db-add-game", game),
  pickGameExecutable: () => ipcRenderer.invoke("game:pick-executable"),
  deleteGame: (id) => ipcRenderer.invoke("db-delete-game", id),
  updateGame: (id, updates) =>
    ipcRenderer.invoke("db-update-game", id, updates),
  verifyOwner: (username, password) =>
    ipcRenderer.invoke("db-verify-owner", username, password),
  changePassword: (currentPass, newPass) =>
    ipcRenderer.invoke("db-change-password", currentPass, newPass),
  getGcashNumber: () => ipcRenderer.invoke("db-get-gcash-number"),
  updateGcashNumber: (gcashNumber) =>
    ipcRenderer.invoke("db-update-gcash-number", gcashNumber),
  getServerUrl: () => ipcRenderer.invoke("db-get-server-url"),
  saveServerUrl: (serverUrl) =>
    ipcRenderer.invoke("db-save-server-url", serverUrl),
  deleteServerUrl: () => ipcRenderer.invoke("db-delete-server-url"),
  getStorageInfo: () => ipcRenderer.invoke("db-get-storage-info"),
  createRoom: (data) => ipcRenderer.invoke("create-room", data),
  getRooms: () => ipcRenderer.invoke("get-rooms"),
  closeRoom: (roomId) => ipcRenderer.invoke("close-room", roomId),
  checkGameUpdates: () => ipcRenderer.invoke("check-game-updates"),

  openExternal: (url) => ipcRenderer.send("open-external", url),
  openMultipleRobloxInstances: () =>
    ipcRenderer.invoke("open-multiple-roblox-instances"),
  getDiscordStatus: () => ipcRenderer.invoke("discord:status"),
  launchDiscord: () => ipcRenderer.invoke("discord:launch"),
  installDiscord: () => ipcRenderer.invoke("discord:install"),
  onDiscordProgress: (callback) => {
    ipcRenderer.on("discord:progress", (_event, progress) => callback(progress));
  },
  onInstallProgress: (callback) =>
    ipcRenderer.on("install-progress", (event, data) => callback(data)),
  lockControlPanel: () => ipcRenderer.invoke("cp:lock"),
  unlockControlPanel: () => ipcRenderer.invoke("cp:unlock"),
  authorizeOwnerSettings: () => ipcRenderer.invoke("owner:settings"),
  endOwnerSession: () => ipcRenderer.invoke("owner:logout"),
  getCpStatus: () => ipcRenderer.invoke("cp:status"),
  openWindowsControlPanel: () => ipcRenderer.invoke("cp:open-control-panel"),
  driveAccessPolicy: (action, initialMask) => ipcRenderer.invoke("cp:drive-access", action, initialMask),
  openLocalGroupPolicyEditor: () => ipcRenderer.invoke("cp:open-gpedit"),
});
