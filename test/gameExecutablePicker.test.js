const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { createGameStore } = require("../src/main/storage/gameStore");

const root = path.resolve(__dirname, "..");

test("Add and Edit use Browse to set the executable and preserve it on cancellation", async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "jlj-game-picker-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const app = { getPath: () => userData };
  const store = createGameStore(app, userData);
  await store.init();

  const initialPath = path.join(userData, "Game.exe");
  const replacementPath = path.join(userData, "Updated Game.exe");
  fs.writeFileSync(initialPath, "");
  fs.writeFileSync(replacementPath, "");
  let pickedPath = initialPath;
  const fields = new Map();
  const field = (id) => {
    if (!fields.has(id)) {
      const listeners = new Map();
      fields.set(id, {
        value: "", files: [], style: {},
        classList: new Set(),
        addEventListener: (name, callback) => listeners.set(name, callback),
        click: () => listeners.get("click")(),
      });
    }
    return fields.get(id);
  };
  field("addGameModal").classList.contains = field("addGameModal").classList.has;
  field("addGameModal").classList.remove = field("addGameModal").classList.delete;

  const context = vm.createContext({
    $: field,
    State: { isOwnerLoggedIn: true, allGames: [] },
    showToast: (message, level) => assert.equal(level, "success", message),
    renderGames() {},
    window: { electronAPI: {
      pickGameExecutable: async () => pickedPath,
      addGame: store.addGame,
      updateGame: store.updateGame,
      getGames: store.getGames,
    } },
  });
  for (const script of ["library.js", "librarySorting.js", "crudControls.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, "src/renderer/features", script), "utf8"), context);
  }
  vm.runInContext("bindCrudControls(); openAddGameModal();", context);

  field("gameTitle").value = "Picker Test Game";
  field("gameGenre").value = "Action";
  await field("browseGameExecutableButton").click();
  assert.equal(field("gameExeManual").value, initialPath);
  await field("addGameButton").click();
  const game = store.getGames().find(({ title }) => title === "Picker Test Game");
  assert.equal(game.exePath, initialPath);

  context.gameId = game.id;
  vm.runInContext("openEditGameModal(gameId);", context);
  pickedPath = null;
  await field("browseGameExecutableButton").click();
  assert.equal(field("gameExeManual").value, initialPath);
  pickedPath = replacementPath;
  await field("browseGameExecutableButton").click();
  await field("addGameButton").click();

  const reopenedStore = createGameStore(app, userData);
  await reopenedStore.init();
  assert.equal(reopenedStore.findGame(game.id).exePath, replacementPath);

  const launchFile = path.join(root, "src/main/services/gameLaunchService.js");
  const launchModule = { exports: {} };
  const requireFromLaunch = createRequire(launchFile);
  const opened = [];
  vm.runInNewContext(fs.readFileSync(launchFile, "utf8"), {
    module: launchModule,
    require: (id) => id === "electron"
      ? { shell: { openPath: async (file) => { opened.push(file); return ""; } } }
      : requireFromLaunch(id),
  }, { filename: launchFile });
  const launch = launchModule.exports.createGameLaunchService({
    store: reopenedStore,
    hideMainWindow() {},
    trackingService: { startProcessMonitor() {} },
  });
  await launch.launchGame(game.id);
  assert.deepEqual(opened, [replacementPath]);
});
