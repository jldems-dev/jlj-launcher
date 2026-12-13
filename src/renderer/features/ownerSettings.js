const PC_SPEC_FIELD_IDS = {
  pcIp: "pcIp",
  pcName: "pcNameInput",
  windowsVersion: "pcWindowsVersion",
  ram: "pcRam",
  ramUsage: "pcRamUsage",
  cpu: "pcCpu",
  gpu: "pcGpu",
  vram: "pcVram",
  networkSpeed: "pcNetworkSpeed",
  storage: "pcStorage",
  motherboard: "pcMotherboard",
  monitor: "pcMonitor",
  notes: "pcNotes",
};

let cachedPcSpecs = [];

function bindOwnerSettings() {
  const modal = $("ownerSettingsModal");
  if (modal.dataset.settingsBound) return;
  modal.dataset.settingsBound = "true";
  const tabs = [...document.querySelectorAll(".settings-tabs [role=tab]")];
  function select(tab) {
    if (!State.isOwnerLoggedIn || $("ownerSettingsModal").hidden) return;
    tabs.forEach((item) => {
      const selected = item === tab;
      item.setAttribute("aria-selected", selected);
      item.tabIndex = selected ? 0 : -1;
      $(item.getAttribute("aria-controls")).hidden = !selected;
    });
    if (tab.id === "settings-tab-control") checkCpStatus();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (event) => {
      const target = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      tabs[target].focus();
      select(tabs[target]);
    });
  });
  bindDriveAccessPolicy();
  $("savePcSpecButton")?.addEventListener("click", savePcSpecFromSettings);
  $("clearPcSpecButton")?.addEventListener("click", clearPcSpecForm);
  $("saveServerUrlButton")?.addEventListener("click", saveServerUrlFromSettings);
  $("deleteServerUrlButton")?.addEventListener("click", deleteServerUrlFromSettings);
  $("ownerSettingsModal")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeOwnerSettings();
  });
}

function normalizeServerUrlInput(value) {
  const rawValue = String(value || "").trim();
  if (!rawValue) throw new Error("Server URL is required");

  let parsed;
  try {
    parsed = new URL(rawValue);
  } catch {
    throw new Error("Enter a valid server URL");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Server URL must start with http:// or https://");
  }

  if (!parsed.hostname) {
    throw new Error("Server URL must include a hostname");
  }

  parsed.hash = "";
  parsed.search = "";
  return parsed.toString().replace(/\/$/, "");
}

async function loadServerUrlSetting() {
  const input = $("serverUrlInput");
  const status = $("serverUrlStatus");

  try {
    const serverUrl = window.electronAPI?.getServerUrl
      ? await window.electronAPI.getServerUrl()
      : "";

    if (input) input.value = serverUrl || "";
    if (status) status.textContent = serverUrl ? `Current server: ${serverUrl}` : "No server URL saved.";
    return serverUrl;
  } catch (error) {
    console.error("Failed to load server URL:", error);
    if (status) status.textContent = "Failed to load server URL.";
    return "";
  }
}

async function loadOwnerSettingsDisplay() {
  try {
    const gcashNumber = window.electronAPI?.getGcashNumber
      ? await window.electronAPI.getGcashNumber()
      : "";

    renderGcashNumber(gcashNumber);
    return gcashNumber;
  } catch (error) {
    console.error("Failed to load GCash number:", error);
    renderGcashNumber("");
    return "";
  }
}

function renderGcashNumber(gcashNumber) {
  const panel = $("sidebarGcash");
  const numberEl = $("sidebarGcashNumber");
  if (!panel || !numberEl) return;

  const value = String(gcashNumber || "").trim();
  numberEl.textContent = value;
  panel.style.display = value ? "flex" : "none";
}

async function loadPcSpecsDisplay() {
  try {
    if (!window.electronAPI?.getPcSpecs) {
      throw new Error("PC specs API is unavailable");
    }

    cachedPcSpecs = await window.electronAPI.getPcSpecs();
    renderPcInfoPage(cachedPcSpecs);
    renderPcSpecList(cachedPcSpecs);
    return cachedPcSpecs;
  } catch (error) {
    console.error("Failed to load PC specs:", error);
    cachedPcSpecs = [];
    renderPcInfoPage([]);
    renderPcSpecList([]);
    return [];
  }
}

function renderPcInfoPage(pcSpecs) {
  const container = $("pcInfoList");
  if (!container) return;

  if (!pcSpecs.length) {
    container.innerHTML = '<div class="pc-info-empty">No PC information configured.</div>';
    return;
  }

  container.innerHTML = pcSpecs.map(renderPcInfoCard).join("");
}

function renderPcInfoCard(pc) {
  const pcName = escapeHtml(pc.pcName || pc.pcIp || "Unnamed PC");
  const windowsVersion = escapeHtml(pc.windowsVersion || "Windows version not set");
  const ramExtra = pc.ramUsage ? `(Used: ${pc.ramUsage})` : "";
  const vramExtra = pc.vram ? `(VRAM: ${pc.vram})` : "";
  const networkSpeed = pc.networkSpeed || "Not set";
  const details = [
    pc.storage ? `Storage: ${pc.storage}` : "",
    pc.motherboard ? `Motherboard: ${pc.motherboard}` : "",
    pc.monitor ? `Monitor: ${pc.monitor}` : "",
    pc.notes || "",
  ].filter(Boolean);

  return `
    <div class="pc-info-card" data-pc-ip="${escapeHtml(pc.pcIp)}">
      <div class="page-pcname">
        <div>${pcName}</div>
        <div class="page-windows">${windowsVersion}</div>
        <div class="page-pc-ip">${escapeHtml(pc.pcIp)}</div>
      </div>
      <div class="pc-specs">
        ${renderSpecItem("assets/icons/hard-drive.svg", "RAM", pc.ram || "Not set", ramExtra)}
        ${renderSpecItem("assets/icons/cpu.svg", "CPU", pc.cpu || "Not set", "")}
        ${renderSpecItem("assets/icons/image.svg", "GPU", pc.gpu || "Not set", vramExtra)}
        ${renderSpecItem("assets/icons/wifi.svg", "Network", networkSpeed, "")}
        ${details.length ? renderSpecItem("assets/icons/database.svg", "Details", details.join(" | "), "") : ""}
      </div>
    </div>
  `;
}

function renderSpecItem(icon, label, value, extra) {
  return `
    <div class="spec-item">
      <div class="spec-label">
        <img src="${icon}" alt="">
        <span>${label}: <span class="spec-value">${escapeHtml(value)}</span></span>
      </div>
      <span class="spec-extra">${extra ? escapeHtml(extra) : ""}</span>
    </div>
  `;
}

function renderPcSpecList(pcSpecs) {
  const list = $("pcSpecList");
  if (!list) return;

  if (!pcSpecs.length) {
    list.innerHTML = '<div class="pc-spec-list-empty">No saved PCs yet.</div>';
    return;
  }

  list.innerHTML = pcSpecs
    .map(
      (pc) => `
        <div class="pc-spec-row">
          <div class="pc-spec-row-main">
            <div class="pc-spec-row-title">${escapeHtml(pc.pcName || pc.pcIp)}</div>
            <div class="pc-spec-row-meta">${escapeHtml(pc.pcIp)}${pc.windowsVersion ? ` | ${escapeHtml(pc.windowsVersion)}` : ""}</div>
          </div>
          <div class="pc-spec-row-actions">
            <button class="btn pc-row-btn" type="button" onclick="editPcSpec('${escapeJsArg(pc.pcIp)}')">Edit</button>
            <button class="btn btn-danger pc-row-btn" type="button" onclick="deletePcSpecFromSettings('${escapeJsArg(pc.pcIp)}')">Delete</button>
          </div>
        </div>
      `,
    )
    .join("");
}

async function openOwnerSettings() {
  if (!State.isOwnerLoggedIn) {
    showToast("Owner login required", "error");
    return;
  }

  try {
    if (!(await window.electronAPI.authorizeOwnerSettings())) return;
  } catch {
    closeOwnerSettings();
    showToast("Owner login required", "error");
    return;
  }
  if (!State.isOwnerLoggedIn) return;
  const modal = $("ownerSettingsModal");
  modal.hidden = false;
  modal.classList.add("active");
  loadServerUrlSetting();
  loadPcSpecsDisplay();
  const tab = document.querySelector(".settings-tabs [aria-selected=true]");
  tab?.focus();
  if (tab?.id === "settings-tab-control") checkCpStatus();
}

function closeOwnerSettings() {
  const modal = $("ownerSettingsModal");
  modal.classList.remove("active");
  modal.hidden = true;
}

function getPcSpecFormData() {
  return Object.fromEntries(
    Object.entries(PC_SPEC_FIELD_IDS).map(([field, id]) => [
      field,
      $(id)?.value.trim() || "",
    ]),
  );
}

function setPcSpecFormData(pcSpec = {}) {
  Object.entries(PC_SPEC_FIELD_IDS).forEach(([field, id]) => {
    const input = $(id);
    if (input) input.value = pcSpec[field] || "";
  });
  const originalIp = $("pcOriginalIp");
  if (originalIp) originalIp.value = pcSpec.pcIp || "";
}

function clearPcSpecForm() {
  setPcSpecFormData({});
  $("pcIp")?.focus();
}

function editPcSpec(pcIp) {
  const pcSpec = cachedPcSpecs.find((pc) => pc.pcIp === pcIp);
  if (!pcSpec) return;

  setPcSpecFormData(pcSpec);
  $("pcNameInput")?.focus();
}

async function savePcSpecFromSettings() {
  if (!State.isOwnerLoggedIn) {
    showToast("Owner login required", "error");
    closeOwnerSettings();
    return;
  }

  const pcSpec = getPcSpecFormData();
  const originalPcIp = $("pcOriginalIp")?.value.trim() || "";

  if (!pcSpec.pcIp) {
    showToast("PC IP is required", "info");
    $("pcIp")?.focus();
    return;
  }

  try {
    if (!window.electronAPI?.savePcSpec) {
      throw new Error("PC specs API is unavailable");
    }

    await window.electronAPI.savePcSpec(pcSpec, originalPcIp);
    clearPcSpecForm();
    await loadPcSpecsDisplay();
    showToast("PC information saved", "success");
  } catch (error) {
    console.error("Failed to save PC specs:", error);
    showToast("Failed to save PC information", "error");
  }
}

async function saveServerUrlFromSettings() {
  if (!State.isOwnerLoggedIn) {
    showToast("Owner login required", "error");
    closeOwnerSettings();
    return;
  }

  let serverUrl;
  try {
    serverUrl = normalizeServerUrlInput($("serverUrlInput")?.value || "");
  } catch (error) {
    showToast(error.message, "info");
    $("serverUrlInput")?.focus();
    return;
  }

  try {
    if (!window.electronAPI?.saveServerUrl) {
      throw new Error("Server URL API is unavailable");
    }

    const savedServerUrl = await window.electronAPI.saveServerUrl(serverUrl);
    if ($("serverUrlInput")) $("serverUrlInput").value = savedServerUrl;
    if ($("serverUrlStatus")) $("serverUrlStatus").textContent = `Current server: ${savedServerUrl}`;
    showToast("Server URL saved", "success");
  } catch (error) {
    console.error("Failed to save server URL:", error);
    showToast(error.message || "Failed to save server URL", "error");
  }
}

async function deleteServerUrlFromSettings() {
  if (!State.isOwnerLoggedIn) {
    showToast("Owner login required", "error");
    closeOwnerSettings();
    return;
  }

  try {
    if (!window.electronAPI?.deleteServerUrl) {
      throw new Error("Server URL API is unavailable");
    }

    await window.electronAPI.deleteServerUrl();
    if ($("serverUrlInput")) $("serverUrlInput").value = "";
    if ($("serverUrlStatus")) $("serverUrlStatus").textContent = "No server URL saved.";
    showToast("Server URL deleted", "success");
  } catch (error) {
    console.error("Failed to delete server URL:", error);
    showToast("Failed to delete server URL", "error");
  }
}

async function deletePcSpecFromSettings(pcIp) {
  if (!pcIp) return;

  try {
    if (!window.electronAPI?.deletePcSpec) {
      throw new Error("PC specs API is unavailable");
    }

    await window.electronAPI.deletePcSpec(pcIp);
    if ($("pcOriginalIp")?.value === pcIp) clearPcSpecForm();
    await loadPcSpecsDisplay();
    showToast("PC information deleted", "success");
  } catch (error) {
    console.error("Failed to delete PC specs:", error);
    showToast("Failed to delete PC information", "error");
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeJsArg(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
