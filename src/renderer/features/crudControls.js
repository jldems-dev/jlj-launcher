// ============================================================
// CRUD CONTROLS BINDING
// ============================================================
function bindCrudControls() {
  const loginForm = $("loginForm");
  loginForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    login();
  });
  loginForm?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  });
  $("addGameButton")?.addEventListener("click", addGame);
  $("browseGameExecutableButton")?.addEventListener("click", browseGameExecutable);
  $("gameLaunchMethod")?.addEventListener("change", updateAppIdVisibility);
  $("confirmDeleteGameButton")?.addEventListener("click", delGame);
  $("cancelDeleteGameButton")?.addEventListener("click", closeDeleteModal);
}

