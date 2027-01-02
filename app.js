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
let reportRawRows = [];
let allShifts = [];
let selectedStatuses = [];
let customStatuses = [];
let editSelectedStatuses = [];
let editCustomStatuses = [];
let globalStatusCache = { add: [], edit: [] };
let shifts = [];
let shiftRotations = [];
let shiftOverrides = [];
let scheduleBranchId = "";
let scheduleWeekStart = null;
let rotationDraftSteps = [];
let overrideContext = null;
let preventDoubleShift = true;
let timePickerState = { hour: "07", minute: "00", onConfirm: null };
let customDatePickerMode = null;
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
  "schedule-setup": "Atur Rotasi Shift",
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
  "schedule-setup": "employees",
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
      scheduleRefresh("employees", async () => {
        await Promise.all([loadEmployees(), loadDashboard()]);
        renderScheduleView();
      });
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "shifts", filter: ownerFilter }, () => {
      scheduleRefresh("schedules", loadSchedules);
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "shift_rotations", filter: ownerFilter }, () => {
      scheduleRefresh("schedules", loadSchedules);
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "shift_overrides", filter: ownerFilter }, () => {
      scheduleRefresh("schedules", loadSchedules);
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

$("dashboard-branch-trigger").addEventListener("click", () => {
  const options = [{ value: "", label: "Semua cabang" }, ...branches.map((b) => ({ value: b.id, label: b.name, sublabel: b.address || "" }))];
  openOptionPicker({
    title: "Filter cabang grafik",
    options,
    selectedValue: $("dashboard-branch").value,
    onSelect: async (value) => {
      setBranchFilterValue("dashboard-branch", "dashboard-branch-trigger", value);
      await loadDashboardPackageChart();
    }
  });
});

async function loadDashboard() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString();
  const [{ count: employeeCount }, { data: todayRows }] = await Promise.all([
    supabaseClient.from("employees").select("*", { count: "exact", head: true }).eq("owner_id", owner.id).eq("is_active", true),
    supabaseClient.from("transactions").select("total_price, item_count").eq("owner_id", owner.id).gte("created_at", start).lt("created_at", tomorrow)
  ]);
  $("active-employees").textContent = employeeCount || 0;
  $("today-items").textContent = Math.round((todayRows || []).reduce((sum, row) => sum + Number(row.item_count || 0), 0) * 100) / 100;
  $("today-transactions").textContent = todayRows?.length || 0;
  $("today-revenue").textContent = rupiah((todayRows || []).reduce((sum, row) => sum + Number(row.total_price || 0), 0));
  await loadDashboardPackageChart();
}

async function loadDashboardPackageChart() {
  const container = $("dashboard-package-chart");
  if (!container || !owner) return;

  const branchId = $("dashboard-branch")?.value || "";
  let pkgQuery = supabaseClient.from("packages").select("id, name, code, branch_id").eq("owner_id", owner.id).not("branch_id", "is", null).order("name");
  let txQuery = supabaseClient.from("transactions").select("package_id, item_count, branch_id").eq("owner_id", owner.id);
  if (branchId) {
    pkgQuery = pkgQuery.eq("branch_id", branchId);
    txQuery = txQuery.eq("branch_id", branchId);
  }

  const [{ data: pkgRows, error: pkgErr }, { data: txRows, error: txErr }] = await Promise.all([pkgQuery, txQuery]);
  if (pkgErr || txErr) {
    container.innerHTML = `<div class="bar-chart-empty">Gagal memuat grafik: ${escapeHtml((pkgErr || txErr).message)}</div>`;
    return;
  }

  const pkgList = pkgRows || [];
  if (!pkgList.length) {
    container.innerHTML = `<div class="bar-chart-empty">Belum ada paket laundry${branchId ? " pada cabang ini" : ""}.</div>`;
    return;
  }

  const pkgById = new Map(pkgList.map((p) => [p.id, p]));
  const bucketMap = new Map();

  // Daftarkan semua paket agar paket dengan 0 item tetap muncul di sumbu X
  pkgList.forEach((p) => {
    const key = branchId ? p.id : p.name.trim().toLowerCase();
    if (!bucketMap.has(key)) {
      bucketMap.set(key, { label: p.name.trim(), totalItems: 0 });
    }
  });

  (txRows || []).forEach((tx) => {
    const pkg = pkgById.get(tx.package_id);
    if (!pkg) return;
    const key = branchId ? pkg.id : pkg.name.trim().toLowerCase();
    const bucket = bucketMap.get(key);
    if (bucket) {
      bucket.totalItems += Number(tx.item_count || 0);
    }
  });

  const series = Array.from(bucketMap.values())
    .map((item) => ({
      label: item.label,
      value: Math.round(item.totalItems * 100) / 100
    }))
    .filter((item) => item.value >= 1);

  if (!series.length) {
    container.innerHTML = `<div class="bar-chart-empty">Belum ada paket dengan jumlah item ≥ 1${branchId ? " pada cabang ini" : ""}.</div>`;
    return;
  }

  renderDashboardBarChart(container, series);
}

function renderDashboardBarChart(container, series) {
  const maxVal = Math.max(...series.map((d) => d.value), 0);
  const niceMax = maxVal <= 0 ? 5 : Math.ceil(maxVal * 1.15);
  const tickCount = 5;

  const padLeft = 52;
  const padRight = 20;
  const padTop = 32;
  const padBottom = 64;
  const barSlot = 86;
  const plotW = Math.max(460, series.length * barSlot);
  const plotH = 220;
  const totalW = padLeft + plotW + padRight;
  const totalH = padTop + plotH + padBottom;

  let gridHtml = "";
  for (let i = 0; i <= tickCount; i++) {
    const val = (niceMax / tickCount) * i;
    const displayVal = Number.isInteger(val) ? String(val) : val.toFixed(1).replace(/\.0$/, "");
    const y = padTop + plotH - (val / niceMax) * plotH;
    gridHtml += `<line class="bar-chart-gridline" x1="${padLeft}" y1="${y}" x2="${padLeft + plotW}" y2="${y}" />`;
    gridHtml += `<text class="bar-chart-y-label" x="${padLeft - 10}" y="${y + 4}">${escapeHtml(displayVal)}</text>`;
  }

  const slotW = plotW / series.length;
  const barW = Math.min(48, Math.max(20, slotW * 0.56));
  let barsHtml = "";
  series.forEach((item, idx) => {
    const centerX = padLeft + idx * slotW + slotW / 2;
    const barH = maxVal > 0 ? Math.max(item.value > 0 ? 3 : 0, (item.value / niceMax) * plotH) : 0;
    const x = centerX - barW / 2;
    const y = padTop + plotH - barH;
    const shortLabel = item.label.length > 14 ? `${item.label.slice(0, 12)}…` : item.label;
    const valueText = Number.isInteger(item.value) ? String(item.value) : String(item.value);

    barsHtml += `
      <g>
        <title>${escapeHtml(item.label)}: ${escapeHtml(valueText)} item</title>
        <rect class="bar-chart-bar" x="${x}" y="${y}" width="${barW}" height="${barH}" rx="6" ry="6" />
        <text class="bar-chart-value" x="${centerX}" y="${Math.max(padTop - 8, y - 7)}">${escapeHtml(valueText)}</text>
        <text class="bar-chart-x-label" x="${centerX}" y="${padTop + plotH + 20}">${escapeHtml(shortLabel)}</text>
      </g>
    `;
  });

  container.style.minWidth = `${Math.min(totalW, Math.max(360, series.length * 76 + padLeft + padRight))}px`;
  container.innerHTML = `
    <svg class="bar-chart-svg" viewBox="0 0 ${totalW} ${totalH}" role="img" aria-label="Grafik jumlah item per paket laundry">
      ${gridHtml}
      <line class="bar-chart-axis-line" x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" />
      <line class="bar-chart-axis-line" x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" />
      ${barsHtml}
      <text class="bar-chart-axis-title" x="${padLeft + plotW / 2}" y="${totalH - 12}" text-anchor="middle">Paket Laundry</text>
      <text class="bar-chart-axis-title" transform="translate(16 ${padTop + plotH / 2}) rotate(-90)" text-anchor="middle">Banyak Item</text>
    </svg>
  `;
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
  const prevDashboardBranch = $("dashboard-branch").value;

  const defaultBranchId = branches[0]?.id || "";
  setBranchFieldValue("employee-branch", "employee-branch-trigger", branches.some((b) => b.id === prevEmpBranch) ? prevEmpBranch : defaultBranchId);
  setBranchFieldValue("edit-employee-branch", "edit-employee-branch-trigger", branches.some((b) => b.id === prevEditEmpBranch) ? prevEditEmpBranch : defaultBranchId);
  setBranchFieldValue("package-branch", "package-branch-trigger", branches.some((b) => b.id === prevPkgBranch) ? prevPkgBranch : defaultBranchId);
  setBranchFieldValue("edit-package-branch", "edit-package-branch-trigger", branches.some((b) => b.id === prevEditPkgBranch) ? prevEditPkgBranch : defaultBranchId);
  setBranchFilterValue("package-list-branch", "package-list-branch-trigger", branches.some((b) => b.id === prevPkgListBranch) ? prevPkgListBranch : "");
  setBranchFilterValue("report-branch", "report-branch-trigger", branches.some((b) => b.id === prevReportBranch) ? prevReportBranch : "");
  setBranchFilterValue("dashboard-branch", "dashboard-branch-trigger", branches.some((b) => b.id === prevDashboardBranch) ? prevDashboardBranch : "");
  scheduleBranchId = branches.some((b) => b.id === scheduleBranchId) ? scheduleBranchId : defaultBranchId;
  setBranchFieldValue("schedule-branch", "schedule-branch-trigger", scheduleBranchId);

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

  const { data: allShiftData } = await supabaseClient
    .from("shifts")
    .select("*")
    .eq("owner_id", owner.id)
    .order("start_time")
    .order("name");
  allShifts = allShiftData || [];
  refreshReportShiftOptions();

  await loadGlobalStatuses($("package-branch").value);
  await loadPackages();
  await loadSchedules();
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

function setPackageFlatMode(target, isFlat) {
  const isEdit = target === "edit";
  const toggleBtn = $(isEdit ? "edit-package-flat-toggle" : "package-flat-toggle");
  const hiddenInput = $(isEdit ? "edit-package-is-flat" : "package-is-flat");
  const durationWrap = $(isEdit ? "edit-duration-wrap" : "add-duration-wrap");
  const unitWrap = $(isEdit ? "edit-duration-unit-wrap" : "add-duration-unit-wrap");
  const durationInput = $(isEdit ? "edit-package-duration" : "package-duration");

  toggleBtn.classList.toggle("on", isFlat);
  toggleBtn.setAttribute("aria-checked", isFlat ? "true" : "false");
  hiddenInput.value = isFlat ? "true" : "false";
  durationWrap.classList.toggle("hidden", isFlat);
  unitWrap.classList.toggle("hidden", isFlat);
  durationInput.required = !isFlat;
}

$("package-flat-toggle").addEventListener("click", () => {
  const current = $("package-is-flat").value === "true";
  setPackageFlatMode("add", !current);
});

$("edit-package-flat-toggle").addEventListener("click", () => {
  const current = $("edit-package-is-flat").value === "true";
  setPackageFlatMode("edit", !current);
});

$("open-package-add").addEventListener("click", async () => {
  $("package-add-error").textContent = "";
  $("package-form").reset();
  const branchId = branches[0]?.id || "";
  setBranchFieldValue("package-branch", "package-branch-trigger", branchId);
  setOptionFieldValue("package-duration-unit", "package-duration-unit-trigger", DURATION_UNIT_OPTIONS, "hours");
  setPackageFlatMode("add", false);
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
  const isFlat = Boolean(pkg.is_flat);
  $("edit-package-duration").value = isFlat ? "" : Number(pkg.duration_value || 1);
  setOptionFieldValue("edit-package-duration-unit", "edit-package-duration-unit-trigger", DURATION_UNIT_OPTIONS, pkg.duration_unit || "hours");
  setPackageFlatMode("edit", isFlat);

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
    const isFlat = $("package-is-flat").value === "true";
    const res = await callEdgeFunction("manage-package", {
      action: "create",
      branch_id: branchId,
      name,
      price: Number(form.get("price")),
      is_flat: isFlat,
      duration: isFlat ? null : Number(form.get("duration")),
      duration_unit: isFlat ? null : form.get("duration_unit"),
      statuses
    });
    if (!res.ok) return $("package-add-error").textContent = res.error || "Gagal membuat paket.";
    formEl.reset();
    setPackageFlatMode("add", false);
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
    const isFlat = $("edit-package-is-flat").value === "true";
    const res = await callEdgeFunction("manage-package", {
      action: "update",
      package_id: packageId,
      branch_id: branchId,
      name,
      price: Number(form.get("price")),
      is_flat: isFlat,
      duration: isFlat ? null : Number(form.get("duration")),
      duration_unit: isFlat ? null : form.get("duration_unit"),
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
      <td>${row.is_flat ? `<span class="status-badge active">Flat</span>` : `${row.duration_value} ${row.duration_unit === "hours" ? "jam" : "hari"}`}</td>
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
  customDatePickerMode = null;
  $("date-picker-modal").classList.add("hidden");
}

function renderDatePickerBody() {
  const period = customDatePickerMode ? "day" : $("report-period").value;
  const selectedVal = customDatePickerMode ? customDatePickerMode.selectedIso : $("report-date").value;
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

  $("date-picker-body").querySelectorAll("[data-pick-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (customDatePickerMode) {
        const picked = btn.dataset.pickDate;
        const cb = customDatePickerMode.onSelect;
        customDatePickerMode = null;
        closeDatePicker();
        cb(picked);
        return;
      }
      setReportDateValue(period === "week" ? btn.dataset.pickWeek : btn.dataset.pickDate);
      closeDatePicker();
      loadReport();
    });
  });
}

function openSingleDatePicker({ title = "Pilih tanggal", selectedIso = "", onSelect }) {
  const now = new Date();
  if (selectedIso && /^\d{4}-\d{2}-\d{2}$/.test(selectedIso)) {
    const [y, m] = selectedIso.split("-").map(Number);
    pickerViewYear = y;
    pickerViewMonth = m - 1;
  } else {
    pickerViewYear = now.getFullYear();
    pickerViewMonth = now.getMonth();
  }
  customDatePickerMode = { selectedIso, onSelect };
  $("date-picker-title").textContent = title;
  $("date-picker-today").textContent = "Hari ini";
  renderDatePickerBody();
  $("date-picker-modal").classList.remove("hidden");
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
  if (customDatePickerMode) {
    const today = toIsoDate(new Date());
    const cb = customDatePickerMode.onSelect;
    customDatePickerMode = null;
    closeDatePicker();
    cb(today);
    return;
  }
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

function timeToMinutes(hhmm) {
  const [h = 0, m = 0] = String(hhmm || "00:00").split(":").map(Number);
  return h * 60 + m;
}

function formatTimeHHMM(isoString) {
  if (!isoString) return "-";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "-";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatDateOnlyID(isoString) {
  if (!isoString) return "-";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "-";
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

function matchShiftForTransaction(tx, branchShifts) {
  if (!branchShifts || !branchShifts.length) return null;
  // Jika sudah selesai, gunakan Jam Selesai (completed_at). Jika belum, gunakan Jam Masuk (created_at).
  const refIso = tx.completed_at || tx.created_at;
  if (!refIso) return null;
  const d = new Date(refIso);
  if (Number.isNaN(d.getTime())) return null;
  const refMin = d.getHours() * 60 + d.getMinutes();

  return branchShifts.find((s) => {
    const startMin = timeToMinutes(s.start_time);
    const endMin = timeToMinutes(s.end_time);
    if (startMin === endMin) return true;
    if (startMin < endMin) return refMin >= startMin && refMin < endMin;
    return refMin >= startMin || refMin < endMin;
  }) || null;
}

function sanitizeSheetName(name, usedNames) {
  let clean = String(name || "Shift")
    .replace(/[\\/?*[\]:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) clean = "Shift";
  clean = clean.slice(0, 31).trim();
  let candidate = clean;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` ${counter}`;
    candidate = `${clean.slice(0, 31 - suffix.length).trim()}${suffix}`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function sanitizeFileName(name) {
  return String(name || "")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getReportShiftOptions() {
  const branchId = $("report-branch").value;
  const filtered = allShifts.filter((s) => !branchId || s.branch_id === branchId);
  const seen = new Set();
  const options = [{ value: "", label: "Semua shift" }];
  filtered.forEach((s) => {
    const key = branchId ? s.id : s.name.trim().toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    options.push({
      value: branchId ? s.id : `name:${s.name.trim().toLowerCase()}`,
      label: s.name,
      sublabel: branchId ? `${s.start_time} – ${s.end_time}` : ""
    });
  });
  return options;
}

function refreshReportShiftOptions() {
  const prevValue = $("report-shift").value;
  const options = getReportShiftOptions();
  const valid = options.some((opt) => opt.value === prevValue) ? prevValue : "";
  setOptionFieldValue("report-shift", "report-shift-trigger", options, valid, "Semua shift");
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
      refreshReportShiftOptions();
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

$("report-shift-trigger").addEventListener("click", () => {
  const options = getReportShiftOptions();
  openOptionPicker({
    title: "Filter shift",
    options,
    selectedValue: $("report-shift").value,
    onSelect: (value) => {
      setOptionFieldValue("report-shift", "report-shift-trigger", options, value, "Semua shift");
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

$("report-filter-toggle").addEventListener("click", () => {
  const toggle = $("report-filter-toggle");
  const panel = $("report-filter-panel");
  const expanded = toggle.getAttribute("aria-expanded") === "true";
  toggle.setAttribute("aria-expanded", expanded ? "false" : "true");
  panel.classList.toggle("hidden", expanded);
});

function updateReportFilterSummary() {
  const el = $("report-filter-summary");
  if (!el) return;
  const branchText = $("report-branch-trigger")?.textContent || "Semua cabang";
  const packageText = $("report-package-trigger")?.textContent || "Semua paket";
  const shiftText = $("report-shift-trigger")?.textContent || "Semua shift";
  const dateText = $("report-date-trigger")?.textContent || "";
  el.textContent = [branchText, packageText, shiftText, dateText].filter(Boolean).join(" · ");
}

$("load-report").addEventListener("click", loadReport);

async function loadReport() {
  $("report-error").textContent = "";
  if (!$("report-date").value) updateDateInput();
  updateReportFilterSummary();
  const [start, end] = rangeForPeriod();

  const [txRes, shiftRes] = await Promise.all([
    (() => {
      let query = supabaseClient
        .from("transactions")
        .select("*,branches(name),packages(name,code)")
        .eq("owner_id", owner.id)
        .gte("created_at", start)
        .lt("created_at", end)
        .order("created_at", { ascending: false });
      if ($("report-branch").value) query = query.eq("branch_id", $("report-branch").value);
      if ($("report-package").value) query = query.eq("package_id", $("report-package").value);
      return query;
    })(),
    supabaseClient
      .from("shifts")
      .select("*")
      .eq("owner_id", owner.id)
      .order("start_time")
      .order("name")
  ]);

  if (txRes.error) {
    $("report-error").textContent = txRes.error.message;
    return;
  }
  if (!shiftRes.error) {
    allShifts = shiftRes.data || [];
    refreshReportShiftOptions();
  }

  const rawRows = txRes.data || [];
  reportRawRows = rawRows.map((row) => {
    const branchShifts = allShifts.filter((s) => s.branch_id === row.branch_id);
    const matchedShift = matchShiftForTransaction(row, branchShifts);
    return {
      ...row,
      matched_shift_id: matchedShift?.id || "",
      matched_shift_name: matchedShift?.name || "Tanpa Shift"
    };
  });

  const shiftFilter = $("report-shift").value;
  reportRows = reportRawRows.filter((row) => {
    if (!shiftFilter) return true;
    if (shiftFilter.startsWith("name:")) {
      const targetName = shiftFilter.slice(5);
      return row.matched_shift_name.trim().toLowerCase() === targetName;
    }
    return row.matched_shift_id === shiftFilter;
  });

  $("report-transactions").textContent = reportRows.length;
  $("report-revenue").textContent = rupiah(reportRows.reduce((sum, row) => sum + Number(row.total_price || 0), 0));
  $("report-items").textContent = Math.round(reportRows.reduce((sum, row) => sum + Number(row.item_count || 0), 0) * 100) / 100;

  const hasExportable = reportRawRows.some((row) => Boolean(row.completed_at));
  $("export-excel").disabled = !hasExportable;

  $("report-list").innerHTML = reportRows.map((row) => `
    <tr>
      <td>${escapeHtml(formatDateOnlyID(row.completed_at || row.created_at))}</td>
      <td>${escapeHtml(formatTimeHHMM(row.created_at))}</td>
      <td>${escapeHtml(formatTimeHHMM(row.completed_at))}</td>
      <td>${escapeHtml(row.matched_shift_name)}</td>
      <td>${escapeHtml(row.branches?.name || "-")}</td>
      <td>${escapeHtml(row.packages?.name || "-")}</td>
      <td>${escapeHtml(row.packages?.code || "-")}</td>
      <td>${row.item_count}</td>
      <td>${rupiah(row.total_price)}</td>
      <td>${escapeHtml(row.status)}</td>
    </tr>
  `).join("") || `<tr><td colspan="10" class="empty-cell">Tidak ada transaksi pada filter ini.</td></tr>`;
}

function buildShiftWorksheet(rows) {
  const dataRows = rows.map((row) => ({
    Tanggal: formatDateOnlyID(row.completed_at || row.created_at),
    "Jam Masuk": formatTimeHHMM(row.created_at),
    "Jam Selesai": formatTimeHHMM(row.completed_at),
    Cabang: row.branches?.name || "",
    Paket: row.packages?.name || "",
    Kode: row.packages?.code || "",
    Item: Number(row.item_count || 0),
    Pendapatan: Number(row.total_price || 0)
  }));

  const totalRevenue = rows.reduce((sum, row) => sum + Number(row.total_price || 0), 0);
  const totalItems = Math.round(rows.reduce((sum, row) => sum + Number(row.item_count || 0), 0) * 100) / 100;

  dataRows.push({
    Tanggal: "TOTAL",
    "Jam Masuk": "",
    "Jam Selesai": "",
    Cabang: "",
    Paket: "",
    Kode: "",
    Item: totalItems,
    Pendapatan: totalRevenue
  });

  return XLSX.utils.json_to_sheet(dataRows, {
    header: ["Tanggal", "Jam Masuk", "Jam Selesai", "Cabang", "Paket", "Kode", "Item", "Pendapatan"]
  });
}

function escapeXml(str) {
  return String(str ?? "").replace(/[<>&'"]/g, (ch) => ({
    "<": "&lt;",
    ">": "&gt;",
    "&": "&amp;",
    "'": "&apos;",
    '"': "&quot;"
  }[ch]));
}

function buildBarChartDataRows(rows) {
  const map = new Map();
  rows.forEach((row) => {
    const label = String(row.packages?.name || "Tanpa Paket").trim();
    const key = label.toLowerCase();
    if (!map.has(key)) map.set(key, { label, items: 0 });
    map.get(key).items += Number(row.item_count || 0);
  });

  const series = Array.from(map.values())
    .map((item) => ({
      Paket: item.label,
      "Banyak Item": Math.round(item.items * 100) / 100
    }))
    .filter((item) => item["Banyak Item"] >= 1)
    .sort((a, b) => b["Banyak Item"] - a["Banyak Item"]);

  return series;
}

async function exportWorkbookWithBarChart(workbook, fileName, chartSheetIndex, chartSheetName, chartRowCount, chartTitle) {
  if (!window.JSZip || chartRowCount < 1) {
    XLSX.writeFile(workbook, fileName);
    return;
  }

  const xlsxBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  const zip = await window.JSZip.loadAsync(xlsxBuffer);
  const sheetPath = `xl/worksheets/sheet${chartSheetIndex}.xml`;
  const sheetXmlFile = zip.file(sheetPath);
  if (!sheetXmlFile) {
    XLSX.writeFile(workbook, fileName);
    return;
  }

  const lastRow = chartRowCount + 1;
  const escapedSheet = escapeXml(`'${chartSheetName.replace(/'/g, "''")}'`);
  const escapedTitle = escapeXml(chartTitle);

  const chartXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:lang val="id-ID"/>
  <c:chart>
    <c:title>
      <c:tx>
        <c:rich>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p>
            <a:pPr><a:defRPr b="1" sz="1300"/></a:pPr>
            <a:r><a:rPr lang="id-ID" b="1" sz="1300"/><a:t>${escapedTitle}</a:t></a:r>
          </a:p>
        </c:rich>
      </c:tx>
      <c:overlay val="0"/>
    </c:title>
    <c:plotArea>
      <c:layout/>
      <c:barChart>
        <c:barDir val="col"/>
        <c:grouping val="clustered"/>
        <c:varyColors val="0"/>
        <c:ser>
          <c:idx val="0"/>
          <c:order val="0"/>
          <c:tx>
            <c:strRef>
              <c:f>${escapedSheet}!$B$1</c:f>
            </c:strRef>
          </c:tx>
          <c:spPr>
            <a:solidFill><a:srgbClr val="0F6285"/></a:solidFill>
            <a:ln><a:noFill/></a:ln>
          </c:spPr>
          <c:dLbls>
            <c:showLegendKey val="0"/>
            <c:showVal val="1"/>
            <c:showCatName val="0"/>
            <c:showSerName val="0"/>
            <c:showPercent val="0"/>
          </c:dLbls>
          <c:cat>
            <c:strRef>
              <c:f>${escapedSheet}!$A$2:$A$${lastRow}</c:f>
            </c:strRef>
          </c:cat>
          <c:val>
            <c:numRef>
              <c:f>${escapedSheet}!$B$2:$B$${lastRow}</c:f>
            </c:numRef>
          </c:val>
        </c:ser>
        <c:axId val="1001"/>
        <c:axId val="1002"/>
      </c:barChart>
      <c:catAx>
        <c:axId val="1001"/>
        <c:scaling><c:orientation val="minMax"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="b"/>
        <c:title>
          <c:tx>
            <c:rich>
              <a:bodyPr/><a:lstStyle/>
              <a:p><a:r><a:rPr lang="id-ID" sz="1000" b="1"/><a:t>Paket Laundry</a:t></a:r></a:p>
            </c:rich>
          </c:tx>
          <c:overlay val="0"/>
        </c:title>
        <c:tickLblPos val="nextTo"/>
        <c:crossAx val="1002"/>
        <c:crosses val="autoZero"/>
      </c:catAx>
      <c:valAx>
        <c:axId val="1002"/>
        <c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="l"/>
        <c:majorGridlines/>
        <c:title>
          <c:tx>
            <c:rich>
              <a:bodyPr/><a:lstStyle/>
              <a:p><a:r><a:rPr lang="id-ID" sz="1000" b="1"/><a:t>Banyak Item</a:t></a:r></a:p>
            </c:rich>
          </c:tx>
          <c:overlay val="0"/>
        </c:title>
        <c:tickLblPos val="nextTo"/>
        <c:crossAx val="1001"/>
        <c:crosses val="autoZero"/>
        <c:crossBetween val="between"/>
      </c:valAx>
    </c:plotArea>
    <c:legend>
      <c:legendPos val="b"/>
      <c:overlay val="0"/>
    </c:legend>
    <c:plotVisOnly val="1"/>
  </c:chart>
</c:chartSpace>`;

  const drawingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>13</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>20</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr>
        <xdr:cNvPr id="2" name="Bar Chart Paket"/>
        <xdr:cNvGraphicFramePr/>
      </xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>
        </a:graphicData>
      </a:graphic>
    </xdr:graphicFrame>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
</xdr:wsDr>`;

  const drawingRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>`;

  const sheetRelsPath = `xl/worksheets/_rels/sheet${chartSheetIndex}.xml.rels`;
  const sheetRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`;

  let sheetXml = await sheetXmlFile.async("string");
  if (!sheetXml.includes('xmlns:r=')) {
    sheetXml = sheetXml.replace(
      "<worksheet ",
      '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    );
  }
  sheetXml = sheetXml.replace("</worksheet>", '<drawing r:id="rId1"/></worksheet>');

  let contentTypesXml = await zip.file("[Content_Types].xml").async("string");
  const drawingOverride = '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>';
  const chartOverride = '<Override PartName="/xl/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>';
  if (!contentTypesXml.includes("/xl/drawings/drawing1.xml")) {
    contentTypesXml = contentTypesXml.replace("</Types>", `${drawingOverride}${chartOverride}</Types>`);
  }

  zip.file(sheetPath, sheetXml);
  zip.file(sheetRelsPath, sheetRelsXml);
  zip.file("xl/drawings/drawing1.xml", drawingXml);
  zip.file("xl/drawings/_rels/drawing1.xml.rels", drawingRelsXml);
  zip.file("xl/charts/chart1.xml", chartXml);
  zip.file("[Content_Types].xml", contentTypesXml);

  const blob = await zip.generateAsync({
    type: "blob",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("export-excel").addEventListener("click", () => {
  // Hanya export transaksi yang sudah selesai (status selesai / completed_at terisi)
  // Export mengikuti filter periode aktif, tapi mengabaikan filter shift (semua shift ikut diekspor per cabang).
  const finishedRows = reportRawRows.filter((row) => Boolean(row.completed_at));
  if (!finishedRows.length) {
    return showToast("Tidak ada transaksi selesai untuk diekspor pada periode ini.", "error");
  }

  const selectedBranchId = $("report-branch").value;
  const targetBranches = selectedBranchId
    ? branches.filter((b) => b.id === selectedBranchId)
    : branches.filter((b) => finishedRows.some((r) => r.branch_id === b.id));

  if (!targetBranches.length) {
    return showToast("Cabang tidak ditemukan untuk diekspor.", "error");
  }

  const periodLabel = $("report-date-trigger")?.textContent || new Date().toISOString().slice(0, 10);
  let exportedCount = 0;

  targetBranches.forEach((branchObj, idx) => {
    const branchRows = finishedRows.filter((r) => r.branch_id === branchObj.id);
    if (!branchRows.length && !selectedBranchId) return;

    const branchShifts = allShifts
      .filter((s) => s.branch_id === branchObj.id)
      .sort((a, b) => timeToMinutes(a.start_time) - timeToMinutes(b.start_time) || a.name.localeCompare(b.name));

    const workbook = XLSX.utils.book_new();
    const usedSheetNames = new Set();

    branchShifts.forEach((shift) => {
      const shiftRows = branchRows.filter((r) => r.matched_shift_id === shift.id);
      const sheetName = sanitizeSheetName(shift.name, usedSheetNames);
      XLSX.utils.book_append_sheet(workbook, buildShiftWorksheet(shiftRows), sheetName);
    });

    const unmatchedRows = branchRows.filter((r) => !branchShifts.some((s) => s.id === r.matched_shift_id));
    if (unmatchedRows.length || !branchShifts.length) {
      const fallbackName = sanitizeSheetName("Tanpa Shift", usedSheetNames);
      XLSX.utils.book_append_sheet(workbook, buildShiftWorksheet(unmatchedRows), fallbackName);
    }

    // Tambahkan sheet Bar Chart (mengikuti periode aktif & paket dengan item >= 1)
    const chartDataRows = buildBarChartDataRows(branchRows);
    const chartSheetName = sanitizeSheetName("Bar Chart", usedSheetNames);
    const chartWs = XLSX.utils.json_to_sheet(chartDataRows, { header: ["Paket", "Banyak Item"] });
    chartWs["!cols"] = [{ wch: 24 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(workbook, chartWs, chartSheetName);
    const chartSheetIndex = workbook.SheetNames.length;

    const laundryName = branchObj.laundry_name || laundry?.name || "BestLaundry";
    const fileName = `${sanitizeFileName(laundryName)} - ${sanitizeFileName(branchObj.name)} - ${sanitizeFileName(periodLabel)}.xlsx`;
    const chartTitle = `Item per Paket - ${branchObj.name} (${periodLabel})`;

    setTimeout(() => {
      exportWorkbookWithBarChart(workbook, fileName, chartSheetIndex, chartSheetName, chartDataRows.length, chartTitle)
        .catch(() => XLSX.writeFile(workbook, fileName));
    }, idx * 300);
    exportedCount += 1;
  });

  showToast(exportedCount > 1 ? `${exportedCount} file Excel per cabang berhasil diunduh.` : "File Excel berhasil diunduh.");
});

/* ===========================================================
   JADWAL KERJA KARYAWAN (Rotasi Siklus Otomatis + Override)
   =========================================================== */

const DAY_NAMES_FULL = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const TIME_HOURS = Array.from({ length: 24 }, (_, i) => pad2(i));
const TIME_MINUTES = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"];

function getMondayOfDate(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  const diff = (day === 0 ? -6 : 1 - day);
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function diffDaysIso(fromIso, toIso) {
  const [fy, fm, fd] = fromIso.split("-").map(Number);
  const [ty, tm, td] = toIso.split("-").map(Number);
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.round((b - a) / 86400000);
}

function formatShortDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "Pilih tanggal";
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTH_SHORT[m - 1]} ${y}`;
}

function setEmployeeSubtab(tabKey) {
  document.querySelectorAll("[data-emp-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.empTab === tabKey);
  });
  $("employees-tab-list").classList.toggle("hidden", tabKey !== "list");
  $("employees-tab-schedule").classList.toggle("hidden", tabKey !== "schedule");
  if (tabKey === "schedule") {
    loadSchedules();
  }
}

document.querySelectorAll("[data-emp-tab]").forEach((btn) => {
  btn.addEventListener("click", () => setEmployeeSubtab(btn.dataset.empTab));
});

$("schedule-branch-trigger").addEventListener("click", () => {
  openBranchPicker("schedule-branch", "schedule-branch-trigger", async (branchId) => {
    scheduleBranchId = branchId;
    await loadSchedules();
  });
});

$("schedule-prev-week").addEventListener("click", () => {
  if (!scheduleWeekStart) scheduleWeekStart = getMondayOfDate(new Date());
  scheduleWeekStart.setDate(scheduleWeekStart.getDate() - 7);
  renderScheduleView();
});

$("schedule-next-week").addEventListener("click", () => {
  if (!scheduleWeekStart) scheduleWeekStart = getMondayOfDate(new Date());
  scheduleWeekStart.setDate(scheduleWeekStart.getDate() + 7);
  renderScheduleView();
});

$("schedule-this-week").addEventListener("click", () => {
  scheduleWeekStart = getMondayOfDate(new Date());
  renderScheduleView();
});

async function loadSchedules() {
  if (!owner) return;
  $("schedule-error").textContent = "";
  if (!scheduleWeekStart) scheduleWeekStart = getMondayOfDate(new Date());

  const targetBranch = scheduleBranchId || branches[0]?.id || "";
  if (!targetBranch) {
    shifts = [];
    shiftRotations = [];
    shiftOverrides = [];
    renderScheduleView();
    return;
  }
  scheduleBranchId = targetBranch;
  setBranchFieldValue("schedule-branch", "schedule-branch-trigger", scheduleBranchId);
  const currentBranchObj = branches.find((b) => b.id === scheduleBranchId);
  preventDoubleShift = currentBranchObj?.prevent_double_shift !== false;
  syncAntiConflictToggleUI();

  const [shiftsRes, rotRes, ovrRes] = await Promise.all([
    supabaseClient.from("shifts").select("*").eq("owner_id", owner.id).eq("branch_id", scheduleBranchId).order("start_time").order("name"),
    supabaseClient.from("shift_rotations").select("*").eq("owner_id", owner.id).eq("branch_id", scheduleBranchId).order("step_order"),
    supabaseClient.from("shift_overrides").select("*").eq("owner_id", owner.id).eq("branch_id", scheduleBranchId)
  ]);

  if (shiftsRes.error) {
    $("schedule-error").textContent = shiftsRes.error.message;
    return;
  }
  shifts = shiftsRes.data || [];
  shiftRotations = rotRes.data || [];
  shiftOverrides = ovrRes.data || [];
  renderScheduleView();
}

function getBranchActiveEmployees(branchId) {
  return employeesData.filter((emp) => emp.branch_id === branchId && emp.is_active);
}

function getEmployeeNamesByIds(ids) {
  const arr = Array.isArray(ids) ? ids : [];
  return arr
    .map((id) => employeesData.find((emp) => emp.id === id)?.name)
    .filter(Boolean);
}

function getScheduledForDate(shift, isoDate) {
  const override = shiftOverrides.find((o) => o.shift_id === shift.id && o.work_date === isoDate);
  if (override) {
    return {
      isOverride: true,
      stepOrder: null,
      employeeIds: Array.isArray(override.employee_ids) ? override.employee_ids : [],
      override
    };
  }
  const steps = shiftRotations
    .filter((r) => r.shift_id === shift.id)
    .sort((a, b) => a.step_order - b.step_order);
  if (!steps.length) {
    return { isOverride: false, stepOrder: null, employeeIds: [], override: null };
  }
  const startIso = shift.cycle_start_date || isoDate;
  const diff = diffDaysIso(startIso, isoDate);
  const idx = ((diff % steps.length) + steps.length) % steps.length;
  const step = steps[idx];
  return {
    isOverride: false,
    stepOrder: step.step_order,
    employeeIds: Array.isArray(step.employee_ids) ? step.employee_ids : [],
    override: null
  };
}

function renderScheduleView() {
  if (!scheduleWeekStart) scheduleWeekStart = getMondayOfDate(new Date());
  const branchSelected = Boolean(scheduleBranchId);
  $("open-shift-add").disabled = !branchSelected;
  $("open-schedule-setup").disabled = !branchSelected || !shifts.length;

  // 1. Shift summary cards
  const summaryEl = $("shift-summary-list");
  if (!branchSelected) {
    summaryEl.innerHTML = `<p class="hint">Tambahkan cabang terlebih dahulu untuk mengatur shift.</p>`;
  } else if (!shifts.length) {
    summaryEl.innerHTML = `<p class="hint">Belum ada shift di cabang ini. Klik <strong>Tambah shift</strong> untuk membuat shift pertama.</p>`;
  } else {
    summaryEl.innerHTML = shifts.map((shift) => {
      const steps = shiftRotations.filter((r) => r.shift_id === shift.id);
      const startLabel = shift.cycle_start_date ? formatShortDate(shift.cycle_start_date) : "-";
      return `
        <article class="shift-card">
          <div class="shift-card-head">
            <div>
              <div class="shift-card-title">${escapeHtml(shift.name)}</div>
              <div class="shift-card-time">${escapeHtml(shift.start_time)} – ${escapeHtml(shift.end_time)}</div>
            </div>
          </div>
          <div class="shift-card-meta">
            ${steps.length ? `Rotasi ${steps.length} kombinasi · Mulai ${escapeHtml(startLabel)}` : "Belum ada kombinasi karyawan"}
          </div>
          <div class="shift-card-actions">
            <button type="button" class="button primary compact" data-rotate-shift="${shift.id}">Atur rotasi</button>
            <button type="button" class="button secondary compact" data-edit-shift="${shift.id}">Edit</button>
            <button type="button" class="button ghost compact" data-delete-shift="${shift.id}">Hapus</button>
          </div>
        </article>
      `;
    }).join("");

    summaryEl.querySelectorAll("[data-rotate-shift]").forEach((btn) => {
      btn.addEventListener("click", () => openScheduleSetup(btn.dataset.rotateShift));
    });
    summaryEl.querySelectorAll("[data-edit-shift]").forEach((btn) => {
      btn.addEventListener("click", () => openShiftModal(btn.dataset.editShift));
    });
    summaryEl.querySelectorAll("[data-delete-shift]").forEach((btn) => {
      btn.addEventListener("click", () => confirmDeleteShift(btn.dataset.deleteShift));
    });
  }

  // 2. Weekly schedule table
  const sunday = new Date(scheduleWeekStart);
  sunday.setDate(scheduleWeekStart.getDate() + 6);
  $("schedule-week-label").textContent = `${scheduleWeekStart.getDate()} ${MONTH_SHORT[scheduleWeekStart.getMonth()]} – ${sunday.getDate()} ${MONTH_SHORT[sunday.getMonth()]} ${sunday.getFullYear()}`;

  const headEl = $("schedule-table-head");
  const bodyEl = $("schedule-table-body");

  if (!shifts.length) {
    headEl.innerHTML = `<tr><th>Tanggal</th><th>Jadwal</th></tr>`;
    bodyEl.innerHTML = `<tr><td colspan="2" class="empty-cell">Belum ada shift pada cabang ini.</td></tr>`;
    return;
  }

  headEl.innerHTML = `<tr><th>Tanggal</th>${shifts.map((s) => `<th>${escapeHtml(s.name)}<br><span class="hint">${escapeHtml(s.start_time)}–${escapeHtml(s.end_time)}</span></th>`).join("")}</tr>`;

  const todayIso = toIsoDate(new Date());
  let rowsHtml = "";
  for (let i = 0; i < 7; i++) {
    const dayDate = new Date(scheduleWeekStart);
    dayDate.setDate(scheduleWeekStart.getDate() + i);
    const iso = toIsoDate(dayDate);
    const dayName = DAY_NAMES_FULL[dayDate.getDay()];
    const isToday = iso === todayIso;
    const dateLabel = `${dayDate.getDate()} ${MONTH_SHORT[dayDate.getMonth()]}`;

    const cellsHtml = shifts.map((shift) => {
      const info = getScheduledForDate(shift, iso);
      const names = getEmployeeNamesByIds(info.employeeIds);
      const displayNames = names.length ? names.map(escapeHtml).join(", ") : `<span class="hint">Belum diatur</span>`;
      const meta = info.isOverride
        ? `<span class="override-badge">Khusus</span>`
        : info.stepOrder
          ? `Pola ${info.stepOrder}`
          : "";
      return `
        <td>
          <button type="button" class="schedule-cell-btn" data-override-shift="${shift.id}" data-override-date="${iso}">
            <span class="schedule-cell-names">${displayNames}</span>
            ${meta ? `<span class="schedule-cell-meta">${meta}</span>` : ""}
          </button>
        </td>
      `;
    }).join("");

    rowsHtml += `
      <tr class="${isToday ? "schedule-today-row" : ""}">
        <td>
          <span class="schedule-date-main">${escapeHtml(dayName)}${isToday ? " · Hari ini" : ""}</span>
          <span class="schedule-date-sub">${escapeHtml(dateLabel)}</span>
        </td>
        ${cellsHtml}
      </tr>
    `;
  }
  bodyEl.innerHTML = rowsHtml;

  bodyEl.querySelectorAll("[data-override-shift]").forEach((btn) => {
    btn.addEventListener("click", () => openOverrideModal(btn.dataset.overrideShift, btn.dataset.overrideDate));
  });
}

/* Custom Time Picker (Zero native clock picker) */
function renderTimePickerLists() {
  $("time-picker-preview").textContent = `${timePickerState.hour}:${timePickerState.minute}`;
  const hourEl = $("time-hour-list");
  const minEl = $("time-minute-list");

  hourEl.innerHTML = TIME_HOURS.map((h) => `<button type="button" class="time-option ${h === timePickerState.hour ? "selected" : ""}" data-pick-hour="${h}">${h}</button>`).join("");
  minEl.innerHTML = TIME_MINUTES.map((m) => `<button type="button" class="time-option ${m === timePickerState.minute ? "selected" : ""}" data-pick-minute="${m}">${m}</button>`).join("");

  hourEl.querySelectorAll("[data-pick-hour]").forEach((btn) => {
    btn.addEventListener("click", () => {
      timePickerState.hour = btn.dataset.pickHour;
      renderTimePickerLists();
    });
  });
  minEl.querySelectorAll("[data-pick-minute]").forEach((btn) => {
    btn.addEventListener("click", () => {
      timePickerState.minute = btn.dataset.pickMinute;
      renderTimePickerLists();
    });
  });
}

function openTimePicker(title, currentValue, onConfirm) {
  const [h = "07", m = "00"] = String(currentValue || "07:00").split(":");
  timePickerState = {
    hour: TIME_HOURS.includes(h) ? h : "07",
    minute: TIME_MINUTES.includes(m) ? m : "00",
    onConfirm
  };
  $("time-picker-title").textContent = title;
  renderTimePickerLists();
  $("time-picker-modal").classList.remove("hidden");
}

function closeTimePicker() {
  $("time-picker-modal").classList.add("hidden");
  timePickerState.onConfirm = null;
}

$("time-picker-close").addEventListener("click", closeTimePicker);
$("time-picker-cancel").addEventListener("click", closeTimePicker);
$("time-picker-modal").addEventListener("click", (e) => {
  if (e.target === $("time-picker-modal")) closeTimePicker();
});
$("time-picker-confirm").addEventListener("click", () => {
  const value = `${timePickerState.hour}:${timePickerState.minute}`;
  const cb = timePickerState.onConfirm;
  closeTimePicker();
  if (cb) cb(value);
});

/* Shift Add/Edit Modal */
function setShiftTimeField(inputId, triggerId, value) {
  $(inputId).value = value;
  $(triggerId).textContent = value;
}

function openShiftModal(shiftId = "") {
  $("shift-modal-error").textContent = "";
  const existing = shiftId ? shifts.find((s) => s.id === shiftId) : null;
  $("shift-modal-title").textContent = existing ? "Edit shift" : "Tambah shift";
  $("shift-edit-id").value = existing ? existing.id : "";
  $("shift-name").value = existing ? existing.name : "";
  setShiftTimeField("shift-start-time", "shift-start-trigger", existing ? existing.start_time : "07:00");
  setShiftTimeField("shift-end-time", "shift-end-trigger", existing ? existing.end_time : "13:00");
  $("shift-modal").classList.remove("hidden");
  setTimeout(() => $("shift-name").focus(), 40);
}

function closeShiftModal() {
  $("shift-modal").classList.add("hidden");
}

$("open-shift-add").addEventListener("click", () => openShiftModal(""));
$("shift-modal-close").addEventListener("click", closeShiftModal);
$("shift-modal-cancel").addEventListener("click", closeShiftModal);
$("shift-modal").addEventListener("click", (e) => {
  if (e.target === $("shift-modal")) closeShiftModal();
});
$("shift-start-trigger").addEventListener("click", () => {
  openTimePicker("Pilih jam mulai", $("shift-start-time").value, (val) => setShiftTimeField("shift-start-time", "shift-start-trigger", val));
});
$("shift-end-trigger").addEventListener("click", () => {
  openTimePicker("Pilih jam selesai", $("shift-end-time").value, (val) => setShiftTimeField("shift-end-time", "shift-end-trigger", val));
});

$("shift-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("shift-modal-error").textContent = "";
  const shiftId = $("shift-edit-id").value;
  const name = $("shift-name").value.trim();
  const startTime = $("shift-start-time").value;
  const endTime = $("shift-end-time").value;
  if (!name || !scheduleBranchId) return $("shift-modal-error").textContent = "Nama shift wajib diisi.";

  const button = $("shift-submit");
  setBusy(button, true, "Menyimpan...");
  try {
    if (shiftId) {
      const { error } = await supabaseClient
        .from("shifts")
        .update({ name, start_time: startTime, end_time: endTime })
        .eq("id", shiftId)
        .eq("owner_id", owner.id);
      if (error) return $("shift-modal-error").textContent = error.message;
      showToast(`Shift "${name}" diperbarui.`);
    } else {
      const { error } = await supabaseClient
        .from("shifts")
        .insert({
          owner_id: owner.id,
          branch_id: scheduleBranchId,
          name,
          start_time: startTime,
          end_time: endTime,
          cycle_start_date: toIsoDate(new Date())
        });
      if (error) return $("shift-modal-error").textContent = error.message;
      showToast(`Shift "${name}" ditambahkan.`);
    }
    closeShiftModal();
    await loadSchedules();
  } finally {
    setBusy(button, false);
  }
});

async function confirmDeleteShift(shiftId) {
  const shift = shifts.find((s) => s.id === shiftId);
  if (!shift) return;
  const confirmed = await showConfirm({
    title: "Hapus shift?",
    message: `Shift "${shift.name}" (${shift.start_time}–${shift.end_time}) beserta pola rotasinya akan dihapus.`,
    confirmText: "Ya, hapus",
    danger: true
  });
  if (!confirmed) return;
  const { error } = await supabaseClient.from("shifts").delete().eq("id", shiftId).eq("owner_id", owner.id);
  if (error) return $("schedule-error").textContent = error.message;
  await loadSchedules();
  showToast(`Shift "${shift.name}" dihapus.`);
}

/* Rotation Setup Page */
function setRotationShiftField(shiftId) {
  const options = shifts.map((s) => ({ value: s.id, label: s.name, sublabel: `${s.start_time} – ${s.end_time}` }));
  setOptionFieldValue("rotation-shift-id", "rotation-shift-trigger", options, shiftId, "Pilih shift");
}

function setRotationStartDateField(iso) {
  $("rotation-start-date").value = iso;
  $("rotation-start-date-trigger").textContent = formatShortDate(iso);
}

function loadDraftStepsForShift(shiftId) {
  const shift = shifts.find((s) => s.id === shiftId);
  setRotationStartDateField(shift?.cycle_start_date || toIsoDate(new Date()));
  const existingSteps = shiftRotations
    .filter((r) => r.shift_id === shiftId)
    .sort((a, b) => a.step_order - b.step_order);
  rotationDraftSteps = existingSteps.length
    ? existingSteps.map((s) => [...(s.employee_ids || [])])
    : [[]];
  renderRotationDraftSteps();
}

function syncAntiConflictToggleUI() {
  const btn = $("anti-conflict-toggle");
  if (!btn) return;
  btn.classList.toggle("on", preventDoubleShift);
  btn.setAttribute("aria-checked", preventDoubleShift ? "true" : "false");
}

function getOtherShiftConflictsForDate(excludeShiftId, isoDate) {
  const conflictMap = new Map();
  shifts.forEach((s) => {
    if (s.id === excludeShiftId) return;
    const info = getScheduledForDate(s, isoDate);
    (info.employeeIds || []).forEach((empId) => {
      if (!conflictMap.has(empId)) conflictMap.set(empId, []);
      conflictMap.get(empId).push(s.name);
    });
  });
  return conflictMap;
}

function findRotationConflict(shiftId, startDateIso, draftSteps) {
  if (!draftSteps.length) return null;
  const maxDays = 60;
  const [sy, sm, sd] = startDateIso.split("-").map(Number);
  for (let offset = 0; offset < maxDays; offset++) {
    const d = new Date(Date.UTC(sy, sm - 1, sd + offset));
    const iso = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    const stepIdx = offset % draftSteps.length;
    const assigned = draftSteps[stepIdx] || [];
    if (!assigned.length) continue;
    const conflictMap = getOtherShiftConflictsForDate(shiftId, iso);
    for (const empId of assigned) {
      if (conflictMap.has(empId)) {
        const empName = employeesData.find((e) => e.id === empId)?.name || "Karyawan";
        const otherShiftNames = conflictMap.get(empId).join(", ");
        return { empName, iso, otherShiftNames, stepNumber: stepIdx + 1 };
      }
    }
  }
  return null;
}

$("anti-conflict-toggle").addEventListener("click", async () => {
  if (!scheduleBranchId) return;
  const nextValue = !preventDoubleShift;
  preventDoubleShift = nextValue;
  syncAntiConflictToggleUI();

  const { error } = await supabaseClient
    .from("branches")
    .update({ prevent_double_shift: nextValue })
    .eq("id", scheduleBranchId)
    .eq("owner_id", owner.id);
  if (error) {
    preventDoubleShift = !nextValue;
    syncAntiConflictToggleUI();
    $("schedule-error").textContent = error.message;
    return;
  }
  const branchObj = branches.find((b) => b.id === scheduleBranchId);
  if (branchObj) branchObj.prevent_double_shift = nextValue;
  showToast(nextValue ? "Anti-tabrakan jadwal aktif." : "Anti-tabrakan jadwal dinonaktifkan (double shift diizinkan).");
});

function renderRotationDraftSteps() {
  const container = $("rotation-steps-list");
  const activeEmps = getBranchActiveEmployees(scheduleBranchId);
  const shiftId = $("rotation-shift-id").value;
  const startDateIso = $("rotation-start-date").value;

  if (!activeEmps.length) {
    container.innerHTML = `<p class="hint">Belum ada karyawan aktif di cabang ini. Tambahkan karyawan terlebih dahulu.</p>`;
    return;
  }

  container.innerHTML = rotationDraftSteps.map((empIds, idx) => {
    let conflictMap = new Map();
    if (preventDoubleShift && startDateIso && /^\d{4}-\d{2}-\d{2}$/.test(startDateIso)) {
      const [sy, sm, sd] = startDateIso.split("-").map(Number);
      const stepDate = new Date(Date.UTC(sy, sm - 1, sd + idx));
      const stepIso = `${stepDate.getUTCFullYear()}-${pad2(stepDate.getUTCMonth() + 1)}-${pad2(stepDate.getUTCDate())}`;
      conflictMap = getOtherShiftConflictsForDate(shiftId, stepIso);
    }

    return `
      <div class="rotation-step-card">
        <div class="rotation-step-head">
          <span class="rotation-step-title">Kombinasi ${idx + 1}</span>
          ${rotationDraftSteps.length > 1 ? `<button type="button" class="button ghost compact" data-remove-step="${idx}">Hapus</button>` : ""}
        </div>
        <div class="chips">
          ${activeEmps.map((emp) => {
            const selected = empIds.includes(emp.id);
            const otherShifts = conflictMap.get(emp.id);
            const locked = preventDoubleShift && !selected && Boolean(otherShifts);
            const note = otherShifts ? `<span class="chip-note">(${escapeHtml(otherShifts.join(", "))})</span>` : "";
            return `<button type="button" class="chip ${selected ? "selected" : ""} ${locked ? "conflict-locked" : ""}" data-step-idx="${idx}" data-emp-id="${emp.id}" ${locked ? `data-locked-reason="${escapeHtml(otherShifts.join(", "))}"` : ""}>${escapeHtml(emp.name)} ${note}</button>`;
          }).join("")}
        </div>
      </div>
    `;
  }).join("");

  container.querySelectorAll("[data-step-idx]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const idx = Number(chip.dataset.stepIdx);
      const empId = chip.dataset.empId;
      const list = rotationDraftSteps[idx];
      const pos = list.indexOf(empId);
      if (pos === -1) {
        if (chip.dataset.lockedReason) {
          const empName = activeEmps.find((e) => e.id === empId)?.name || "Karyawan";
          showToast(`${empName} sudah ada di shift ${chip.dataset.lockedReason} (anti-tabrakan aktif).`, "error");
          return;
        }
        list.push(empId);
      } else {
        list.splice(pos, 1);
      }
      renderRotationDraftSteps();
    });
  });

  container.querySelectorAll("[data-remove-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      rotationDraftSteps.splice(Number(btn.dataset.removeStep), 1);
      renderRotationDraftSteps();
    });
  });
}

function openScheduleSetup(shiftId = "") {
  $("rotation-error").textContent = "";
  const chosenId = shiftId || shifts[0]?.id || "";
  if (!chosenId) {
    $("schedule-error").textContent = "Tambahkan minimal 1 shift terlebih dahulu.";
    return;
  }
  setRotationShiftField(chosenId);
  loadDraftStepsForShift(chosenId);
  navigateTo("schedule-setup");
}

$("open-schedule-setup").addEventListener("click", () => openScheduleSetup(""));
$("schedule-setup-back").addEventListener("click", () => {
  navigateTo("employees");
  setEmployeeSubtab("schedule");
});
$("rotation-cancel").addEventListener("click", () => {
  navigateTo("employees");
  setEmployeeSubtab("schedule");
});

$("rotation-shift-trigger").addEventListener("click", () => {
  const options = shifts.map((s) => ({ value: s.id, label: s.name, sublabel: `${s.start_time} – ${s.end_time}` }));
  openOptionPicker({
    title: "Pilih shift",
    options,
    selectedValue: $("rotation-shift-id").value,
    onSelect: (shiftId) => {
      setRotationShiftField(shiftId);
      loadDraftStepsForShift(shiftId);
    }
  });
});

$("rotation-start-date-trigger").addEventListener("click", () => {
  openSingleDatePicker({
    title: "Tanggal mulai rotasi",
    selectedIso: $("rotation-start-date").value,
    onSelect: (iso) => setRotationStartDateField(iso)
  });
});

$("add-rotation-step").addEventListener("click", () => {
  rotationDraftSteps.push([]);
  renderRotationDraftSteps();
});

$("schedule-rotation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("rotation-error").textContent = "";
  const shiftId = $("rotation-shift-id").value;
  const startDate = $("rotation-start-date").value;
  if (!shiftId) return $("rotation-error").textContent = "Pilih shift terlebih dahulu.";
  if (!startDate) return $("rotation-error").textContent = "Pilih tanggal mulai rotasi.";
  if (!rotationDraftSteps.length) return $("rotation-error").textContent = "Tambahkan minimal 1 kombinasi karyawan.";

  if (preventDoubleShift) {
    const conflict = findRotationConflict(shiftId, startDate, rotationDraftSteps);
    if (conflict) {
      return $("rotation-error").textContent = `Tabrakan jadwal (anti-tabrakan aktif): ${conflict.empName} pada Pola ${conflict.stepNumber} (${formatShortDate(conflict.iso)}) sudah dijadwalkan di shift ${conflict.otherShiftNames}.`;
    }
  }

  const button = $("rotation-save");
  setBusy(button, true, "Menyimpan...");
  try {
    const { error: shiftUpdateErr } = await supabaseClient
      .from("shifts")
      .update({ cycle_start_date: startDate })
      .eq("id", shiftId)
      .eq("owner_id", owner.id);
    if (shiftUpdateErr) return $("rotation-error").textContent = shiftUpdateErr.message;

    const { error: delErr } = await supabaseClient
      .from("shift_rotations")
      .delete()
      .eq("shift_id", shiftId)
      .eq("owner_id", owner.id);
    if (delErr) return $("rotation-error").textContent = delErr.message;

    const rows = rotationDraftSteps.map((empIds, idx) => ({
      owner_id: owner.id,
      branch_id: scheduleBranchId,
      shift_id: shiftId,
      step_order: idx + 1,
      employee_ids: empIds
    }));
    const { error: insErr } = await supabaseClient.from("shift_rotations").insert(rows);
    if (insErr) return $("rotation-error").textContent = insErr.message;

    await loadSchedules();
    navigateTo("employees");
    setEmployeeSubtab("schedule");
    showToast(`Pola rotasi (${rows.length} kombinasi) berhasil disimpan.`);
  } finally {
    setBusy(button, false);
  }
});

/* Single-Day Override Modal */
function renderOverrideChips() {
  const container = $("override-employee-chips");
  const activeEmps = getBranchActiveEmployees(scheduleBranchId);
  if (!activeEmps.length) {
    container.innerHTML = `<p class="hint">Belum ada karyawan aktif di cabang ini.</p>`;
    return;
  }
  const chosen = overrideContext?.employeeIds || [];
  const conflictMap = preventDoubleShift
    ? getOtherShiftConflictsForDate(overrideContext.shiftId, overrideContext.isoDate)
    : new Map();

  container.innerHTML = activeEmps.map((emp) => {
    const selected = chosen.includes(emp.id);
    const otherShifts = conflictMap.get(emp.id);
    const locked = preventDoubleShift && !selected && Boolean(otherShifts);
    const note = otherShifts ? `<span class="chip-note">(${escapeHtml(otherShifts.join(", "))})</span>` : "";
    return `<button type="button" class="chip ${selected ? "selected" : ""} ${locked ? "conflict-locked" : ""}" data-override-emp="${emp.id}" ${locked ? `data-locked-reason="${escapeHtml(otherShifts.join(", "))}"` : ""}>${escapeHtml(emp.name)} ${note}</button>`;
  }).join("");
  container.querySelectorAll("[data-override-emp]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const id = chip.dataset.overrideEmp;
      const list = overrideContext.employeeIds;
      const pos = list.indexOf(id);
      if (pos === -1) {
        if (chip.dataset.lockedReason) {
          const empName = activeEmps.find((e) => e.id === id)?.name || "Karyawan";
          $("override-error").textContent = `${empName} sudah dijadwalkan di shift ${chip.dataset.lockedReason} pada tanggal ini.`;
          return;
        }
        $("override-error").textContent = "";
        list.push(id);
      } else {
        $("override-error").textContent = "";
        list.splice(pos, 1);
      }
      renderOverrideChips();
    });
  });
}

function openOverrideModal(shiftId, isoDate) {
  const shift = shifts.find((s) => s.id === shiftId);
  if (!shift) return;
  const info = getScheduledForDate(shift, isoDate);
  overrideContext = {
    shiftId,
    isoDate,
    existingOverrideId: info.override?.id || null,
    employeeIds: [...info.employeeIds]
  };
  $("override-error").textContent = "";
  $("override-modal-title").textContent = `${shift.name} (${shift.start_time}–${shift.end_time})`;
  $("override-modal-subtitle").textContent = `Ubah khusus tanggal ${formatShortDate(isoDate)} tanpa memengaruhi pola rotasi hari lain.`;
  $("override-reset").classList.toggle("hidden", !info.isOverride);
  renderOverrideChips();
  $("override-modal").classList.remove("hidden");
}

function closeOverrideModal() {
  $("override-modal").classList.add("hidden");
  overrideContext = null;
}

$("override-modal-close").addEventListener("click", closeOverrideModal);
$("override-cancel").addEventListener("click", closeOverrideModal);
$("override-modal").addEventListener("click", (e) => {
  if (e.target === $("override-modal")) closeOverrideModal();
});

$("override-save").addEventListener("click", async () => {
  if (!overrideContext) return;
  $("override-error").textContent = "";

  if (preventDoubleShift) {
    const conflictMap = getOtherShiftConflictsForDate(overrideContext.shiftId, overrideContext.isoDate);
    for (const empId of overrideContext.employeeIds) {
      if (conflictMap.has(empId)) {
        const empName = employeesData.find((e) => e.id === empId)?.name || "Karyawan";
        $("override-error").textContent = `Tabrakan jadwal: ${empName} sudah bertugas di shift ${conflictMap.get(empId).join(", ")} pada tanggal ini.`;
        return;
      }
    }
  }

  const button = $("override-save");
  setBusy(button, true, "Menyimpan...");
  try {
    const payload = {
      owner_id: owner.id,
      branch_id: scheduleBranchId,
      shift_id: overrideContext.shiftId,
      work_date: overrideContext.isoDate,
      employee_ids: overrideContext.employeeIds
    };
    const { error } = await supabaseClient
      .from("shift_overrides")
      .upsert(payload, { onConflict: "shift_id,work_date" });
    if (error) return $("override-error").textContent = error.message;
    closeOverrideModal();
    await loadSchedules();
    showToast("Jadwal khusus tanggal tersebut berhasil disimpan.");
  } finally {
    setBusy(button, false);
  }
});

$("override-reset").addEventListener("click", async () => {
  if (!overrideContext?.existingOverrideId) return;
  const button = $("override-reset");
  setBusy(button, true, "Memproses...");
  try {
    const { error } = await supabaseClient
      .from("shift_overrides")
      .delete()
      .eq("id", overrideContext.existingOverrideId)
      .eq("owner_id", owner.id);
    if (error) return $("override-error").textContent = error.message;
    closeOverrideModal();
    await loadSchedules();
    showToast("Jadwal dikembalikan ke pola rotasi otomatis.");
  } finally {
    setBusy(button, false);
  }
});

updateDateInput();
init();
