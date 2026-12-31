const config = window.BESTLAUNDRY_CONFIG;
const supabaseClient = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY);
let owner = null;
let laundry = null;
let branches = [];
let packages = [];
let reportRows = [];
let selectedStatuses = new Set(["Diterima", "Dicuci", "Disetrika", "Selesai"]);
let customStatuses = [];

const $ = (id) => document.getElementById(id);
const rupiah = (value) => new Intl.NumberFormat("id-ID", {style:"currency", currency:"IDR", maximumFractionDigits:0}).format(value || 0);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" }[char]));

async function init() {
  const {data:{session}} = await supabaseClient.auth.getSession();
  if (!session) return showLogin();
  await loadOwner(session.user);
}

async function loadOwner(user) {
  const {data, error} = await supabaseClient.from("owners").select("*").eq("auth_user_id", user.id).maybeSingle();
  if (error) return showAccessError(error.message);
  if (!data) return showAccessError("Akun Google ini belum didaftarkan sebagai pemilik. Jalankan bootstrap owner pada Supabase.");
  owner = data;
  $("owner-email").textContent = user.email || data.email;
  const {data:laundryData,error:laundryError} = await supabaseClient.from("laundries").select("*").eq("owner_id", owner.id).maybeSingle();
  if (laundryError) return showAccessError(laundryError.message);
  laundry = laundryData;
  if (!laundry) return showSetup();
  $("loading").classList.add("hidden");
  $("login-screen").classList.add("hidden");
  $("setup-screen").classList.add("hidden");
  $("app").classList.remove("hidden");
  await loadDashboard();
  await loadBranches();
  await loadEmployees();
  await loadPackages();
  await loadGlobalStatuses();
  await loadReport();
}

function showLogin() {
  $("loading").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
}
function showSetup() {
  $("loading").classList.add("hidden");
  $("login-screen").classList.add("hidden");
  $("setup-screen").classList.remove("hidden");
  $("app").classList.add("hidden");
}
function showAccessError(message) {
  $("loading").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
  $("login-error").textContent = message;
}

$("google-login").addEventListener("click", async () => {
  $("login-error").textContent = "";
  const {error} = await supabaseClient.auth.signInWithOAuth({provider:"google", options:{redirectTo:config.OWNER_APP_URL}});
  if (error) $("login-error").textContent = error.message;
});
$("logout").addEventListener("click", async () => { await supabaseClient.auth.signOut(); location.reload(); });

$("laundry-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("setup-error").textContent = "";
  const form = new FormData(event.currentTarget);
  const name = String(form.get("laundry_name") || "").trim();
  const address = String(form.get("address") || "").trim();
  if (!name || !address) return $("setup-error").textContent = "Nama laundry dan alamat wajib diisi.";
  const {data:createdLaundry,error:laundryError} = await supabaseClient.from("laundries").insert({owner_id:owner.id,name}).select("id").single();
  if (laundryError) return $("setup-error").textContent = laundryError.message;
  const {error:branchError} = await supabaseClient.from("branches").insert({owner_id:owner.id,laundry_id:createdLaundry.id,name:"Pusat",address});
  if (branchError) {
    await supabaseClient.from("laundries").delete().eq("id",createdLaundry.id);
    return $("setup-error").textContent = branchError.message;
  }
  const {data:{session}} = await supabaseClient.auth.getSession();
  await loadOwner(session.user);
});

document.querySelectorAll(".nav-button").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".nav-button").forEach((item) => item.classList.remove("active"));
  button.classList.add("active");
  document.querySelectorAll(".page").forEach((page) => page.classList.add("hidden"));
  $("page-" + button.dataset.page).classList.remove("hidden");
  $("page-title").textContent = button.textContent;
}));

async function loadDashboard() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate()+1).toISOString();
  const [{count:employeeCount},{count:packageCount},{data:todayRows}] = await Promise.all([
    supabaseClient.from("employees").select("*",{count:"exact",head:true}).eq("owner_id", owner.id).eq("is_active", true),
    supabaseClient.from("packages").select("*",{count:"exact",head:true}).eq("owner_id", owner.id),
    supabaseClient.from("transactions").select("total_price").eq("owner_id", owner.id).gte("created_at", start).lt("created_at", tomorrow)
  ]);
  $("active-employees").textContent = employeeCount || 0;
  $("package-count").textContent = packageCount || 0;
  $("today-transactions").textContent = todayRows?.length || 0;
  $("today-revenue").textContent = rupiah((todayRows || []).reduce((sum,row) => sum + Number(row.total_price || 0),0));
}

async function loadEmployees() {
  const {data,error} = await supabaseClient.from("employees").select("*,branches(name)").eq("owner_id", owner.id).order("created_at",{ascending:false});
  if (error) return $("employee-error").textContent = error.message;
  $("employee-list").innerHTML = (data || []).map((row) => `<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.email)}</td><td>${escapeHtml(row.branches?.name || "-")}</td><td>${row.is_active ? "Aktif":"Nonaktif"}</td><td><button class="toggle ${row.is_active?"on":"off"}" data-employee="${row.id}" data-active="${row.is_active}">${row.is_active?"Nonaktifkan":"Aktifkan"}</button></td></tr>`).join("") || `<tr><td colspan="5">Belum ada karyawan.</td></tr>`;
  document.querySelectorAll("[data-employee]").forEach((button) => button.addEventListener("click", () => toggleEmployee(button)));
}

async function toggleEmployee(button) {
  const active = button.dataset.active === "true";
  const {data:{session}} = await supabaseClient.auth.getSession();
  const response = await fetch(`${config.SUPABASE_URL}/functions/v1/manage-employee`, {
    method:"POST", headers:{Authorization:`Bearer ${session.access_token}`, "Content-Type":"application/json"},
    body:JSON.stringify({action:"set_status", employee_id:button.dataset.employee, is_active:!active})
  });
  const result = await response.json();
  if (!response.ok) return $("employee-error").textContent = result.error || "Gagal mengubah status.";
  await loadEmployees(); await loadDashboard();
}

$("employee-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("employee-error").textContent = "";
  const form = new FormData(event.currentTarget);
  const {data:{session}} = await supabaseClient.auth.getSession();
  const response = await fetch(`${config.SUPABASE_URL}/functions/v1/manage-employee`, {
    method:"POST", headers:{Authorization:`Bearer ${session.access_token}`, "Content-Type":"application/json"},
    body:JSON.stringify({action:"create", name:form.get("name"), email:form.get("email"), branch_id:form.get("branch_id")})
  });

  async function loadBranches() {
    const {data,error} = await supabaseClient.from("branches").select("*").eq("owner_id",owner.id).order("created_at");
    if (error) return $("branch-error").textContent = error.message;
    branches = data || [];
    $("employee-branch").innerHTML = branches.map((branch) => `<option value="${branch.id}">${escapeHtml(branch.name)}</option>`).join("");
    $("branch-list").innerHTML = branches.map((branch) => `<tr><td>${escapeHtml(laundry.name)}</td><td>${escapeHtml(branch.name)}</td><td>${escapeHtml(branch.address)}</td></tr>`).join("") || `<tr><td colspan="3">Belum ada cabang.</td></tr>`;
  }

  $("branch-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("branch-error").textContent = "";
    const form = new FormData(event.currentTarget);
    const name = String(form.get("branch_name") || "").trim();
    const address = String(form.get("address") || "").trim();
    if (!name || !address) return $("branch-error").textContent = "Nama cabang dan alamat wajib diisi.";
    const {error} = await supabaseClient.from("branches").insert({owner_id:owner.id,laundry_id:laundry.id,name,address});
    if (error) return $("branch-error").textContent = error.message;
    event.currentTarget.reset();
    await loadBranches();
  });
  const result = await response.json();
  if (!response.ok) return $("employee-error").textContent = result.error || "Gagal membuat akun.";
  $("temp-password").textContent = result.temporary_password;
  $("password-modal").classList.remove("hidden");
  event.currentTarget.reset(); await loadEmployees(); await loadDashboard();
});
$("copy-password").addEventListener("click", async () => { await navigator.clipboard.writeText($("temp-password").textContent); });
$("close-password").addEventListener("click", () => $("password-modal").classList.add("hidden"));

async function loadGlobalStatuses() {
  const {data,error} = await supabaseClient.from("global_statuses").select("*").eq("is_active",true).order("sort_order");
  if (error) return $("package-error").textContent = error.message;
  const statuses = data || [];
  $("global-status-list").innerHTML = statuses.map((status) => `<button type="button" class="chip ${selectedStatuses.has(status.name)?"selected":""}" data-status="${escapeHtml(status.name)}">${escapeHtml(status.name)}</button>`).join("");
  document.querySelectorAll("[data-status]").forEach((button) => button.addEventListener("click", () => {
    const name = button.dataset.status;
    selectedStatuses.has(name) ? selectedStatuses.delete(name) : selectedStatuses.add(name);
    button.classList.toggle("selected");
  }));
}

$("add-custom-status").addEventListener("click", () => {
  const input = $("custom-status");
  const name = input.value.trim();
  if (!name || customStatuses.includes(name)) return;
  customStatuses.push(name); input.value = ""; renderCustomStatuses();
});
function renderCustomStatuses() {
  $("custom-status-list").innerHTML = customStatuses.map((name,index) => `<button type="button" class="chip selected" data-custom="${index}">${escapeHtml(name)} ×</button>`).join("");
  document.querySelectorAll("[data-custom]").forEach((button) => button.addEventListener("click", () => { customStatuses.splice(Number(button.dataset.custom),1); renderCustomStatuses(); }));
}

$("package-form").addEventListener("submit", async (event) => {
  event.preventDefault(); $("package-error").textContent = "";
  const form = new FormData(event.currentTarget);
  const statuses = [...selectedStatuses, ...customStatuses];
  if (!statuses.length) return $("package-error").textContent = "Pilih atau tambah minimal satu status.";
  const {data:{session}} = await supabaseClient.auth.getSession();
  const response = await fetch(`${config.SUPABASE_URL}/functions/v1/manage-package`, {
    method:"POST", headers:{Authorization:`Bearer ${session.access_token}`, "Content-Type":"application/json"},
    body:JSON.stringify({name:form.get("name"), price:Number(form.get("price")), duration:Number(form.get("duration")), duration_unit:form.get("duration_unit"), statuses})
  });
  const result = await response.json();
  if (!response.ok) return $("package-error").textContent = result.error || "Gagal membuat paket.";
  event.currentTarget.reset(); selectedStatuses = new Set(["Diterima","Dicuci","Disetrika","Selesai"]); customStatuses=[];
  await loadGlobalStatuses(); renderCustomStatuses(); await loadPackages(); await loadDashboard();
});

async function loadPackages() {
  const {data,error} = await supabaseClient.from("packages").select("*,package_statuses(status_name,sort_order)").eq("owner_id",owner.id).order("created_at",{ascending:false});
  if (error) return $("package-error").textContent = error.message;
  packages = data || [];
  $("package-list").innerHTML = packages.map((row) => `<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.code)}</td><td>${rupiah(row.price)}</td><td>${row.duration_value} ${row.duration_unit==="hours"?"jam":"hari"}</td><td>${(row.package_statuses||[]).sort((a,b)=>a.sort_order-b.sort_order).map((s)=>escapeHtml(s.status_name)).join(", ")}</td></tr>`).join("") || `<tr><td colspan="5">Belum ada paket.</td></tr>`;
  $("report-package").innerHTML = `<option value="">Semua paket</option>` + packages.map((row) => `<option value="${row.id}">${escapeHtml(row.name)} (${escapeHtml(row.code)})</option>`).join("");
}

function updateDateInput() {
  const period = $("report-period").value;
  const input = $("report-date");
  input.type = period === "week" ? "week" : period === "month" ? "month" : "date";
  $("report-date-label").firstChild.textContent = period === "week" ? "Minggu" : period === "month" ? "Bulan" : "Tanggal";
  input.value = period === "month" ? new Date().toISOString().slice(0,7) : period === "week" ? getCurrentWeek() : new Date().toISOString().slice(0,10);
}
function getCurrentWeek() {
  const date = new Date();
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const year = target.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year,0,1));
  const week = Math.ceil((((target-yearStart)/86400000)+1)/7);
  return `${year}-W${String(week).padStart(2,"0")}`;
}
function rangeForPeriod() {
  const period = $("report-period").value, value = $("report-date").value;
  if (period === "day") { const start=new Date(value+"T00:00:00"); const end=new Date(start); end.setDate(end.getDate()+1); return [start.toISOString(),end.toISOString()]; }
  if (period === "month") { const [year,month]=value.split("-").map(Number); return [new Date(year,month-1,1).toISOString(),new Date(year,month,1).toISOString()]; }
  const [year,week]=value.split("-W").map(Number); const jan4=new Date(year,0,4); const monday=new Date(jan4); monday.setDate(jan4.getDate()-((jan4.getDay()+6)%7)+(week-1)*7); const end=new Date(monday); end.setDate(end.getDate()+7); return [monday.toISOString(),end.toISOString()];
}

$("report-period").addEventListener("change", updateDateInput);
$("load-report").addEventListener("click", loadReport);
async function loadReport() {
  if (!$("report-date").value) updateDateInput();
  const [start,end] = rangeForPeriod();
  let query = supabaseClient.from("transactions").select("*,packages(name,code)").eq("owner_id",owner.id).gte("created_at",start).lt("created_at",end).order("created_at",{ascending:false});
  if ($("report-package").value) query = query.eq("package_id",$("report-package").value);
  const {data,error} = await query;
  if (error) return;
  reportRows = data || [];
  $("report-transactions").textContent = reportRows.length;
  $("report-revenue").textContent = rupiah(reportRows.reduce((sum,row)=>sum+Number(row.total_price||0),0));
  $("report-items").textContent = reportRows.reduce((sum,row)=>sum+Number(row.item_count||0),0);
  $("report-list").innerHTML = reportRows.map((row)=>`<tr><td>${new Date(row.created_at).toLocaleString("id-ID")}</td><td>${escapeHtml(row.packages?.name||"-")}</td><td>${escapeHtml(row.packages?.code||"-")}</td><td>${row.item_count}</td><td>${rupiah(row.total_price)}</td><td>${escapeHtml(row.status)}</td></tr>`).join("") || `<tr><td colspan="6">Tidak ada transaksi pada periode ini.</td></tr>`;
}

$("export-excel").addEventListener("click", () => {
  if (!reportRows.length) return;
  const rows = reportRows.map((row)=>({Tanggal:new Date(row.created_at).toLocaleString("id-ID"),Paket:row.packages?.name||"",Kode:row.packages?.code||"",Item:Number(row.item_count||0),Pendapatan:Number(row.total_price||0),Status:row.status||""}));
  const summary = [{Jumlah_transaksi:reportRows.length,Pendapatan:reportRows.reduce((sum,row)=>sum+Number(row.total_price||0),0),Jumlah_item:reportRows.reduce((sum,row)=>sum+Number(row.item_count||0),0)}];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet(summary),"Ringkasan");
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet(rows),"Detail");
  XLSX.writeFile(workbook,`laporan-bestlaundry-${new Date().toISOString().slice(0,10)}.xlsx`);
});

updateDateInput();
init();
