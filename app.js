const config = window.BESTLAUNDRY_CONFIG;
const supabaseClient = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY);

let currentAuthUser = null;
let owner = null;
let laundry = null;
let branches = [];
let employeesData = [];
let packages = [];
let allPackages = [];
let selectedPackageBranch = "";
let reportRows = [];
let selectedStatuses = [];
let customStatuses = [];
let editSelectedStatuses = [];
let editCustomStatuses = [];
let globalStatusCache = { add: [], edit: [] };
let toastTimer = null;
let realtimeChannel = null;
const refreshTimers = {};

function scheduleRefresh(key, fn, delay = 200) {
  clearTimeout(refreshTimers[key]);
  refreshTimers[key] = setTimeout(() => {
    Promise.resolve(fn()).catch(() => {});
  }, delay);
}

const $ = (id) => document.getElementById(id);
const rupiah = (value) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value || 0);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char]));

const PAGE_TITLES = {
  dashboard: "Dashboard",
  employees: "Karyawan",
  "employee-add": "Tambah Karyawan",
  "employee-edit": "Edit Karyawan",
  branches: "Cabang",
  "branch-add": "Tambah Cabang",
  "branch-edit": "Edit Cabang",
  packages: "Paket Laundry",
  "package-add": "Tambah Paket",
  "package-edit": "Edit Paket",
  reports: "Laporan"
};

const NAV_OWNER = {
  "employee-add": "employees",
  "employee-edit": "employees",
  "branch-add": "branches",
  "branch-edit": "branches",
  "package-add": "packages",
  "package-edit": "packages"
};

let confirmResolver = null;
function showConfirm({ title = "Konfirmasi", message = "", confirmText = "Ya, lanjutkan", danger = false }) {
  $("confirm-modal-title").textContent = title;
  $("confirm-modal-message").textContent = message;
  const okButton = $("confirm-ok");
  okButton.textContent = confirmText;
  okButton.classList.toggle("danger", danger);
  okButton.classList.toggle("primary", !danger);
  $("confirm-modal").classList.remove("hidden");
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function resolveConfirm(result) {
  $("confirm-modal").classList.add("hidden");
  if (confirmResolver) {
    const done = confirmResolver;
    confirmResolver = null;
    done(result);
  }
}

function showToast(message, type = "success") {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

function setBusy(button, busy, busyText) {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = busyText;
    button.disabled = true;
  } else {
    if (button.dataset.originalText) button.textContent = button.dataset.originalText;
    button.disabled = false;
  }
}

function navigateTo(pageKey) {
  if (!PAGE_TITLES[pageKey]) return;
  const activeNav = NAV_OWNER[pageKey] || pageKey;
  document.querySelectorAll(".nav-button").forEach((item) => {
    item.classList.toggle("active", item.dataset.page === activeNav);
  });
  document.querySelectorAll(".page").forEach((page) => page.classList.add("hidden"));
  $(`page-${pageKey}`).classList.remove("hidden");
  $("page-title").textContent = PAGE_TITLES[pageKey];
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function init() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) return showLogin();
  await loadOwner(session.user);
}

const GENDER_OPTIONS = [
  { value: "Laki-laki", label: "Laki-laki" },
  { value: "Perempuan", label: "Perempuan" }
];

async function loadOwner(user) {
  currentAuthUser = user;
  const { data, error } = await supabaseClient.from("owners").select("*").eq("auth_user_id", user.id).maybeSingle();
  if (error) return showAccessError(error.message);
  owner = data || null;
  if (!owner || !owner.first_name || !owner.phone || !owner.gender) {
    return showOwnerSetup(owner, user);
  }
  $("owner-email").textContent = user.email || owner.email;
  const { data: laundryData, error: laundryError } = await supabaseClient.from("laundries").select("*").eq("owner_id", owner.id).maybeSingle();
  if (laundryError) return showAccessError(laundryError.message);
  laundry = laundryData;
  if (!laundry) return showSetup();
  $("loading").classList.add("hidden");
  $("login-screen").classList.add("hidden");
  $("owner-setup-screen").classList.add("hidden");
  $("setup-screen").classList.add("hidden");
  $("app").classList.remove("hidden");
  await Promise.all([loadDashboard(), loadBranches(), loadEmployees()]);
  await loadReport();
  setupOwnerRealtime();
}

function setupOwnerRealtime() {
  if (!owner || realtimeChannel) return;
  const ownerFilter = `owner_id=eq.${owner.id}`;
  realtimeChannel = supabaseClient
    .channel(`owner-realtime-${owner.id}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "laundries", filter: ownerFilter }, (payload) => {
      if (payload.new?.name && laundry) {
        laundry.name = payload.new.name;
        scheduleRefresh("branches", loadBranches);
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "branches", filter: ownerFilter }, () => {
      scheduleRefresh("branches", loadBranches);
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "employees", filter: ownerFilter }, () => {
      scheduleRefresh("employees", () => Promise.all([loadEmployees(), loadDashboard()]));
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "packages", filter: ownerFilter }, () => {
      scheduleRefresh("packages", () => Promise.all([loadPackages(), loadDashboard()]));
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "package_statuses", filter: ownerFilter }, () => {
      scheduleRefresh("packages", loadPackages);
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "transactions", filter: ownerFilter }, () => {
      scheduleRefresh("transactions", () => Promise.all([loadDashboard(), loadReport()]));
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "global_statuses" }, () => {
      const addVisible = !$("page-package-add").classList.contains("hidden");
      const editVisible = !$("page-package-edit").classList.contains("hidden");
      if (addVisible) {
        const branchId = $("package-branch").value;
        scheduleRefresh("global-add", () => loadGlobalStatuses(branchId, "add", [...selectedStatuses]));
      }
      if (editVisible) {
        const branchId = $("edit-package-branch").value;
        scheduleRefresh("global-edit", () => loadGlobalStatuses(branchId, "edit", [...editSelectedStatuses]));
      }
    })
    .subscribe();
}

function showLogin() {
  $("loading").classList.add("hidden");
  $("owner-setup-screen").classList.add("hidden");
  $("setup-screen").classList.add("hidden");
  $("app").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
}

function showOwnerSetup(existingOwner, user) {
  $("loading").classList.add("hidden");
  $("login-screen").classList.add("hidden");
  $("setup-screen").classList.add("hidden");
  $("app").classList.add("hidden");
  $("owner-setup-error").textContent = "";

  const fullName = String(user?.user_metadata?.full_name || user?.user_metadata?.name || "").trim();
  const [suggestedFirst = "", ...restName] = fullName ? fullName.split(/\s+/) : [];
  $("owner-first-name").value = existingOwner?.first_name || suggestedFirst;
  $("owner-last-name").value = existingOwner?.last_name || restName.join(" ");
  $("owner-phone").value = existingOwner?.phone || "";
  setOptionFieldValue("owner-gender", "owner-gender-trigger", GENDER_OPTIONS, existingOwner?.gender || "", "Pilih gender");

  $("owner-setup-screen").classList.remove("hidden");
}

function showSetup() {
  $("loading").classList.add("hidden");
  $("login-screen").classList.add("hidden");
  $("owner-setup-screen").classList.add("hidden");
  $("setup-error").textContent = "";
  $("setup-branch-name").value = $("setup-branch-name").value.trim() || "Pusat";
  $("setup-screen").classList.remove("hidden");
  $("app").classList.add("hidden");
}

function showAccessError(message) {
  $("loading").classList.add("hidden");
  $("owner-setup-screen").classList.add("hidden");
  $("setup-screen").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
  $("login-error").textContent = message;
}

async function signOut() {
  const confirmed = await showConfirm({
    title: "Keluar dari akun?",
    message: "Anda perlu masuk kembali dengan akun Google untuk mengakses halaman pemilik.",
    confirmText: "Ya, keluar",
    danger: true
  });
  if (!confirmed) return;
  await supabaseClient.auth.signOut();
  location.reload();
}

$("google-login").addEventListener("click", async () => {
  $("login-error").textContent = "";
  const button = $("google-login");
  setBusy(button, true, "Mengarahkan...");
  const { error } = await supabaseClient.auth.signInWithOAuth({ provider: "google", options: { redirectTo: config.OWNER_APP_URL } });
  if (error) {
    $("login-error").textContent = error.message;
    setBusy(button, false);
  }
});

$("logout").addEventListener("click", signOut);
$("mobile-logout").addEventListener("click", signOut);
$("owner-setup-logout").addEventListener("click", signOut);
$("setup-logout").addEventListener("click", signOut);

$("owner-gender-trigger").addEventListener("click", () => {
  openOptionPicker({
    title: "Pilih gender",
    options: GENDER_OPTIONS,
    selectedValue: $("owner-gender").value,
    onSelect: (value) => setOptionFieldValue("owner-gender", "owner-gender-trigger", GENDER_OPTIONS, value, "Pilih gender")
  });
});

$("owner-profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("owner-setup-error").textContent = "";
  const submitButton = $("owner-profile-submit");
  const form = new FormData(event.currentTarget);
  const firstName = String(form.get("first_name") || "").trim();
  const lastName = String(form.get("last_name") || "").trim();
  const phone = String(form.get("phone") || "").trim();
  const gender = String(form.get("gender") || "").trim();

  if (!firstName || !phone || !gender) {
    return $("owner-setup-error").textContent = "Nama depan, no. telp/WA, dan gender wajib diisi.";
  }

  setBusy(submitButton, true, "Menyimpan...");
  try {
    if (owner?.id) {
      const { data: updated, error } = await supabaseClient
        .from("owners")
        .update({ first_name: firstName, last_name: lastName || null, phone, gender })
        .eq("id", owner.id)
        .eq("auth_user_id", currentAuthUser.id)
        .select("*")
        .single();
      if (error) return $("owner-setup-error").textContent = error.message;
      owner = updated;
    } else {
      const { data: created, error } = await supabaseClient
        .from("owners")
        .insert({
          auth_user_id: currentAuthUser.id,
          email: currentAuthUser.email,
          first_name: firstName,
          last_name: lastName || null,
          phone,
          gender
        })
        .select("*")
        .single();
      if (error) return $("owner-setup-error").textContent = error.message;
      owner = created;
    }

    $("owner-email").textContent = currentAuthUser.email || owner.email;
    const { data: laundryData, error: laundryError } = await supabaseClient
      .from("laundries")
      .select("*")
      .eq("owner_id", owner.id)
      .maybeSingle();
    if (laundryError) return $("owner-setup-error").textContent = laundryError.message;
    laundry = laundryData;
    if (!laundry) {
      showSetup();
      showToast("Data diri pemilik tersimpan. Lengkapi data laundry pertama.");
    } else {
      await loadOwner(currentAuthUser);
    }
  } finally {
    setBusy(submitButton, false);
  }
});

$("laundry-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("setup-error").textContent = "";
  const submitButton = $("setup-submit");
  const form = new FormData(event.currentTarget);
  const name = String(form.get("laundry_name") || "").trim();
  const branchName = String(form.get("branch_name") || "").trim();
  const branchEmail = String(form.get("branch_email") || "").trim().toLowerCase();
  const branchPhone = String(form.get("branch_phone") || "").trim();
  const address = String(form.get("address") || "").trim();
  if (!name || !branchName || !branchEmail || !branchPhone || !address) {
    return $("setup-error").textContent = "Nama laundry, cabang, Gmail laundry, nomor telp/WA cabang, dan alamat wajib diisi.";
  }
  const ownerEmail = String(owner?.email || currentAuthUser?.email || "").trim().toLowerCase();
  if (branchEmail === ownerEmail) {
    return $("setup-error").textContent = "Gmail laundry/cabang tidak boleh sama dengan Gmail pemilik.";
  }

  setBusy(submitButton, true, "Menyimpan...");
  try {
    const { data: createdLaundry, error: laundryError } = await supabaseClient
      .from("laundries")
      .insert({ owner_id: owner.id, name })
      .select("id")
      .single();
    if (laundryError) return $("setup-error").textContent = laundryError.message;
    const { data: createdBranch, error: branchError } = await supabaseClient
      .from("branches")
      .insert({
        owner_id: owner.id,
        laundry_id: createdLaundry.id,
        laundry_name: name,
        name: branchName,
        branch_email: branchEmail,
        phone: branchPhone,
        address
      })
      .select("id")
      .single();
    if (branchError) {
      await supabaseClient.from("laundries").delete().eq("id", createdLaundry.id);
      return $("setup-error").textContent = branchError.message;
    }
    const { error: statusError } = await createDefaultStatuses(createdBranch.id);
    if (statusError) {
      await supabaseClient.from("branches").delete().eq("id", createdBranch.id);
      await supabaseClient.from("laundries").delete().eq("id", createdLaundry.id);
      return $("setup-error").textContent = statusError.message;
    }
    const { data: { session } } = await supabaseClient.auth.getSession();
    await loadOwner(session.user);
  } finally {
    setBusy(submitButton, false);
  }
});

function pickGoogleEmail(targetInputId, errorId, triggerButton) {
  const errorEl = $(errorId);
  if (errorEl) errorEl.textContent = "";

  const clientId = String(config.GOOGLE_CLIENT_ID || "").trim();
  if (!clientId) {
    const msg = "GOOGLE_CLIENT_ID belum diatur di Vercel Environment Variables. Silakan atur terlebih dahulu atau ketik Gmail manual.";
    if (errorEl) errorEl.textContent = msg;
    showToast("GOOGLE_CLIENT_ID belum diatur.", "error");
    return;
  }

  if (!window.google?.accounts?.oauth2?.initTokenClient) {
    const msg = "Skrip Google belum selesai dimuat. Coba klik lagi sebentar.";
    if (errorEl) errorEl.textContent = msg;
    return;
  }

  setBusy(triggerButton, true, "Membuka...");
  const tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: "openid email",
    prompt: "select_account",
    callback: async (tokenResponse) => {
      try {
        if (tokenResponse.error) {
          if (tokenResponse.error !== "access_denied" && errorEl) {
            errorEl.textContent = `Gagal memilih akun Google: ${tokenResponse.error}`;
          }
          return;
        }
        const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
          headers: { Authorization: `Bearer ${tokenResponse.access_token}` }
        });
        const profile = await res.json();
        const pickedEmail = String(profile?.email || "").trim().toLowerCase();
        if (!pickedEmail) {
          if (errorEl) errorEl.textContent = "Tidak dapat membaca email dari akun Google yang dipilih.";
          return;
        }
        const ownerEmail = String(owner?.email || currentAuthUser?.email || "").trim().toLowerCase();
        if (pickedEmail === ownerEmail) {
          if (errorEl) errorEl.textContent = "Gmail laundry/cabang tidak boleh sama dengan Gmail pemilik.";
          showToast("Pilih Gmail lain selain Gmail pemilik.", "error");
          return;
        }
        $(targetInputId).value = pickedEmail;
        showToast(`Gmail cabang dipilih: ${pickedEmail}`);
      } catch (err) {
        if (errorEl) errorEl.textContent = `Gagal mengambil email Google: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        setBusy(triggerButton, false);
      }
    },
    error_callback: () => {
      setBusy(triggerButton, false);
    }
  });
  tokenClient.requestAccessToken({ prompt: "select_account" });
}

document.querySelectorAll("[data-pick-google-email]").forEach((button) => {
  button.addEventListener("click", () => {
    pickGoogleEmail(button.dataset.pickGoogleEmail, button.dataset.pickGoogleError, button);
  });
});

document.querySelectorAll(".nav-button").forEach((button) => {
  button.addEventListener("click", () => navigateTo(button.dataset.page));
});

document.querySelectorAll("[data-go-page]").forEach((button) => {
  button.addEventListener("click", () => navigateTo(button.dataset.goPage));
});

async function loadDashboard() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString();
  const [{ count: employeeCount }, { count: packageCount }, { data: todayRows }] = await Promise.all([
    supabaseClient.from("employees").select("*", { count: "exact", head: true }).eq("owner_id", owner.id).eq("is_active", true),
    supabaseClient.from("packages").select("*", { count: "exact", head: true }).eq("owner_id", owner.id),
    supabaseClient.from("transactions").select("total_price").eq("owner_id", owner.id).gte("created_at", start).lt("created_at", tomorrow)
  ]);
  $("active-employees").textContent = employeeCount || 0;
  $("package-count").textContent = packageCount || 0;
  $("today-transactions").textContent = todayRows?.length || 0;
  $("today-revenue").textContent = rupiah((todayRows || []).reduce((sum, row) => sum + Number(row.total_price || 0), 0));
}

let scopeResolver = null;
function showLaundryScopeModal(newName, branchName) {
  $("laundry-scope-message").textContent = `Anda mengubah nama laundry menjadi "${newName}". Terapkan ke semua cabang atau hanya cabang "${branchName}"?`;
  $("laundry-scope-modal").classList.remove("hidden");
  return new Promise((resolve) => {
    scopeResolver = resolve;
  });
}

function resolveLaundryScope(choice) {
  $("laundry-scope-modal").classList.add("hidden");
  if (scopeResolver) {
    const done = scopeResolver;
    scopeResolver = null;
    done(choice);
  }
}

$("scope-all").addEventListener("click", () => resolveLaundryScope("all"));
$("scope-single").addEventListener("click", () => resolveLaundryScope("single"));
$("scope-cancel").addEventListener("click", () => resolveLaundryScope(null));
$("laundry-scope-modal").addEventListener("click", (event) => {
  if (event.target === $("laundry-scope-modal")) resolveLaundryScope(null);
});

$("open-branch-add").addEventListener("click", () => {
  $("branch-add-error").textContent = "";
  $("branch-form").reset();
  navigateTo("branch-add");
});

function openEditBranch(branchId) {
  const branch = branches.find((item) => item.id === branchId);
  if (!branch) return;
  $("branch-edit-error").textContent = "";
  $("edit-branch-id").value = branch.id;
  $("edit-branch-laundry-name").value = branch.laundry_name || laundry.name || "";
  $("edit-branch-name").value = branch.name || "";
  $("edit-branch-email").value = branch.branch_email || "";
  $("edit-branch-phone").value = branch.phone || "";
  $("edit-branch-address").value = branch.address || "";
  navigateTo("branch-edit");
}

function updateBranchPrerequisiteUI() {
  const noBranches = branches.length === 0;
  $("employee-branch-notice").classList.toggle("hidden", !noBranches);
  $("package-branch-notice").classList.toggle("hidden", !noBranches);
  $("open-employee-add").disabled = noBranches;
  $("open-package-add").disabled = noBranches;
  $("employee-submit").disabled = noBranches;
  $("package-submit").disabled = noBranches;
}

async function loadBranches() {
  const { data, error } = await supabaseClient.from("branches").select("*").eq("owner_id", owner.id).order("created_at");
  if (error) return $("branch-error").textContent = error.message;
  branches = data || [];
  updateBranchPrerequisiteUI();

  const prevEmpBranch = $("employee-branch").value;
  const prevEditEmpBranch = $("edit-employee-branch").value;
  const prevPkgBranch = $("package-branch").value;
  const prevEditPkgBranch = $("edit-package-branch").value;
  const prevPkgListBranch = $("package-list-branch").value;
  const prevReportBranch = $("report-branch").value;

  const defaultBranchId = branches[0]?.id || "";
  setBranchFieldValue("employee-branch", "employee-branch-trigger", branches.some((b) => b.id === prevEmpBranch) ? prevEmpBranch : defaultBranchId);
  setBranchFieldValue("edit-employee-branch", "edit-employee-branch-trigger", branches.some((b) => b.id === prevEditEmpBranch) ? prevEditEmpBranch : defaultBranchId);
  setBranchFieldValue("package-branch", "package-branch-trigger", branches.some((b) => b.id === prevPkgBranch) ? prevPkgBranch : defaultBranchId);
  setBranchFieldValue("edit-package-branch", "edit-package-branch-trigger", branches.some((b) => b.id === prevEditPkgBranch) ? prevEditPkgBranch : defaultBranchId);
  setBranchFilterValue("package-list-branch", "package-list-branch-trigger", branches.some((b) => b.id === prevPkgListBranch) ? prevPkgListBranch : "");
  setBranchFilterValue("report-branch", "report-branch-trigger", branches.some((b) => b.id === prevReportBranch) ? prevReportBranch : "");

  $("branch-list").innerHTML = branches.map((branch) => {
    const displayLaundryName = branch.laundry_name || laundry.name;
    return `
      <tr>
        <td>${escapeHtml(displayLaundryName)}</td>
        <td>${escapeHtml(branch.name)}</td>
        <td>${escapeHtml(branch.branch_email || "-")}</td>
        <td>${escapeHtml(branch.address)}</td>
        <td><button type="button" class="button secondary compact" data-edit-branch="${branch.id}">Edit</button></td>
      </tr>
    `;
  }).join("") || `<tr><td colspan="5" class="empty-cell">Belum ada cabang.</td></tr>`;

  document.querySelectorAll("[data-edit-branch]").forEach((button) => {
    button.addEventListener("click", () => openEditBranch(button.dataset.editBranch));
  });

  await loadGlobalStatuses($("package-branch").value);
  await loadPackages();
}

$("branch-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("branch-add-error").textContent = "";
  const formEl = event.currentTarget;
  const submitButton = $("branch-submit");
  const form = new FormData(formEl);
  const name = String(form.get("branch_name") || "").trim();
  const branchEmail = String(form.get("branch_email") || "").trim().toLowerCase();
  const phone = String(form.get("branch_phone") || "").trim();
  const address = String(form.get("address") || "").trim();
  if (!name || !branchEmail || !address) return $("branch-add-error").textContent = "Nama cabang, Gmail laundry, dan alamat wajib diisi.";
  const ownerEmail = String(owner?.email || currentAuthUser?.email || "").trim().toLowerCase();
  if (branchEmail === ownerEmail) {
    return $("branch-add-error").textContent = "Gmail laundry/cabang tidak boleh sama dengan Gmail pemilik.";
  }

  setBusy(submitButton, true, "Menyimpan...");
  try {
    const { data: createdBranch, error } = await supabaseClient
      .from("branches")
      .insert({
        owner_id: owner.id,
        laundry_id: laundry.id,
        laundry_name: laundry.name,
        name,
        branch_email: branchEmail,
        phone: phone || null,
        address
      })
      .select("id")
      .single();
    if (error) return $("branch-add-error").textContent = error.message;
    const { error: statusError } = await createDefaultStatuses(createdBranch.id);
    if (statusError) {
      await supabaseClient.from("branches").delete().eq("id", createdBranch.id);
      return $("branch-add-error").textContent = statusError.message;
    }
    formEl.reset();
    await loadBranches();
    navigateTo("branches");
    showToast(`Cabang "${name}" berhasil ditambahkan.`);
  } finally {
    setBusy(submitButton, false);
  }
});

$("branch-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("branch-edit-error").textContent = "";
  const submitButton = $("branch-edit-submit");
  const form = new FormData(event.currentTarget);
  const branchId = String(form.get("branch_id") || "");
  const newLaundryName = String(form.get("laundry_name") || "").trim();
  const name = String(form.get("branch_name") || "").trim();
  const branchEmail = String(form.get("branch_email") || "").trim().toLowerCase();
  const phone = String(form.get("branch_phone") || "").trim();
  const address = String(form.get("address") || "").trim();

  if (!branchId || !newLaundryName || !name || !branchEmail || !address) {
    return $("branch-edit-error").textContent = "Nama laundry, cabang, Gmail laundry, dan alamat wajib diisi.";
  }
  const ownerEmail = String(owner?.email || currentAuthUser?.email || "").trim().toLowerCase();
  if (branchEmail === ownerEmail) {
    return $("branch-edit-error").textContent = "Gmail laundry/cabang tidak boleh sama dengan Gmail pemilik.";
  }

  const branch = branches.find((item) => item.id === branchId);
  if (!branch) return $("branch-edit-error").textContent = "Cabang tidak ditemukan.";

  const currentLaundryName = branch.laundry_name || laundry.name || "";
  const laundryNameChanged = newLaundryName !== currentLaundryName;
  let scope = "single";

  if (laundryNameChanged) {
    scope = await showLaundryScopeModal(newLaundryName, name);
    if (!scope) return;
  }

  setBusy(submitButton, true, "Menyimpan...");
  try {
    if (laundryNameChanged && scope === "all") {
      const { error: laundryUpdateError } = await supabaseClient
        .from("laundries")
        .update({ name: newLaundryName })
        .eq("id", laundry.id)
        .eq("owner_id", owner.id);
      if (laundryUpdateError) return $("branch-edit-error").textContent = laundryUpdateError.message;

      const { error: allBranchesError } = await supabaseClient
        .from("branches")
        .update({ laundry_name: newLaundryName })
        .eq("owner_id", owner.id);
      if (allBranchesError) return $("branch-edit-error").textContent = allBranchesError.message;

      laundry.name = newLaundryName;
    }

    const branchUpdate = { name, branch_email: branchEmail, phone: phone || null, address };
    if (laundryNameChanged) branchUpdate.laundry_name = newLaundryName;

    const { error: branchError } = await supabaseClient
      .from("branches")
      .update(branchUpdate)
      .eq("id", branchId)
      .eq("owner_id", owner.id);
    if (branchError) return $("branch-edit-error").textContent = branchError.message;

    await loadBranches();
    navigateTo("branches");
    showToast(
      laundryNameChanged && scope === "all"
        ? `Cabang "${name}" dan nama laundry di semua cabang diperbarui.`
        : `Cabang "${name}" berhasil diperbarui.`
    );
  } finally {
    setBusy(submitButton, false);
  }
});

async function createDefaultStatuses(branchId) {
  const rows = ["Diterima", "Dicuci", "Disetrika", "Selesai"].map((name, index) => ({ branch_id: branchId, name, sort_order: index + 1, is_active: true }));
  const { error } = await supabaseClient.from("global_statuses").insert(rows);
  return { error };
}

async function loadEmployees() {
  const { data, error } = await supabaseClient.from("employees").select("*,branches(name)").eq("owner_id", owner.id).order("created_at", { ascending: false });
  if (error) return $("employee-error").textContent = error.message;
  employeesData = data || [];
  $("employee-list").innerHTML = employeesData.map((row) => `
    <tr>
      <td>${escapeHtml(row.name)}</td>
      <td>${escapeHtml(row.branches?.name || "-")}</td>
      <td>
        <button type="button" class="status-badge clickable ${row.is_active ? "active" : "inactive"}" data-status-toggle="${row.id}" title="Klik untuk ${row.is_active ? "menonaktifkan" : "mengaktifkan"}">
          ${row.is_active ? "Aktif" : "Nonaktif"}
        </button>
      </td>
      <td>
        <button type="button" class="button secondary compact" data-edit-employee="${row.id}">Edit</button>
      </td>
    </tr>
  `).join("") || `<tr><td colspan="4" class="empty-cell">Belum ada karyawan.</td></tr>`;

  document.querySelectorAll("[data-status-toggle]").forEach((button) => {
    button.addEventListener("click", () => confirmToggleEmployee(button));
  });

  document.querySelectorAll("[data-edit-employee]").forEach((button) => {
    button.addEventListener("click", () => openEditEmployee(button.dataset.editEmployee));
  });
}

const DURATION_UNIT_OPTIONS = [
  { value: "hours", label: "Jam" },
  { value: "days", label: "Hari" }
];

const PERIOD_OPTIONS = [
  { value: "day", label: "Hari" },
  { value: "week", label: "Minggu" },
  { value: "month", label: "Bulan" }
];

function setOptionFieldValue(inputId, triggerId, options, value, placeholder = "Pilih") {
  const input = $(inputId);
  const trigger = $(triggerId);
  const match = options.find((item) => item.value === value);
  input.value = match ? match.value : "";
  if (match) {
    trigger.textContent = match.label;
    trigger.classList.remove("placeholder");
  } else {
    trigger.textContent = placeholder;
    trigger.classList.add("placeholder");
  }
}

function setBranchFieldValue(inputId, triggerId, branchId) {
  const branchOptions = branches.map((b) => ({ value: b.id, label: b.name, sublabel: b.address || "" }));
  setOptionFieldValue(inputId, triggerId, branchOptions, branchId, "Pilih cabang");
}

function setBranchFilterValue(inputId, triggerId, branchId) {
  const branchOptions = [{ value: "", label: "Semua cabang" }, ...branches.map((b) => ({ value: b.id, label: b.name, sublabel: b.address || "" }))];
  setOptionFieldValue(inputId, triggerId, branchOptions, branchId, "Semua cabang");
}

function openOptionPicker({ title, options, selectedValue, onSelect }) {
  $("branch-picker-title").textContent = title;
  const list = $("branch-picker-list");
  list.innerHTML = options.map((opt) => {
    const selected = opt.value === selectedValue;
    return `
      <button type="button" class="picker-option ${selected ? "selected" : ""}" data-pick-value="${escapeHtml(opt.value)}">
        <span class="picker-option-info">
          <span class="picker-option-name">${escapeHtml(opt.label)}</span>
          ${opt.sublabel ? `<span class="picker-option-address">${escapeHtml(opt.sublabel)}</span>` : ""}
        </span>
        ${selected ? `<span class="picker-option-check">✓</span>` : ""}
      </button>
    `;
  }).join("") || `<p class="hint">Belum ada pilihan tersedia.</p>`;

  list.querySelectorAll("[data-pick-value]").forEach((button) => {
    button.addEventListener("click", () => {
      const value = button.dataset.pickValue;
      $("branch-picker-modal").classList.add("hidden");
      onSelect(value);
    });
  });

  $("branch-picker-modal").classList.remove("hidden");
}

function openBranchPicker(inputId, triggerId, onChange) {
  const options = branches.map((branch) => ({ value: branch.id, label: branch.name, sublabel: branch.address || "" }));
  openOptionPicker({
    title: "Pilih cabang",
    options,
    selectedValue: $(inputId).value,
    onSelect: (value) => {
      setBranchFieldValue(inputId, triggerId, value);
      if (onChange) onChange(value);
    }
  });
}

$("employee-branch-trigger").addEventListener("click", () => openBranchPicker("employee-branch", "employee-branch-trigger"));
$("edit-employee-branch-trigger").addEventListener("click", () => openBranchPicker("edit-employee-branch", "edit-employee-branch-trigger"));
$("branch-picker-close").addEventListener("click", () => $("branch-picker-modal").classList.add("hidden"));
$("branch-picker-modal").addEventListener("click", (event) => {
  if (event.target === $("branch-picker-modal")) $("branch-picker-modal").classList.add("hidden");
});

function openEditEmployee(employeeId) {
  const emp = employeesData.find((item) => item.id === employeeId);
  if (!emp) return;
  $("employee-edit-error").textContent = "";
  $("edit-employee-id").value = emp.id;
  $("edit-employee-name").value = emp.name || "";
  setBranchFieldValue("edit-employee-branch", "edit-employee-branch-trigger", emp.branch_id || "");
  navigateTo("employee-edit");
}

$("open-employee-add").addEventListener("click", () => {
  $("employee-add-error").textContent = "";
  $("employee-form").reset();
  setBranchFieldValue("employee-branch", "employee-branch-trigger", branches[0]?.id || "");
  navigateTo("employee-add");
});

$("confirm-cancel").addEventListener("click", () => resolveConfirm(false));
$("confirm-ok").addEventListener("click", () => resolveConfirm(true));
$("confirm-modal").addEventListener("click", (event) => {
  if (event.target === $("confirm-modal")) resolveConfirm(false);
});

async function callEdgeFunction(name, body) {
  const { data: { session }, error: sessionError } = await supabaseClient.auth.getSession();
  if (sessionError || !session?.access_token) {
    return { ok: false, error: "Sesi login berakhir. Silakan login ulang." };
  }
  try {
    const response = await fetch(`${config.SUPABASE_URL}/functions/v1/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        apikey: config.SUPABASE_ANON_KEY,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    let result = {};
    try { result = text ? JSON.parse(text) : {}; } catch { result = { error: text || `HTTP ${response.status}` }; }
    if (!response.ok) {
      return { ok: false, error: result.error || result.message || result.msg || `HTTP ${response.status}` };
    }
    return { ok: true, data: result };
  } catch (err) {
    return { ok: false, error: `Gagal menghubungi Edge Function "${name}": ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function confirmToggleEmployee(button) {
  $("employee-error").textContent = "";
  const emp = employeesData.find((item) => item.id === button.dataset.statusToggle);
  if (!emp) return;
  const nextActive = !emp.is_active;
  const confirmed = await showConfirm({
    title: nextActive ? "Aktifkan karyawan?" : "Nonaktifkan karyawan?",
    message: nextActive
      ? `Karyawan "${emp.name}" akan diaktifkan kembali dan muncul pada pilihan tugas.`
      : `Karyawan "${emp.name}" akan dinonaktifkan dan tidak muncul pada pilihan tugas sementara.`,
    confirmText: nextActive ? "Ya, aktifkan" : "Ya, nonaktifkan",
    danger: !nextActive
  });
  if (!confirmed) return;

  button.disabled = true;
  try {
    const { error } = await supabaseClient
      .from("employees")
      .update({ is_active: nextActive })
      .eq("id", emp.id)
      .eq("owner_id", owner.id);
    if (error) return $("employee-error").textContent = error.message;
    await Promise.all([loadEmployees(), loadDashboard()]);
    showToast(nextActive ? `Karyawan "${emp.name}" diaktifkan.` : `Karyawan "${emp.name}" dinonaktifkan.`);
  } finally {
    if (document.body.contains(button)) button.disabled = false;
  }
}

$("employee-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("employee-add-error").textContent = "";
  const formEl = event.currentTarget;
  const submitButton = $("employee-submit");
  const form = new FormData(formEl);
  const name = String(form.get("name") || "").trim();
  const branchId = String(form.get("branch_id") || "");

  if (!name) return $("employee-add-error").textContent = "Nama karyawan wajib diisi.";
  if (!branchId) return $("employee-add-error").textContent = "Pilih cabang terlebih dahulu.";

  setBusy(submitButton, true, "Menyimpan...");
  try {
    const { error } = await supabaseClient
      .from("employees")
      .insert({ owner_id: owner.id, branch_id: branchId, name, is_active: true });
    if (error) return $("employee-add-error").textContent = error.message;
    formEl.reset();
    await Promise.all([loadEmployees(), loadDashboard()]);
    navigateTo("employees");
    showToast(`Karyawan "${name}" berhasil ditambahkan.`);
  } finally {
    setBusy(submitButton, false);
  }
});

$("employee-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("employee-edit-error").textContent = "";
  const submitButton = $("employee-edit-submit");
  const form = new FormData(event.currentTarget);
  const employeeId = String(form.get("employee_id") || "");
  const name = String(form.get("name") || "").trim();
  const branchId = String(form.get("branch_id") || "");

  if (!name) return $("employee-edit-error").textContent = "Nama karyawan wajib diisi.";
  if (!branchId) return $("employee-edit-error").textContent = "Pilih cabang terlebih dahulu.";

  setBusy(submitButton, true, "Menyimpan...");
  try {
    const { error } = await supabaseClient
      .from("employees")
      .update({ name, branch_id: branchId })
      .eq("id", employeeId)
      .eq("owner_id", owner.id);
    if (error) return $("employee-edit-error").textContent = error.message;
    await Promise.all([loadEmployees(), loadDashboard()]);
    navigateTo("employees");
    showToast(`Data karyawan "${name}" berhasil diperbarui.`);
  } finally {
    setBusy(submitButton, false);
  }
});

function renderGlobalStatusChips(target = "add") {
  const listEl = $(target === "edit" ? "edit-global-status-list" : "global-status-list");
  const statuses = globalStatusCache[target] || [];
  const selectedArr = target === "edit" ? editSelectedStatuses : selectedStatuses;
  const branchId = $(target === "edit" ? "edit-package-branch" : "package-branch").value;

  if (!statuses.length) {
    listEl.innerHTML = `<span class="hint">Belum ada status global pada cabang ini.</span>`;
    return;
  }

  listEl.innerHTML = statuses.map((status) => {
    const orderIndex = selectedArr.indexOf(status.name);
    const isSelected = orderIndex !== -1;
    return `
      <button type="button" class="chip ${isSelected ? "selected" : ""}" data-status-id="${status.id}" data-status-name="${escapeHtml(status.name)}" title="Klik untuk pilih/batal, tekan lama untuk hapus">
        ${isSelected ? `<span class="chip-order">${orderIndex + 1}</span>` : ""}
        <span>${escapeHtml(status.name)}</span>
      </button>
    `;
  }).join("");

  listEl.querySelectorAll("[data-status-name]").forEach((button) => {
    const name = button.dataset.statusName;
    const statusId = button.dataset.statusId;
    let pressTimer = null;
    let longPressed = false;

    const startPress = () => {
      longPressed = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(async () => {
        longPressed = true;
        await confirmDeleteGlobalStatus({ id: statusId, name, branchId, target });
      }, 550);
    };
    const cancelPress = () => clearTimeout(pressTimer);

    button.addEventListener("pointerdown", startPress);
    button.addEventListener("pointerup", cancelPress);
    button.addEventListener("pointerleave", cancelPress);
    button.addEventListener("pointercancel", cancelPress);
    button.addEventListener("contextmenu", (event) => event.preventDefault());

    button.addEventListener("click", () => {
      if (longPressed) {
        longPressed = false;
        return;
      }
      const idx = selectedArr.indexOf(name);
      if (idx === -1) {
        selectedArr.push(name);
      } else {
        selectedArr.splice(idx, 1);
      }
      renderGlobalStatusChips(target);
      renderCustomStatuses(target);
    });
  });
}

async function confirmDeleteGlobalStatus({ id, name, branchId, target }) {
  const errorEl = $(target === "edit" ? "package-edit-error" : "package-add-error");
  errorEl.textContent = "";
  const confirmed = await showConfirm({
    title: "Hapus status global?",
    message: `Status "${name}" akan dihapus dari daftar status global cabang ini.`,
    confirmText: "Ya, hapus",
    danger: true
  });
  if (!confirmed) return;

  const { error } = await supabaseClient.from("global_statuses").delete().eq("id", id);
  if (error) {
    errorEl.textContent = error.message;
    return;
  }

  const selectedArr = target === "edit" ? editSelectedStatuses : selectedStatuses;
  const idx = selectedArr.indexOf(name);
  if (idx !== -1) selectedArr.splice(idx, 1);
  globalStatusCache[target] = (globalStatusCache[target] || []).filter((s) => s.id !== id);
  renderGlobalStatusChips(target);
  renderCustomStatuses(target);
  showToast(`Status global "${name}" dihapus.`);
}

async function loadGlobalStatuses(branchId, target = "add", preselectedOrder = null) {
  const listEl = $(target === "edit" ? "edit-global-status-list" : "global-status-list");
  const errorEl = $(target === "edit" ? "package-edit-error" : "package-add-error");
  if (!branchId) {
    globalStatusCache[target] = [];
    listEl.innerHTML = "";
    return [];
  }
  const { data, error } = await supabaseClient.from("global_statuses").select("*").eq("branch_id", branchId).eq("is_active", true).order("sort_order");
  if (error) {
    errorEl.textContent = error.message;
    return [];
  }
  const statuses = data || [];
  globalStatusCache[target] = statuses;
  const globalNameSet = new Set(statuses.map((s) => s.name));
  const selectedArr = target === "edit" ? editSelectedStatuses : selectedStatuses;
  selectedArr.length = 0;

  if (Array.isArray(preselectedOrder)) {
    preselectedOrder.forEach((name) => {
      if (globalNameSet.has(name) && !selectedArr.includes(name)) selectedArr.push(name);
    });
  }

  renderGlobalStatusChips(target);
  return statuses.map((s) => s.name);
}

$("open-package-add").addEventListener("click", async () => {
  $("package-add-error").textContent = "";
  $("package-form").reset();
  const branchId = branches[0]?.id || "";
  setBranchFieldValue("package-branch", "package-branch-trigger", branchId);
  setOptionFieldValue("package-duration-unit", "package-duration-unit-trigger", DURATION_UNIT_OPTIONS, "hours");
  customStatuses = [];
  renderCustomStatuses("add");
  await loadGlobalStatuses(branchId, "add");
  navigateTo("package-add");
});

$("package-branch-trigger").addEventListener("click", () => {
  openBranchPicker("package-branch", "package-branch-trigger", async (branchId) => {
    customStatuses = [];
    renderCustomStatuses("add");
    await loadGlobalStatuses(branchId, "add");
  });
});

$("edit-package-branch-trigger").addEventListener("click", () => {
  openBranchPicker("edit-package-branch", "edit-package-branch-trigger", async (branchId) => {
    editCustomStatuses = [];
    renderCustomStatuses("edit");
    await loadGlobalStatuses(branchId, "edit");
  });
});

$("package-duration-unit-trigger").addEventListener("click", () => {
  openOptionPicker({
    title: "Pilih satuan durasi",
    options: DURATION_UNIT_OPTIONS,
    selectedValue: $("package-duration-unit").value,
    onSelect: (value) => setOptionFieldValue("package-duration-unit", "package-duration-unit-trigger", DURATION_UNIT_OPTIONS, value)
  });
});

$("edit-package-duration-unit-trigger").addEventListener("click", () => {
  openOptionPicker({
    title: "Pilih satuan durasi",
    options: DURATION_UNIT_OPTIONS,
    selectedValue: $("edit-package-duration-unit").value,
    onSelect: (value) => setOptionFieldValue("edit-package-duration-unit", "edit-package-duration-unit-trigger", DURATION_UNIT_OPTIONS, value)
  });
});

async function openEditPackage(packageId) {
  const pkg = packages.find((item) => item.id === packageId);
  if (!pkg) return;
  $("package-edit-error").textContent = "";
  $("edit-package-id").value = pkg.id;
  setBranchFieldValue("edit-package-branch", "edit-package-branch-trigger", pkg.branch_id || "");
  $("edit-package-name").value = pkg.name || "";
  $("edit-package-price").value = Number(pkg.price || 0);
  $("edit-package-duration").value = Number(pkg.duration_value || 1);
  setOptionFieldValue("edit-package-duration-unit", "edit-package-duration-unit-trigger", DURATION_UNIT_OPTIONS, pkg.duration_unit || "hours");

  const pkgStatuses = (pkg.package_statuses || [])
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((s) => s.status_name);
  const globalNames = await loadGlobalStatuses(pkg.branch_id, "edit", pkgStatuses);
  const globalSet = new Set(globalNames);
  editCustomStatuses = pkgStatuses.filter((name) => !globalSet.has(name));
  renderCustomStatuses("edit");
  navigateTo("package-edit");
}

async function addGlobalStatus(target = "add") {
  const errorEl = $(target === "edit" ? "package-edit-error" : "package-add-error");
  errorEl.textContent = "";
  const input = $(target === "edit" ? "edit-global-status-name" : "global-status-name");
  const button = $(target === "edit" ? "edit-add-global-status" : "add-global-status");
  const branchId = $(target === "edit" ? "edit-package-branch" : "package-branch").value;
  const name = input.value.trim();
  if (!name || !branchId) return;

  setBusy(button, true, "Menyimpan...");
  try {
    const { error } = await supabaseClient.from("global_statuses").insert({ branch_id: branchId, name, sort_order: 100, is_active: true });
    if (error) return errorEl.textContent = error.message;
    input.value = "";
    const keepSelected = [...(target === "edit" ? editSelectedStatuses : selectedStatuses)];
    await loadGlobalStatuses(branchId, target, keepSelected);
    showToast(`Status global "${name}" ditambahkan.`);
  } finally {
    setBusy(button, false);
  }
}

$("add-global-status").addEventListener("click", () => addGlobalStatus("add"));
$("edit-add-global-status").addEventListener("click", () => addGlobalStatus("edit"));
$("global-status-name").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); addGlobalStatus("add"); }
});
$("edit-global-status-name").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); addGlobalStatus("edit"); }
});

function addCustomStatus(target = "add") {
  const input = $(target === "edit" ? "edit-custom-status" : "custom-status");
  const list = target === "edit" ? editCustomStatuses : customStatuses;
  const name = input.value.trim();
  if (!name || list.includes(name)) return;
  list.push(name);
  input.value = "";
  renderCustomStatuses(target);
}

$("add-custom-status").addEventListener("click", () => addCustomStatus("add"));
$("edit-add-custom-status").addEventListener("click", () => addCustomStatus("edit"));
$("custom-status").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); addCustomStatus("add"); }
});
$("edit-custom-status").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); addCustomStatus("edit"); }
});

function renderCustomStatuses(target = "add") {
  const list = target === "edit" ? editCustomStatuses : customStatuses;
  const globalCount = (target === "edit" ? editSelectedStatuses : selectedStatuses).length;
  const container = $(target === "edit" ? "edit-custom-status-list" : "custom-status-list");
  container.innerHTML = list.map((name, index) => `
    <button type="button" class="chip selected" data-custom-index="${index}">
      <span class="chip-order">${globalCount + index + 1}</span>
      <span>${escapeHtml(name)} ×</span>
    </button>
  `).join("");
  container.querySelectorAll("[data-custom-index]").forEach((button) => {
    button.addEventListener("click", () => {
      list.splice(Number(button.dataset.customIndex), 1);
      renderCustomStatuses(target);
    });
  });
}

$("package-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("package-add-error").textContent = "";
  const formEl = event.currentTarget;
  const submitButton = $("package-submit");
  const form = new FormData(formEl);
  const branchId = String(form.get("branch_id") || "");
  const name = String(form.get("name") || "").trim();
  const statuses = [...selectedStatuses, ...customStatuses];
  if (!branchId) return $("package-add-error").textContent = "Pilih cabang terlebih dahulu.";
  if (!statuses.length) return $("package-add-error").textContent = "Pilih atau tambah minimal satu status.";

  setBusy(submitButton, true, "Menyimpan...");
  try {
    const res = await callEdgeFunction("manage-package", {
      action: "create",
      branch_id: branchId,
      name,
      price: Number(form.get("price")),
      duration: Number(form.get("duration")),
      duration_unit: form.get("duration_unit"),
      statuses
    });
    if (!res.ok) return $("package-add-error").textContent = res.error || "Gagal membuat paket.";
    formEl.reset();
    customStatuses = [];
    renderCustomStatuses("add");
    await Promise.all([loadPackages(), loadDashboard()]);
    navigateTo("packages");
    showToast(`Paket "${name}" berhasil disimpan.`);
  } finally {
    setBusy(submitButton, false);
  }
});

$("package-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("package-edit-error").textContent = "";
  const submitButton = $("package-edit-submit");
  const form = new FormData(event.currentTarget);
  const packageId = String(form.get("package_id") || "");
  const branchId = String(form.get("branch_id") || "");
  const name = String(form.get("name") || "").trim();
  const statuses = [...editSelectedStatuses, ...editCustomStatuses];
  if (!branchId) return $("package-edit-error").textContent = "Pilih cabang terlebih dahulu.";
  if (!statuses.length) return $("package-edit-error").textContent = "Pilih atau tambah minimal satu status.";

  setBusy(submitButton, true, "Menyimpan...");
  try {
    const res = await callEdgeFunction("manage-package", {
      action: "update",
      package_id: packageId,
      branch_id: branchId,
      name,
      price: Number(form.get("price")),
      duration: Number(form.get("duration")),
      duration_unit: form.get("duration_unit"),
      statuses
    });
    if (!res.ok) return $("package-edit-error").textContent = res.error || "Gagal memperbarui paket.";
    await Promise.all([loadPackages(), loadDashboard()]);
    navigateTo("packages");
    showToast(`Paket "${name}" berhasil diperbarui.`);
  } finally {
    setBusy(submitButton, false);
  }
});

async function loadPackages() {
  let query = supabaseClient.from("packages").select("*,branches(name),package_statuses(status_name,sort_order)").eq("owner_id", owner.id).not("branch_id", "is", null).order("created_at", { ascending: false });
  if (selectedPackageBranch) query = query.eq("branch_id", selectedPackageBranch);
  const { data, error } = await query;
  if (error) return $("package-error").textContent = error.message;
  packages = data || [];
  $("package-list").innerHTML = packages.map((row) => `
    <tr>
      <td>${escapeHtml(row.branches?.name || "-")}</td>
      <td>${escapeHtml(row.name)}</td>
      <td>${escapeHtml(row.code)}</td>
      <td>${rupiah(row.price)}</td>
      <td>${row.duration_value} ${row.duration_unit === "hours" ? "jam" : "hari"}</td>
      <td>${(row.package_statuses || []).sort((a, b) => a.sort_order - b.sort_order).map((s) => escapeHtml(s.status_name)).join(", ")}</td>
      <td><button type="button" class="button secondary compact" data-edit-package="${row.id}">Edit</button></td>
    </tr>
  `).join("") || `<tr><td colspan="7" class="empty-cell">Belum ada paket pada cabang ini.</td></tr>`;

  document.querySelectorAll("[data-edit-package]").forEach((button) => {
    button.addEventListener("click", () => openEditPackage(button.dataset.editPackage));
  });

  const { data: allData } = await supabaseClient.from("packages").select("id,name,code,branch_id").eq("owner_id", owner.id).not("branch_id", "is", null).order("name");
  allPackages = allData || [];
  refreshReportPackageOptions();
}

function getReportPackageOptions() {
  const branchId = $("report-branch").value;
  const filtered = allPackages.filter((row) => !branchId || row.branch_id === branchId);
  return [{ value: "", label: "Semua paket" }, ...filtered.map((row) => ({ value: row.id, label: `${row.name} (${row.code})` }))];
}

function refreshReportPackageOptions() {
  const prevValue = $("report-package").value;
  const options = getReportPackageOptions();
  const valid = options.some((opt) => opt.value === prevValue) ? prevValue : "";
  setOptionFieldValue("report-package", "report-package-trigger", options, valid, "Semua paket");
}

$("package-list-branch-trigger").addEventListener("click", () => {
  const options = [{ value: "", label: "Semua cabang" }, ...branches.map((b) => ({ value: b.id, label: b.name, sublabel: b.address || "" }))];
  openOptionPicker({
    title: "Filter cabang",
    options,
    selectedValue: $("package-list-branch").value,
    onSelect: async (value) => {
      selectedPackageBranch = value;
      setBranchFilterValue("package-list-branch", "package-list-branch-trigger", value);
      await loadPackages();
    }
  });
});

const MONTH_NAMES = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const WEEKDAY_SHORT = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];

let pickerViewYear = new Date().getFullYear();
let pickerViewMonth = new Date().getMonth();

function pad2(n) {
  return String(n).padStart(2, "0");
}

function toIsoDate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function getIsoWeekString(date) {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const year = target.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((target - yearStart) / 86400000) + 1) / 7);
  return `${year}-W${pad2(week)}`;
}

function getWeekBoundsFromString(weekStr) {
  const [year, week] = weekStr.split("-W").map(Number);
  const jan4 = new Date(year, 0, 4);
  const monday = new Date(jan4);
  monday.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7) + (week - 1) * 7);
  monday.setHours(0, 0, 0, 0);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { monday, sunday };
}

function formatReportDateLabel(period, value) {
  if (!value) return "Pilih tanggal";
  if (period === "month") {
    const [year, month] = value.split("-").map(Number);
    return `${MONTH_NAMES[month - 1]} ${year}`;
  }
  if (period === "week") {
    const { monday, sunday } = getWeekBoundsFromString(value);
    const sameYear = monday.getFullYear() === sunday.getFullYear();
    const startLabel = sameYear
      ? `${monday.getDate()} ${MONTH_SHORT[monday.getMonth()]}`
      : `${monday.getDate()} ${MONTH_SHORT[monday.getMonth()]} ${monday.getFullYear()}`;
    const endLabel = `${sunday.getDate()} ${MONTH_SHORT[sunday.getMonth()]} ${sunday.getFullYear()}`;
    return `${startLabel} – ${endLabel}`;
  }
  const [year, month, day] = value.split("-").map(Number);
  return `${day} ${MONTH_SHORT[month - 1]} ${year}`;
}

function setReportDateValue(value) {
  const period = $("report-period").value;
  $("report-date").value = value;
  $("report-date-trigger").textContent = formatReportDateLabel(period, value);
}

function updateDateInput() {
  const period = $("report-period").value;
  $("report-date-label").firstChild.textContent = period === "week" ? "Minggu" : period === "month" ? "Bulan" : "Tanggal";
  const now = new Date();
  const value = period === "month"
    ? `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`
    : period === "week"
      ? getCurrentWeek()
      : toIsoDate(now);
  setReportDateValue(value);
}

function getCurrentWeek() {
  return getIsoWeekString(new Date());
}

function openDatePicker() {
  const period = $("report-period").value;
  const value = $("report-date").value;
  const now = new Date();

  if (period === "month" && value) {
    const [y, m] = value.split("-").map(Number);
    pickerViewYear = y;
    pickerViewMonth = m - 1;
  } else if (period === "week" && value) {
    const { monday } = getWeekBoundsFromString(value);
    pickerViewYear = monday.getFullYear();
    pickerViewMonth = monday.getMonth();
  } else if (period === "day" && value) {
    const [y, m] = value.split("-").map(Number);
    pickerViewYear = y;
    pickerViewMonth = m - 1;
  } else {
    pickerViewYear = now.getFullYear();
    pickerViewMonth = now.getMonth();
  }

  $("date-picker-title").textContent = period === "week" ? "Pilih minggu" : period === "month" ? "Pilih bulan" : "Pilih tanggal";
  $("date-picker-today").textContent = period === "week" ? "Minggu ini" : period === "month" ? "Bulan ini" : "Hari ini";
  renderDatePickerBody();
  $("date-picker-modal").classList.remove("hidden");
}

function closeDatePicker() {
  $("date-picker-modal").classList.add("hidden");
}

function renderDatePickerBody() {
  const period = $("report-period").value;
  const selectedVal = $("report-date").value;
  const body = $("date-picker-body");

  if (period === "month") {
    $("date-picker-heading").textContent = String(pickerViewYear);
    body.innerHTML = `<div class="month-grid">${MONTH_SHORT.map((label, idx) => {
      const val = `${pickerViewYear}-${pad2(idx + 1)}`;
      return `<button type="button" class="month-cell ${val === selectedVal ? "selected" : ""}" data-pick-month="${val}">${label}</button>`;
    }).join("")}</div>`;
    body.querySelectorAll("[data-pick-month]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setReportDateValue(btn.dataset.pickMonth);
        closeDatePicker();
        loadReport();
      });
    });
    return;
  }

  $("date-picker-heading").textContent = `${MONTH_NAMES[pickerViewMonth]} ${pickerViewYear}`;
  const firstDay = new Date(pickerViewYear, pickerViewMonth, 1);
  const startOffset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(pickerViewYear, pickerViewMonth, 1 - startOffset);
  const todayIso = toIsoDate(new Date());

  let cells = "";
  for (let i = 0; i < 42; i++) {
    const cellDate = new Date(gridStart);
    cellDate.setDate(gridStart.getDate() + i);
    const iso = toIsoDate(cellDate);
    const weekStr = getIsoWeekString(cellDate);
    const isOutside = cellDate.getMonth() !== pickerViewMonth;
    const isToday = iso === todayIso;
    const isSelected = period === "day" && iso === selectedVal;
    const isInWeek = period === "week" && weekStr === selectedVal;
    const classes = [
      "calendar-day",
      isOutside ? "outside" : "",
      isToday && !isSelected ? "today" : "",
      isInWeek ? "in-week" : "",
      isSelected ? "selected" : ""
    ].filter(Boolean).join(" ");
    cells += `<button type="button" class="${classes}" data-pick-date="${iso}" data-pick-week="${weekStr}">${cellDate.getDate()}</button>`;
  }

  body.innerHTML = `
    <div class="calendar-weekdays">${WEEKDAY_SHORT.map((d) => `<span>${d}</span>`).join("")}</div>
    <div class="calendar-grid">${cells}</div>
  `;

  body.querySelectorAll("[data-pick-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setReportDateValue(period === "week" ? btn.dataset.pickWeek : btn.dataset.pickDate);
      closeDatePicker();
      loadReport();
    });
  });
}

$("report-date-trigger").addEventListener("click", openDatePicker);
$("date-picker-close").addEventListener("click", closeDatePicker);
$("date-picker-done").addEventListener("click", closeDatePicker);
$("date-picker-modal").addEventListener("click", (event) => {
  if (event.target === $("date-picker-modal")) closeDatePicker();
});

$("date-picker-prev").addEventListener("click", () => {
  if ($("report-period").value === "month") {
    pickerViewYear -= 1;
  } else {
    pickerViewMonth -= 1;
    if (pickerViewMonth < 0) { pickerViewMonth = 11; pickerViewYear -= 1; }
  }
  renderDatePickerBody();
});

$("date-picker-next").addEventListener("click", () => {
  if ($("report-period").value === "month") {
    pickerViewYear += 1;
  } else {
    pickerViewMonth += 1;
    if (pickerViewMonth > 11) { pickerViewMonth = 0; pickerViewYear += 1; }
  }
  renderDatePickerBody();
});

$("date-picker-today").addEventListener("click", () => {
  updateDateInput();
  closeDatePicker();
  loadReport();
});

function rangeForPeriod() {
  const period = $("report-period").value;
  const value = $("report-date").value;
  if (period === "day") {
    const start = new Date(`${value}T00:00:00`);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return [start.toISOString(), end.toISOString()];
  }
  if (period === "month") {
    const [year, month] = value.split("-").map(Number);
    return [new Date(year, month - 1, 1).toISOString(), new Date(year, month, 1).toISOString()];
  }
  const { monday } = getWeekBoundsFromString(value);
  const end = new Date(monday);
  end.setDate(end.getDate() + 7);
  return [monday.toISOString(), end.toISOString()];
}

$("report-branch-trigger").addEventListener("click", () => {
  const options = [{ value: "", label: "Semua cabang" }, ...branches.map((b) => ({ value: b.id, label: b.name, sublabel: b.address || "" }))];
  openOptionPicker({
    title: "Filter cabang",
    options,
    selectedValue: $("report-branch").value,
    onSelect: (value) => {
      setBranchFilterValue("report-branch", "report-branch-trigger", value);
      refreshReportPackageOptions();
      loadReport();
    }
  });
});

$("report-package-trigger").addEventListener("click", () => {
  const options = getReportPackageOptions();
  openOptionPicker({
    title: "Filter paket",
    options,
    selectedValue: $("report-package").value,
    onSelect: (value) => {
      setOptionFieldValue("report-package", "report-package-trigger", options, value, "Semua paket");
      loadReport();
    }
  });
});

$("report-period-trigger").addEventListener("click", () => {
  openOptionPicker({
    title: "Pilih periode",
    options: PERIOD_OPTIONS,
    selectedValue: $("report-period").value,
    onSelect: (value) => {
      setOptionFieldValue("report-period", "report-period-trigger", PERIOD_OPTIONS, value);
      updateDateInput();
      loadReport();
    }
  });
});

$("load-report").addEventListener("click", loadReport);

async function loadReport() {
  $("report-error").textContent = "";
  if (!$("report-date").value) updateDateInput();
  const [start, end] = rangeForPeriod();
  let query = supabaseClient.from("transactions").select("*,branches(name),packages(name,code)").eq("owner_id", owner.id).gte("created_at", start).lt("created_at", end).order("created_at", { ascending: false });
  if ($("report-branch").value) query = query.eq("branch_id", $("report-branch").value);
  if ($("report-package").value) query = query.eq("package_id", $("report-package").value);
  const { data, error } = await query;
  if (error) {
    $("report-error").textContent = error.message;
    return;
  }
  reportRows = data || [];
  $("report-transactions").textContent = reportRows.length;
  $("report-revenue").textContent = rupiah(reportRows.reduce((sum, row) => sum + Number(row.total_price || 0), 0));
  $("report-items").textContent = Math.round(reportRows.reduce((sum, row) => sum + Number(row.item_count || 0), 0) * 100) / 100;
  $("export-excel").disabled = reportRows.length === 0;
  $("report-list").innerHTML = reportRows.map((row) => `
    <tr>
      <td>${new Date(row.created_at).toLocaleString("id-ID")}</td>
      <td>${escapeHtml(row.branches?.name || "-")}</td>
      <td>${escapeHtml(row.packages?.name || "-")}</td>
      <td>${escapeHtml(row.packages?.code || "-")}</td>
      <td>${row.item_count}</td>
      <td>${rupiah(row.total_price)}</td>
      <td>${escapeHtml(row.status)}</td>
    </tr>
  `).join("") || `<tr><td colspan="7" class="empty-cell">Tidak ada transaksi pada periode ini.</td></tr>`;
}

$("export-excel").addEventListener("click", () => {
  if (!reportRows.length) return showToast("Tidak ada data untuk diekspor.", "error");
  const rows = reportRows.map((row) => ({
    Tanggal: new Date(row.created_at).toLocaleString("id-ID"),
    Cabang: row.branches?.name || "",
    Paket: row.packages?.name || "",
    Kode: row.packages?.code || "",
    Item: Number(row.item_count || 0),
    Pendapatan: Number(row.total_price || 0),
    Status: row.status || ""
  }));
  const summary = [{
    Jumlah_transaksi: reportRows.length,
    Pendapatan: reportRows.reduce((sum, row) => sum + Number(row.total_price || 0), 0),
    Jumlah_item: reportRows.reduce((sum, row) => sum + Number(row.item_count || 0), 0)
  }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(summary), "Ringkasan");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), "Detail");
  XLSX.writeFile(workbook, `laporan-bestlaundry-${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast("File Excel berhasil diunduh.");
});

updateDateInput();
init();
