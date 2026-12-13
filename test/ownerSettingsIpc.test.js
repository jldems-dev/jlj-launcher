const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { EventEmitter } = require("node:events");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const vm = require("node:vm");

test("settings IPC uses frame-bound Owner authentication without Windows elevation", async (t) => {
  const root = path.resolve(__dirname, "..");
  const file = path.join(root, "src/main/ipc/registerIpcHandlers.js");
  const module = { exports: {} };
  const dispatched = [];
  const openDialogs = [];
  let selectExecutable;
  vm.runInNewContext(readFileSync(file, "utf8"), {
    module, process: { platform: "win32" },
    require(id) {
      if (id === "electron") return {
        app: { getAppPath: () => root }, shell: {},
        dialog: {
          showOpenDialog: (_window, options) => {
            openDialogs.push(options);
            return selectExecutable();
          },
        },
      };
      if (id.endsWith("/systemActivityService")) return {};
      if (id.endsWith("/discordService")) return { createDiscordService: () => ({}) };
      if (id.endsWith("/driveAccessPolicyService")) return { manageDriveAccessPolicy: () => dispatched.push("drive") };
      return require(id);
    },
  }, { filename: file });
  const handlers = new Map();
  const contents = new EventEmitter();
  contents.mainFrame = { url: pathToFileURL(path.join(root, "index.html")).href };
  contents.isDestroyed = () => false;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  let validPassword = true;
  module.exports.registerIpcHandlers({
    ipcMain: { handle: (name, callback) => handlers.set(name, callback), on() {} },
    store: { verifyOwner: async () => validPassword, getGames: () => ["fixture"] },
    getMainWindow: () => ({ webContents: contents }),
    cpService: { isAdmin: async () => { throw new Error("Owner sign-in must not check Windows elevation"); } },
  });
  const invoke = (name, ...args) => handlers.get(name)(event, ...args);
  const privileged = [
    "owner:settings", "cp:drive-access",
    "cp:open-control-panel", "cp:open-gpedit", "db-save-server-url", "db-delete-server-url",
    "db-save-pc-spec", "db-delete-pc-spec", "db-change-password", "db-update-gcash-number", "db-add-game",
    "game:pick-executable", "game-library:save-order",
  ];
  for (const channel of privileged) assert.throws(() => invoke(channel), /Owner login required/);
  assert.deepEqual(invoke("db-get-games"), ["fixture"]);
  validPassword = false;
  assert.equal(await invoke("db-verify-owner", "owner", "fixture"), false);
  assert.throws(() => invoke("owner:settings"), /Owner login required/);
  validPassword = true;
  assert.equal(await invoke("db-verify-owner", "owner", "fixture"), true);
  assert.equal(invoke("owner:settings"), true);
  invoke("cp:drive-access");
  assert.deepEqual(dispatched, ["drive"]);
  const fixtureDir = mkdtempSync(path.join(tmpdir(), "jlj-executable-"));
  t.after(() => rmSync(fixtureDir, { recursive: true, force: true }));
  const exePath = path.join(fixtureDir, "Game With Spaces.EXE");
  writeFileSync(exePath, "");
  selectExecutable = async () => ({ canceled: false, filePaths: [exePath] });
  assert.equal(await invoke("game:pick-executable"), exePath);
  assert.equal(openDialogs[0].title, "Select Game Executable");
  assert.deepEqual(Array.from(openDialogs[0].properties), ["openFile"]);
  assert.deepEqual(Array.from(openDialogs[0].filters[0].extensions), ["exe"]);
  selectExecutable = async () => ({ canceled: true, filePaths: [] });
  assert.equal(await invoke("game:pick-executable"), null);
  selectExecutable = async () => ({ canceled: false, filePaths: [path.join(fixtureDir, "game.txt")] });
  await assert.rejects(invoke("game:pick-executable"), /Select a Windows executable/);
  selectExecutable = async () => ({ canceled: false, filePaths: [path.join(fixtureDir, "missing.exe")] });
  await assert.rejects(invoke("game:pick-executable"), /missing or inaccessible/);
  assert.throws(() => handlers.get("owner:settings")({ ...event, senderFrame: { ...contents.mainFrame } }), /launcher window/);
  let finishSelection;
  selectExecutable = () => new Promise(resolve => { finishSelection = resolve; });
  const pendingSelection = invoke("game:pick-executable");
  invoke("owner:logout");
  finishSelection({ canceled: false, filePaths: [exePath] });
  assert.equal(await pendingSelection, null);
  assert.throws(() => invoke("owner:settings"), /Owner login required/);
  await invoke("db-verify-owner", "owner", "fixture");
  contents.emit("did-start-navigation", {}, contents.mainFrame.url, false, true);
  assert.throws(() => invoke("owner:settings"), /Owner login required/);
});
