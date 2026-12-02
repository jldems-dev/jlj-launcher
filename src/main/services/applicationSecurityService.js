const os = require("node:os");
const path = require("node:path");
const { runWindowsPolicy } = require("./windowsPolicyRunner");

function validateRequest(action, options) {
  if (action === "audit") {
    const keys = ["execution", "msi", "portable", "games", "startup"];
    if (!options || Object.keys(options).length !== keys.length ||
        keys.some((key) => typeof options[key] !== "boolean") ||
        !(options.execution || options.portable || options.msi)) {
      throw new Error("Choose at least one application restriction.");
    }
    return Object.fromEntries(keys.map((key) => [key, options[key]]));
  }
  if (action === "approve" || action === "remove") {
    const file = options?.path;
    if (typeof file !== "string" || file.length > 1024 ||
        Object.keys(options).some((key) => key !== "path" && !(action === "approve" && key === "game")) ||
        (options.game !== undefined && typeof options.game !== "boolean") ||
        !/^[a-z]:\\[^\x00-\x1f*?"<>|:]+\.(exe|msi|ps1|bat|cmd|vbs|js)$/i.test(file)) {
      throw new Error("Use an absolute local executable, MSI, or script path.");
    }
    return action === "approve" ? { path: file, game: options.game === true } : { path: file };
  }
  if (action === "status" && options?.elevate === true && Object.keys(options).length === 1) {
    return { elevate: true };
  }
  if (["status", "detect", "enable", "disable"].includes(action) && options === undefined) return {};
  throw new Error("Invalid application security request.");
}

function candidatePaths(files = []) {
  return files.filter((file) => typeof file === "string" && file.length <= 1024).slice(0, 150);
}

function createApplicationSecurity({
  platform = process.platform,
  runner = runWindowsPolicy,
  launcherPath,
  packaged = false,
  getCandidates = () => ({}),
  audit = () => {},
} = {}) {
  let pending = false;
  return {
    async run(action, options) {
      const request = validateRequest(action, options);
      if (platform !== "win32") return { state: "unsupported", detail: "AppLocker requires Windows." };
      if (pending) throw new Error("An Application Security operation is already running.");
      pending = true;
      try {
        let result;
        try {
          const candidates = action === "detect" ? await getCandidates() : null;
          result = await runner({
            scriptPath: path.join(__dirname, "applicationSecurity.ps1"),
            request: {
              action,
              ...request,
              launcherPath,
              packaged,
              gameCandidates: candidates ? candidatePaths(candidates.games) : undefined,
              applicationCandidates: candidates ? candidatePaths(candidates.applications) : undefined,
            },
            allowElevation: action !== "status" || request.elevate === true,
            timeout: 120_000,
          });
        } catch (error) {
          result = { state: "error", detail: String(error.message).split("\n")[0] };
        }
        const { elevationSid, machine, events = [], ...status } = result;
        const operations = status.state === "error" ? [...events, "enforcement error"] : events;
        try {
          for (const operation of operations) {
            audit({
              timestamp: new Date().toISOString(),
              machine: machine || os.hostname(),
              operation,
              result: operation === "enforcement error" ? "error" : "success",
              details: { action, path: request.path, state: status.state, message: status.detail },
            });
          }
        } catch (error) {
          status.auditError = "SQLite audit logging failed. " + error.message;
        }
        return status;
      } finally {
        pending = false;
      }
    },
  };
}

module.exports = { createApplicationSecurity, validateApplicationSecurityRequest: validateRequest };
