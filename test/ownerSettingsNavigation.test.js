const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

if (process.versions.electron) {
  const { app, BrowserWindow, ipcMain, session } = require("electron");
  const root = path.resolve(process.env.JLJ_UI_TEST_CONTENT_ROOT || path.join(__dirname, ".."));
  const fixture = process.env.JLJ_UI_TEST_DIRECTORY;
  app.setAppPath(root);
  app.setPath("userData", fixture);
  app.disableHardwareAcceleration();

  app.whenReady().then(async () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] },
      (_details, callback) => callback({ cancel: true }));
    const { createGameStore } = require(path.join(root, "src/main/storage/gameStore"));
    const { OWNER_DEFAULTS } = require(path.join(root, "src/main/storage/defaultData"));
    const { createBrowserWindowOptions } = require(path.join(root, "src/main/config/windowConfig"));
    const { registerIpcHandlers } = require(path.join(root, "src/main/ipc/registerIpcHandlers"));
    const store = createGameStore(app, fixture);
    await store.init();
    const window = new BrowserWindow(createBrowserWindowOptions({ show: false }));
    let controlPanelReads = 0;
    registerIpcHandlers({
      ipcMain,
      store,
      getMainWindow: () => window,
      appUpdateService: { getState: () => ({}), checkForUpdates: () => ({}) },
      adminSocketService: { getServerUrl: () => null },
      hostService: { getRooms: () => [] },
      cpService: { getStatus: () => { controlPanelReads++; return { locked: false }; } },
    });
    await window.loadFile(path.join(root, "index.html"));
    const states = await window.webContents.executeJavaScript(`
      (async () => {
        const modal = document.getElementById("ownerSettingsModal");
        const nav = document.getElementById("ownerSettingsNav");
        const snapshot = () => ({
          labels: [...modal.querySelectorAll('[role="tab"]')].map(tab => tab.textContent.trim()),
          panels: [...modal.querySelectorAll('[role="tabpanel"]')].map(panel => panel.id),
          visible: [...modal.querySelectorAll('[role="tabpanel"]')].filter(panel =>
            getComputedStyle(panel).display !== "none").map(panel => panel.id),
          focused: document.activeElement.id,
        });
        await openOwnerSettings();
        const denied = modal.hidden;
        document.getElementById("loginUsername").value = ${JSON.stringify(OWNER_DEFAULTS.username)};
        document.getElementById("loginPassword").value = ${JSON.stringify(OWNER_DEFAULTS.password)};
        await login();
        nav.click();
        for (let attempt = 0; modal.hidden && attempt < 100; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        if (modal.hidden) throw new Error("Settings did not open");
        const initial = snapshot();
        document.getElementById("settings-tab-control").click();
        const control = snapshot();
        document.getElementById("settings-tab-control").dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
        const policy = snapshot();
        document.getElementById("settings-tab-policy").dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
        return { denied, initial, control, policy, wrapped: snapshot() };
      })()
    `);
    const labels = ["General", "Control Panel", "Local Group Policy"];
    const panels = ["settings-general", "settings-control", "settings-policy"];
    assert.equal(states.denied, true);
    assert.deepEqual(states.initial.labels, labels);
    assert.deepEqual(states.initial.panels, panels);
    assert.deepEqual(states.initial.visible, [panels[0]]);
    assert.deepEqual(states.control.visible, [panels[1]]);
    assert.deepEqual(states.policy.visible, [panels[2]]);
    assert.equal(states.policy.focused, "settings-tab-policy");
    assert.deepEqual(states.wrapped.visible, [panels[0]]);
    assert.equal(controlPanelReads, 1);
    console.log("Verified Settings tabs in Electron:", labels.join(", "));
    app.exit(0);
  }).catch((error) => {
    console.error(error);
    app.exit(1);
  });
} else {
  const test = require("node:test");
  const { execFileSync } = require("node:child_process");

  test("the running Settings window exposes only the three remaining tabs", {
    skip: process.platform !== "win32",
  }, (t) => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "jlj-settings-ui-"));
    t.after(() => fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 3 }));
    const env = { ...process.env, JLJ_UI_TEST_DIRECTORY: fixture };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
      const output = execFileSync(require("electron"), ["--no-sandbox", __filename], {
        env, timeout: 20000, windowsHide: true, encoding: "utf8",
      });
      assert.match(output, /Verified Settings tabs in Electron/);
    } catch (error) {
      if (error.stderr) t.diagnostic(error.stderr);
      throw error;
    }
  });
}
