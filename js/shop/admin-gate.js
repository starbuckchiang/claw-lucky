// Controls visibility only. shop-physical still enforces admin access.
(function () {
  const MESSAGES = {
    signed_out: "請先以管理員帳號登入。",
    denied: "沒有管理權限。",
    error: "暫時無法確認管理權限，請重新整理後再試。"
  };

  async function checkAccess() {
    const client = window.supabaseClient;
    if (!client) return "error";
    try {
      const { data: auth, error: authError } = await client.auth.getSession();
      if (authError) return "error";
      const user = auth?.session?.user;
      if (!user || user.is_anonymous) return "signed_out";
      const { data, error } = await client.rpc("current_user_is_admin");
      if (error) return "error";
      return data === true ? "admin" : "denied";
    } catch (_error) {
      return "error";
    }
  }

  let latest = 0;

  async function apply() {
    const run = ++latest;
    const access = await checkAccess();
    if (run !== latest) return;

    document.querySelectorAll("[data-admin-only]").forEach((el) => {
      el.hidden = access !== "admin";
    });

    const gate = document.getElementById("adminGate");
    if (gate) {
      gate.hidden = access === "admin";
      document.getElementById("adminGateMessage").textContent = MESSAGES[access] || "";
      document.getElementById("adminGateLogin").hidden = access !== "signed_out";
    }

    document.dispatchEvent(new CustomEvent("admin-access", { detail: access }));
  }

  document.addEventListener("DOMContentLoaded", () => {
    apply();
    window.supabaseClient?.auth?.onAuthStateChange?.((event) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT") return;
      // Supabase calls must run outside this callback.
      setTimeout(apply, 0);
    });
  });
})();
