const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const detectionService = require('../src/main/services/gameDetectionService');

function robloxFixture(t) {
    const localAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'jlj-roblox-'));
    const previousLocalAppData = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = localAppData;
    t.after(() => {
        if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = previousLocalAppData;
        fs.rmSync(localAppData, { recursive: true, force: true });
    });

    const versionsDir = path.join(localAppData, 'Roblox', 'Versions');
    return function install(name, modified, player = 'file') {
        const versionDir = path.join(versionsDir, name);
        const exePath = path.join(versionDir, 'RobloxPlayerBeta.exe');
        fs.mkdirSync(versionDir, { recursive: true });
        if (player === 'file') fs.writeFileSync(exePath, '');
        if (player === 'directory') fs.mkdirSync(exePath);
        const date = new Date(modified);
        fs.utimesSync(versionDir, date, date);
        return exePath;
    };
}

test('Roblox discovery uses version directory modification dates', async (t) => {
    const install = robloxFixture(t);
    install('version-zzz', '2025-01-01');
    const newest = install('version-aaa', '2025-03-01');
    install('version-mmm', '2025-02-01');

    assert.equal(await detectionService.findRobloxExe(), newest);
    assert.equal(await detectionService.findGameExe('roblox'), newest);
});

test('Roblox discovery skips newer incomplete folders and invalid candidates', async (t) => {
    const install = robloxFixture(t);
    const valid = install('version-valid', '2025-01-01');
    install('version-missing-player', '2025-04-01', 'missing');
    install('version-player-is-directory', '2025-03-01', 'directory');
    install('unrelated', '2025-02-01');
    install('version-', '2025-02-01');

    assert.equal(await detectionService.findRobloxExe(), valid);
});

test('Roblox discovery breaks equal modification dates consistently by folder name', async (t) => {
    const install = robloxFixture(t);
    const expected = install('version-zzz', '2025-01-01');
    install('version-aaa', '2025-01-01');

    assert.equal(await detectionService.findRobloxExe(), expected);
});

test('Roblox discovery handles a missing Versions directory', async (t) => {
    robloxFixture(t);
    assert.equal(await detectionService.findRobloxExe(), null);
});

test('Roblox discovery continues when an individual version cannot be read', async (t) => {
    const install = robloxFixture(t);
    const valid = install('version-valid', '2025-01-01');
    const inaccessible = install('version-inaccessible', '2025-02-01');
    const stat = fs.promises.stat;
    t.mock.method(fs.promises, 'stat', async (filename, ...args) => {
        if (filename === path.dirname(inaccessible)) {
            throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        }
        return stat(filename, ...args);
    });
    const log = t.mock.method(console, 'error', () => {});

    assert.equal(await detectionService.findRobloxExe(), valid);
    assert.equal(log.mock.callCount(), 1);
});

function loadWithElectron(relativePath, electron, modules = {}) {
    const filename = require.resolve(relativePath);
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module,
        console,
        require: (id) => id === 'electron' ? electron : modules[id] ?? localRequire(id),
    }, { filename });
    return module.exports;
}

test('Roblox launch reports when no valid player is installed', async (t) => {
    const install = robloxFixture(t);
    install('version-incomplete', '2025-01-01', 'missing');
    const launches = [];
    const { createGameLaunchService } = loadWithElectron('../src/main/services/gameLaunchService', {
        shell: {
            openPath: (...args) => launches.push(args),
            openExternal: (...args) => launches.push(args),
        },
    });
    const service = createGameLaunchService({ detectionService });

    assert.equal(await detectionService.findRobloxExe(), null);
    await assert.rejects(service.launchRoblox('roblox'), /install or update Roblox/i);
    await assert.rejects(service.launchAutoDetect({ title: 'Roblox' }, 'roblox'), /install or update Roblox/i);
    assert.deepEqual(launches, []);
});

test('Roblox launches the newest player with the original shell arguments alongside Multiple Roblox', async (t) => {
    const install = robloxFixture(t);
    const older = install('version-aaa', '2025-01-01');
    const newest = install('version-zzz', '2025-02-01');
    const launches = [];
    const monitors = [];
    const root = path.resolve(__dirname, '..');
    const electron = {
        app: { getAppPath: () => root },
        shell: { openPath: async (...args) => { launches.push(args); return ''; } },
    };
    const { registerIpcHandlers } = loadWithElectron('../src/main/ipc/registerIpcHandlers', electron, {
        '../services/discordService': { createDiscordService: () => ({}) },
        '../services/systemActivityService': {},
        '../services/driveAccessPolicyService': {},
    });
    const handlers = new Map();
    registerIpcHandlers({ ipcMain: { handle: (name, callback) => handlers.set(name, callback), on() {} } });
    const multipleRoblox = await handlers.get('open-multiple-roblox-instances')();
    assert.equal(multipleRoblox.success, true);

    const { createGameLaunchService } = loadWithElectron('../src/main/services/gameLaunchService', electron);
    const game = { title: 'Roblox', detectedExePath: older };
    const service = createGameLaunchService({
        detectionService,
        store: { findGame: () => game, save() {} },
        trackingService: { startProcessMonitor: (...args) => monitors.push(args) },
    });
    await service.launchRoblox('roblox');
    await service.launchAutoDetect(game, 'roblox');

    assert.deepEqual(launches, [
        [path.join(root, 'instance', 'Multiple ROBLOX.exe')],
        [newest],
        [newest],
    ]);
    assert.equal(game.detectedExePath, newest);
    assert.deepEqual(monitors, [
        ['roblox', 'RobloxPlayerBeta.exe', newest],
        ['roblox', 'RobloxPlayerBeta.exe', newest],
    ]);
});
