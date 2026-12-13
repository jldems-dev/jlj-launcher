const { exec } = require("child_process");
const util = require("util");
const path = require("path");
const { stat } = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const { app, dialog, shell } = require('electron');
const systemActivityService = require("../services/systemActivityService");
const { manageDriveAccessPolicy } = require("../services/driveAccessPolicyService");
const { createDiscordService } = require("../services/discordService");

const execAsync = util.promisify(exec);
const allowedExternalUrls = new Set([
  "https://facebook.com",
  "https://youtube.com",
  "https://tiktok.com",
  "https://www.instagram.com/",
  "https://google.com",
]);

function registerIpcHandlers({
  ipcMain,
  appUpdateService,
  store,
  trackingService,
  launchService,
  detectionService,
  hostService,
  updateService,
  getMainWindow,
  hideMainWindow,
  cpService,
  popupWindowService,
  adminSocketService,
  logger,
}) {
  const discord = createDiscordService();
  const launcherUrl = pathToFileURL(path.join(app.getAppPath(), "index.html")).href;
  const trackedOwnerWindows = new WeakSet();
  let ownerFrame;
  let loginAttempt = 0;
  function clearOwnerSession() {
    ownerFrame = undefined;
    loginAttempt++;
  }
  function launcherRequest(operation) {
    return (event, ...args) => {
      const contents = getMainWindow()?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame || event.senderFrame?.url !== launcherUrl) {
        throw new Error("Requests are restricted to the launcher window.");
      }
      return operation(contents, event.senderFrame, ...args);
    };
  }

  function ownerRequest(operation) {
    return launcherRequest((contents, frame, ...args) => {
      if (frame !== ownerFrame) throw new Error("Owner login required.");
      return operation(...args);
    });
  }

  ipcMain.handle("discord:status", launcherRequest(() => discord.status()));
  ipcMain.handle("discord:launch", launcherRequest(() => discord.launch()));
  ipcMain.handle("discord:install", launcherRequest((contents) => discord.install((progress) => {
    if (!contents.isDestroyed()) contents.send("discord:progress", progress);
  })));

  ipcMain.handle("app-update:get-state", () => appUpdateService.getState());
  ipcMain.handle("app-update:check", () => appUpdateService.checkForUpdates());
  ipcMain.handle("app-update:update", () => appUpdateService.updateApp());

  ipcMain.handle("check-for-updates", () => appUpdateService.checkForUpdates());

  ipcMain.handle("get-app-version", () => {
    return app.getVersion();
  });

  ipcMain.handle("get-system-idle-state", () => {
    return systemActivityService.getState();
  });

  ipcMain.handle("db-get-games", () => {
    return store.getGames();
  });

  ipcMain.handle("game-library:get-sorting", launcherRequest(() => store.getGameLibrarySorting()));
  ipcMain.handle("game-library:save-order", ownerRequest((ids) => store.saveGameLibraryOrder(ids)));
  ipcMain.handle("game-library:save-sort", launcherRequest((mode) => store.saveGameLibrarySort(mode)));

  ipcMain.handle("db-get-left4dead2-maps", () => {
    return store.getLeft4Dead2Maps();
  });

  ipcMain.handle("db-get-pc-specs", () => {
    return store.getPcSpecs();
  });

  ipcMain.handle("db-save-pc-spec", ownerRequest((pcSpec, originalPcIp) => {
    return store.savePcSpec(pcSpec, originalPcIp);
  }));

  ipcMain.handle("db-delete-pc-spec", ownerRequest((pcIp) => {
    return store.deletePcSpec(pcIp);
  }));

  ipcMain.handle("db-get-storage-info", ownerRequest(() => {
    return store.getStorageInfo();
  }));

  ipcMain.handle("game:pick-executable", ownerRequest(async () => {
    const session = loginAttempt;
    const selection = await dialog.showOpenDialog(getMainWindow(), {
      title: "Select Game Executable",
      properties: ["openFile"],
      filters: [{ name: "Windows Executables", extensions: ["exe"] }],
    });
    if (selection.canceled || session !== loginAttempt) return null;

    const [exePath] = selection.filePaths;
    if (selection.filePaths.length !== 1 || !path.isAbsolute(exePath) ||
        path.extname(exePath).toLowerCase() !== ".exe") {
      throw new Error("Select a Windows executable (.exe).");
    }

    const file = await stat(exePath).catch(() => null);
    if (session !== loginAttempt) return null;
    if (!file?.isFile()) throw new Error("The selected executable is missing or inaccessible.");
    return exePath;
  }));

  ipcMain.handle("db-add-game", ownerRequest((game) => {
    const newGame = store.addGame(game);
    return { id: newGame.id, ...newGame };
  }));

  ipcMain.handle("db-delete-game", ownerRequest((id) => {
    console.log("IPC db-delete-game:", id);
    trackingService.stopIfRunning(id);
    return store.deleteGame(id);
  }));

  ipcMain.handle("db-update-game", ownerRequest((id, updates) => {
    console.log("IPC db-update-game:", id, updates);
    return store.updateGame(id, updates);
  }));

  ipcMain.handle("db-verify-owner", launcherRequest(async (contents, frame, username, password) => {
    clearOwnerSession();
    const attempt = loginAttempt;
    if (!trackedOwnerWindows.has(contents)) {
      trackedOwnerWindows.add(contents);
      contents.on("did-start-navigation", (event, url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) {
          clearOwnerSession();
        }
      });
    }
    const valid = await store.verifyOwner(username, password);
    if (!valid || attempt !== loginAttempt || contents.isDestroyed() || contents.mainFrame !== frame || frame.url !== launcherUrl) return false;
    ownerFrame = frame;
    return true;
  }));

  ipcMain.handle("owner:logout", launcherRequest(clearOwnerSession));

  ipcMain.handle("owner:settings", ownerRequest(() => true));

  ipcMain.handle("db-change-password", ownerRequest((currentPass, newPass) => {
    return store.changePassword(currentPass, newPass);
  }));

  ipcMain.handle("db-get-gcash-number", () => {
    return store.getGcashNumber();
  });

  ipcMain.handle("db-update-gcash-number", ownerRequest((gcashNumber) => {
    return store.updateGcashNumber(gcashNumber);
  }));

  ipcMain.handle("db-get-server-url", ownerRequest(() => {
    return adminSocketService.getServerUrl(store);
  }));

  ipcMain.handle("db-save-server-url", ownerRequest((serverUrl) => {
    return adminSocketService.saveServerUrl(store, serverUrl);
  }));

  ipcMain.handle("db-delete-server-url", ownerRequest(() => {
    return adminSocketService.deleteServerUrl(store);
  }));

  ipcMain.handle("save-cover-image", ownerRequest((params) => {
    return store.saveCoverImage(params);
  }));

  ipcMain.on(
    "launch-game",
    async (event, gameId, launchMethod, appId, title) => {
      await launchService.launchGame(gameId, launchMethod, appId, title);
    },
  );

  ipcMain.on("launch-game-as-host", async (event, game) => {
    const savedGame = store.findGame(game?.gameId);
    if (!savedGame?.exePath) return;
    await launchService.launchGameAsHost({ ...game, exePath: savedGame.exePath, title: savedGame.title });
  });
  ipcMain.handle("launch-game-host-join", async (event, room) => {
    return await launchService.launchGameHostJoin(room);
  });

  ipcMain.on("stop-game", (event, gameId) => {
    trackingService.stopIfRunning(gameId);
  });

  ipcMain.handle("is-game-running", (event, gameId) => {
    return trackingService.isRunning(gameId);
  });

  ipcMain.handle("get-elapsed-time", (event, gameId) => {
    return trackingService.getElapsedTime(gameId);
  });

  ipcMain.handle("scan-for-games", ownerRequest(async () => {
    return detectionService.scanForInstalledGames();
  }));

  ipcMain.handle("check-game-updates", async () => {
    return await updateService.checkAllGames();
  });

  ipcMain.on("open-external", (event, url) => {
    if (allowedExternalUrls.has(url)) shell.openExternal(url);
  });

  ipcMain.handle("open-multiple-roblox-instances", async () => {
    const exePath = path.join(
      app.getAppPath(),
      "instance",
      "Multiple ROBLOX.exe",
    );
    const error = await shell.openPath(exePath);

    if (error) {
      throw new Error(error);
    }

    return { success: true };
  });

  ipcMain.on("window-minimize", () => {
    hideMainWindow();
  });
  ipcMain.on("window-maximize", () => {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on("window-close", () => {
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });

  ipcMain.handle("pc:restart", async () => {
    await execAsync("shutdown /r /t 0");
    return { success: true };
  });

  ipcMain.handle("pc:shutdown", async () => {
    await execAsync("shutdown /s /t 0");
    return { success: true };
  });

  // Room hosting handlers
  ipcMain.handle("create-room", async (event, payload) => {
    return hostService.createRoom(payload);
  });

  ipcMain.handle("get-rooms", async () => {
    return hostService.getRooms();
  });

  ipcMain.handle("close-room", async (event, roomId) => {
    return hostService.closeRoom(roomId);
  });
  ipcMain.on("show-popup-window", (_, data) => {
    popupWindowService.showPopup(data);
  });

  ipcMain.handle("cp:lock", ownerRequest(() => cpService.lockControlPanel()));
  ipcMain.handle("cp:unlock", ownerRequest(() => cpService.unlockControlPanel()));
  ipcMain.handle("cp:status", ownerRequest(() => cpService.getStatus()));
  ipcMain.handle("cp:open-control-panel", ownerRequest(() => cpService.openWindowsControlPanel()));
  ipcMain.handle("cp:drive-access", ownerRequest(manageDriveAccessPolicy));
  ipcMain.handle("cp:open-gpedit", ownerRequest(() => cpService.openLocalGroupPolicyEditor()));
}

module.exports = { registerIpcHandlers };
