const applicationSecurityFields = {
  execution: "Execution", msi: "Msi", portable: "Portable", games: "Games", startup: "Startup",
};
const applicationSecurityModes = {
  disabled: "Disabled", audit: "Audit Mode", enforced: "Enforced", legacy: "Previous Chrome policy",
  error: "Unverified", unsupported: "Unavailable", needsElevation: "Administrator access required",
};
let applicationSecurityStatus;
let applicationSecurityBusy = false;

function securityElement(id) {
  return $("appSecurity" + id);
}

function renderSecurityApplications(id, applications, action) {
  const list = securityElement(id);
  list.replaceChildren();
  if (!applications.length) {
    const item = document.createElement("li");
    item.textContent = "No applications to display.";
    list.append(item);
    return;
  }
  for (const application of applications) {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = [application.path, application.publisher, application.signature,
      application.game ? "Game component" : ""].filter(Boolean).join(" · ");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.dataset.approvalAction = action;
    button.textContent = action === "approve" ? "Approve" : "Remove";
    button.addEventListener("click", () => changeApplicationSecurity(action, action === "approve"
      ? { path: application.path, game: Boolean(application.game) }
      : { path: application.path }));
    item.append(label, button);
    list.append(item);
  }
}

function renderApplicationSecurity(result, action) {
  applicationSecurityStatus = result;
  const labels = {
    Service: result.service || "Unknown",
    Policy: result.policy || "Unknown",
    Compatibility: [result.windows, result.compatibility].filter(Boolean).join(" · ") || "Unknown",
    Mode: applicationSecurityModes[result.state] || "Unknown",
    Sync: result.sync ? new Date(result.sync).toLocaleString() : "Never",
    Error: result.lastError || (result.state === "error" ? result.detail : "None recorded"),
    Rules: result.rules ?? "Unknown",
    Detail: [result.detail, result.serviceNotice, result.startupHealth, result.auditError,
      result.needsAudit ? "Start a fresh audit to apply the updated approvals." : ""].filter(Boolean).join(" "),
  };
  for (const [id, label] of Object.entries(labels)) securityElement(id).textContent = label;
  if (result.config && ["status", "audit", "enable"].includes(action)) {
    for (const [key, id] of Object.entries(applicationSecurityFields)) {
      securityElement(id).checked = Boolean(result.config[key]);
    }
  }
  if (result.approved) renderSecurityApplications("Approved", result.approved, "remove");
  if (result.detected) renderSecurityApplications("Detected", result.detected, "approve");
}

function updateApplicationSecurityButtons() {
  const status = applicationSecurityStatus;
  const state = status?.state;
  const editable = !applicationSecurityBusy && state !== "enforced" && state !== "unsupported" &&
    !(state === "error" && status?.managed);
  securityElement("Refresh").disabled = applicationSecurityBusy;
  securityElement("Detect").disabled = applicationSecurityBusy || state === "unsupported";
  securityElement("Audit").disabled = !editable || state === "legacy" ||
    !(securityElement("Execution").checked || securityElement("Portable").checked || securityElement("Msi").checked);
  securityElement("Enable").disabled = applicationSecurityBusy || state !== "audit" || status.needsAudit ||
    Object.entries(applicationSecurityFields).some(([key, id]) => securityElement(id).checked !== status.config?.[key]);
  securityElement("Disable").disabled = applicationSecurityBusy || !status?.managed;
  securityElement("Approve").disabled = !editable;
  securityElement("Path").disabled = !editable;
  securityElement("GameApproval").disabled = !editable;
  for (const id of Object.values(applicationSecurityFields)) securityElement(id).disabled = !editable;
  for (const id of ["Approved", "Detected"]) {
    for (const button of securityElement(id).querySelectorAll("[data-approval-action]")) button.disabled = !editable;
  }
}

async function changeApplicationSecurity(action, options) {
  if (applicationSecurityBusy || !State.isOwnerLoggedIn) return;
  applicationSecurityBusy = true;
  updateApplicationSecurityButtons();
  try {
    const result = await window.electronAPI.applicationSecurity(action, options);
    if (result.cancelled) return;
    renderApplicationSecurity(result, action);
    if (action === "approve" && result.state !== "error") {
      securityElement("Path").value = "";
      securityElement("GameApproval").checked = false;
    }
  } catch (error) {
    securityElement("Detail").textContent = error.message;
  } finally {
    applicationSecurityBusy = false;
    updateApplicationSecurityButtons();
  }
}

function refreshApplicationSecurity() {
  return changeApplicationSecurity("status");
}

function bindApplicationSecurity() {
  const handlers = {
    Refresh: () => changeApplicationSecurity("status", { elevate: true }),
    Audit: () => changeApplicationSecurity("audit", Object.fromEntries(
      Object.entries(applicationSecurityFields).map(([key, id]) => [key, securityElement(id).checked]),
    )),
    Enable: () => changeApplicationSecurity("enable"),
    Disable: () => changeApplicationSecurity("disable"),
    Detect: () => changeApplicationSecurity("detect"),
    Approve: () => changeApplicationSecurity("approve", {
      path: securityElement("Path").value.trim(),
      game: securityElement("GameApproval").checked,
    }),
  };
  for (const [id, handler] of Object.entries(handlers)) securityElement(id).addEventListener("click", handler);
  for (const id of Object.values(applicationSecurityFields)) {
    securityElement(id).addEventListener("change", updateApplicationSecurityButtons);
  }
  updateApplicationSecurityButtons();
}
