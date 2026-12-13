const librarySortModes = new Set(["custom", "name-asc", "name-desc", "newest", "oldest"]);
const libraryNameCollator = new Intl.Collator(undefined, { sensitivity: "base" });
let librarySortMode = "custom";
let customGameOrder = [];
let savingGameOrder = false;

async function loadGameLibrarySorting() {
  const select = $("gameLibrarySort");
  try {
    const sorting = await window.electronAPI?.getGameLibrarySorting?.();
    customGameOrder = sorting?.order ?? [];
    if (librarySortModes.has(sorting?.mode)) librarySortMode = sorting.mode;
  } catch (error) {
    console.error("Failed to load game library sorting:", error);
    showToast("Could not load the saved library sorting.", "error");
  } finally {
    select.value = librarySortMode;
    select.disabled = false;
  }
}

function sortLibraryGames(games, mode = librarySortMode) {
  const ordered = [...games];
  if (mode === "custom") {
    const rank = new Map(customGameOrder.map((id, index) => [id, index]));
    return ordered.sort((a, b) =>
      (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1) || b.id - a.id);
  }
  if (mode === "newest" || mode === "oldest") {
    return ordered.sort((a, b) => mode === "newest" ? b.id - a.id : a.id - b.id);
  }
  const direction = mode === "name-desc" ? -1 : 1;
  return ordered.sort((a, b) =>
    direction * libraryNameCollator.compare(a.title, b.title) || a.id - b.id);
}

function canDragLibraryGames(count) {
  return State.isOwnerLoggedIn && librarySortMode === "custom" && count > 1;
}

async function moveLibraryGame(visibleIds, sourceId, targetId, after) {
  if (savingGameOrder || !canDragLibraryGames(visibleIds.length) || sourceId === targetId) return;

  const movedIds = visibleIds.filter((id) => id !== sourceId);
  const targetIndex = movedIds.indexOf(targetId);
  if (targetIndex < 0 || movedIds.length === visibleIds.length) return;
  movedIds.splice(targetIndex + Number(after), 0, sourceId);
  if (movedIds.every((id, index) => id === visibleIds[index])) return;

  // Keep hidden games in their existing slots when a search or filter is active.
  const visibleSet = new Set(visibleIds);
  const replacements = movedIds.values();
  const previousOrder = customGameOrder;
  customGameOrder = sortLibraryGames(State.allGames, "custom").map(({ id }) =>
    visibleSet.has(id) ? replacements.next().value : id);
  savingGameOrder = true;
  applyFilters();
  try {
    await window.electronAPI.saveGameLibraryOrder(customGameOrder);
  } catch (error) {
    customGameOrder = previousOrder;
    applyFilters();
    console.error("Failed to save game order:", error);
    showToast("Could not save the game order.", "error");
  } finally {
    savingGameOrder = false;
  }
}

function bindGameLibrarySorting() {
  const select = $("gameLibrarySort");
  const grid = $("gamesGrid");
  select.addEventListener("change", async () => {
    if (!librarySortModes.has(select.value)) return;
    librarySortMode = select.value;
    applyFilters();
    try {
      await window.electronAPI.saveGameLibrarySort(librarySortMode);
    } catch (error) {
      console.error("Failed to save game library sort:", error);
      showToast("Could not save the library sort preference.", "error");
    }
  });

  let drag;
  let suppressClick = false;
  function markDrop(target, after) {
    if (drag.target === target && drag.after === after) return;
    drag.target?.removeAttribute("data-drop-position");
    drag.target = target;
    drag.after = after;
    if (target) target.dataset.dropPosition = after ? "after" : "before";
  }

  function clearDrag() {
    if (!drag) return;
    markDrop(null, false);
    drag.source.classList.remove("game-dragging");
    drag = null;
  }

  window.addEventListener("pointerdown", (event) => {
    if (event.isPrimary) suppressClick = false;
  }, true);
  grid.addEventListener("pointerdown", (event) => {
    const handle = event.target.closest(".game-drag-handle");
    const source = event.target.closest(".game-card");
    if (drag || savingGameOrder || !canDragLibraryGames(grid.childElementCount) ||
        !event.isPrimary || event.button !== 0 ||
        !source?.querySelector(".game-drag-handle") ||
        (!handle && (event.pointerType !== "mouse" || event.target.closest("button, a")))) return;
    drag = { source, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  });
  grid.addEventListener("dragstart", (event) => {
    if (drag) event.preventDefault();
  });
  window.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!grid.contains(drag.source)) {
      clearDrag();
      return;
    }
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      drag.active = true;
      suppressClick = true;
      drag.source.classList.add("game-dragging");
    }
    if (event.cancelable) event.preventDefault();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(".game-card");
    if (!target || target === drag.source || !grid.contains(target)) {
      markDrop(null, false);
      return;
    }
    const rect = target.getBoundingClientRect();
    markDrop(target, event.clientX > rect.left + rect.width / 2);
  }, { passive: false });
  window.addEventListener("pointerup", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { source, target, after } = drag;
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    clearDrag();
    if (!target?.contains(hit) || !grid.contains(source) || !grid.contains(target)) return;
    const ids = Array.from(grid.querySelectorAll(".game-card"), (card) => Number(card.dataset.gameId));
    void moveLibraryGame(ids, Number(source.dataset.gameId), Number(target.dataset.gameId), after);
  });
  window.addEventListener("pointercancel", (event) => {
    if (event.pointerId === drag?.pointerId) clearDrag();
  });
  window.addEventListener("blur", clearDrag);
  window.addEventListener("click", (event) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
