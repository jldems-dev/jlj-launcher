const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createGameStore } = require("../src/main/storage/gameStore");

const script = fs.readFileSync(path.join(__dirname, "../src/renderer/features/librarySorting.js"), "utf8");

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener: (name, listener) => listeners.set(name, listener),
    dispatch: (name, event) => listeners.get(name)?.(event),
  };
}

function createLibrary(store, games = store.getGames()) {
  const displayed = [];
  const select = eventTarget();
  const window = { ...eventTarget(), electronAPI: store };
  const cards = games.map(({ id }) => {
    const classes = new Set();
    return {
      classes,
      dataset: { gameId: String(id) },
      classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
      closest(selector) { return selector === ".game-card" ? this : null; },
      querySelector: () => ({}),
      getBoundingClientRect: () => ({ left: 0, width: 100 }),
      removeAttribute() { delete this.dataset.dropPosition; },
      contains(node) { return node === this; },
    };
  });
  let hit;
  const grid = {
    ...eventTarget(),
    childElementCount: cards.length,
    contains: (node) => cards.includes(node),
    querySelectorAll: () => cards,
  };
  const context = vm.createContext({
    window,
    document: { elementFromPoint: () => hit },
    State: { isOwnerLoggedIn: true, allGames: games },
    $: (id) => id === "gameLibrarySort" ? select : grid,
    applyFilters: () => displayed.push(vm.runInContext("sortLibraryGames(State.allGames)", context)),
    showToast: (message) => assert.fail(message),
  });
  vm.runInContext(script, context);
  vm.runInContext("bindGameLibrarySorting()", context);
  return {
    context, window, grid, cards, select,
    load: () => vm.runInContext("loadGameLibrarySorting()", context),
    ids: () => Array.from(vm.runInContext("sortLibraryGames(State.allGames)", context), ({ id }) => id),
    displayedIds: () => Array.from(displayed.at(-1), ({ id }) => id),
    switchTo(mode) {
      select.value = mode;
      select.dispatch("change");
    },
    pointAt(card) { hit = card; },
  };
}

test("pointer drop saves custom order and suppresses the card click", async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "jlj-library-sort-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const app = { getPath: () => userData };
  const store = createGameStore(app, userData);
  await store.init();
  const a = store.addGame({ title: "Beta", exePath: "C:\Games\Beta.exe" });
  const b = store.addGame({ title: "alpha" });
  const c = store.addGame({ title: "Alpha" });
  const library = createLibrary(store);
  await library.load();
  assert.deepEqual(library.ids(), [c.id, b.id, a.id]);
  const [source, , target] = library.cards;
  const mouse = { isPrimary: true, pointerType: "mouse", pointerId: 1, button: 0 };
  library.grid.dispatch("pointerdown", { ...mouse, target: source, clientX: 0, clientY: 0 });
  library.pointAt(target);
  library.window.dispatch("pointermove", { ...mouse, clientX: 80, clientY: 20 });
  assert.equal(target.dataset.dropPosition, "after");
  assert(source.classes.has("game-dragging"));
  assert.deepEqual(store.getGameLibraryOrder(), []);
  library.window.dispatch("pointerup", { ...mouse, clientX: 80, clientY: 20 });
  assert.deepEqual(library.displayedIds(), [b.id, a.id, c.id]);
  assert.deepEqual(store.getGameLibraryOrder(), [b.id, a.id, c.id]);
  assert(!source.classes.has("game-dragging"));
  let stopped = false;
  library.window.dispatch("click", {
    detail: 1, preventDefault() {}, stopImmediatePropagation() { stopped = true; },
  });
  assert(stopped);
  await Promise.resolve();

  for (const [mode, ids] of [
    ["name-asc", [b.id, c.id, a.id]],
    ["name-desc", [a.id, b.id, c.id]],
    ["newest", [c.id, b.id, a.id]],
    ["oldest", [a.id, b.id, c.id]],
    ["custom", [b.id, a.id, c.id]],
  ]) {
    library.switchTo(mode);
    assert.deepEqual(library.displayedIds(), ids);
    assert.deepEqual(store.getGameLibraryOrder(), [b.id, a.id, c.id]);
  }
  library.switchTo("name-desc");
  library.grid.dispatch("pointerdown", { ...mouse, target: source, clientX: 0, clientY: 0 });
  library.window.dispatch("pointermove", { ...mouse, clientX: 80, clientY: 20 });
  assert(!source.classes.has("game-dragging"));
  assert.deepEqual(store.getGameLibraryOrder(), [b.id, a.id, c.id]);

  const reopened = createGameStore(app, userData);
  await reopened.init();
  const restarted = createLibrary(reopened);
  await restarted.load();
  assert.equal(restarted.select.value, "name-desc");
  assert.deepEqual(restarted.ids(), [a.id, b.id, c.id]);
  restarted.switchTo("custom");
  assert.deepEqual(restarted.ids(), [b.id, a.id, c.id]);
  assert.equal(reopened.findGame(a.id).exePath, a.exePath);

  reopened.deleteGame(c.id);
  const d = reopened.addGame({ title: "Gamma" });
  assert(d.id > c.id);
  reopened.updateGame(a.id, { title: "Zeta" });
  restarted.context.State.allGames = reopened.getGames();
  assert.deepEqual(restarted.ids(), [d.id, b.id, a.id]);
  assert.throws(() => reopened.saveGameLibraryOrder([a.id, a.id, d.id]), /library changed/);
});

test("filtered repositioning preserves hidden slots and is owner-only", async () => {
  const games = [4, 3, 2, 1].map((id) => ({ id, title: String(id) }));
  let saved;
  const library = createLibrary({
    getGameLibrarySorting: () => ({ order: [4, 3, 2, 1] }),
    saveGameLibraryOrder: (ids) => { saved = Array.from(ids); },
  }, games);
  await library.load();
  const move = () => vm.runInContext("moveLibraryGame([4, 2, 1], 4, 1, true)", library.context);
  library.context.State.isOwnerLoggedIn = false;
  await move();
  assert.equal(saved, undefined);
  library.context.State.isOwnerLoggedIn = true;
  await move();
  assert.deepEqual(saved, [2, 3, 1, 4]);
  assert.equal(vm.runInContext("canDragLibraryGames(0) || canDragLibraryGames(1)", library.context), false);
});

test("touch reorders from the handle and pointer cancellation discards the move", async () => {
  const games = [{ id: 2, title: "Two" }, { id: 1, title: "One" }];
  const orders = [];
  const library = createLibrary({
    getGameLibrarySorting: () => ({ order: [] }),
    saveGameLibraryOrder: (ids) => orders.push(Array.from(ids)),
  }, games);
  await library.load();
  const [source, target] = library.cards;
  const handle = {
    closest(selector) { return selector === ".game-drag-handle" ? this : source.closest(selector); },
  };
  const touch = { isPrimary: true, pointerType: "touch", pointerId: 7, button: 0 };
  const start = (node) => library.grid.dispatch("pointerdown", {
    ...touch, target: node, clientX: 0, clientY: 0,
  });
  const move = { ...touch, clientX: 80, clientY: 20 };
  library.pointAt(target);
  start(source);
  library.window.dispatch("pointermove", move);
  assert(!source.classes.has("game-dragging"));
  start(handle);
  library.window.dispatch("pointermove", move);
  assert(source.classes.has("game-dragging"));
  library.window.dispatch("pointercancel", touch);
  assert.equal(target.dataset.dropPosition, undefined);
  assert.deepEqual(orders, []);
  start(handle);
  library.window.dispatch("pointermove", move);
  library.window.dispatch("pointerup", move);
  assert.deepEqual(orders, [[1, 2]]);
});
