const state = {
  users: [],
  weeks: [],
  days: [],
  recipes: [],
  schedule: {},
  summary: null,
  activeCuisine: "All",
  recipeServingPreview: {}
};

const els = {
  calendarGrid: document.getElementById("calendarGrid"),
  menuSummary: document.getElementById("menuSummary"),
  shoppingList: document.getElementById("shoppingList"),
  cookbookCuisineTabs: document.getElementById("cookbookCuisineTabs"),
  cookbookList: document.getElementById("cookbookList"),
  customRecipeForm: document.getElementById("customRecipeForm"),
  customRecipeName: document.getElementById("customRecipeName"),
  customRecipeMsg: document.getElementById("customRecipeMsg"),
  editDialog: document.getElementById("editDialog"),
  editForm: document.getElementById("editForm"),
  cancelEdit: document.getElementById("cancelEdit"),
  editRecipeId: document.getElementById("editRecipeId"),
  editRecipeName: document.getElementById("editRecipeName"),
  editCuisine: document.getElementById("editCuisine"),
  editMethod: document.getElementById("editMethod"),
  editIngredients: document.getElementById("editIngredients")
};

init().catch((err) => {
  console.error(err);
  alert("Failed to load app.");
});

async function init() {
  bindTabs();
  bindEvents();
  const config = await apiGet("/api/config");
  state.users = config.users || [];
  state.weeks = config.weeks || [];
  state.days = config.days || [];
  await refreshAll();
}

function bindTabs() {
  const tabButtons = document.querySelectorAll(".tab-btn");
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabButtons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.dataset.tab;
      document.querySelectorAll(".tab-panel").forEach((panel) => {
        panel.classList.toggle("active", panel.id === target);
      });
    });
  });
}

function bindEvents() {
  els.customRecipeForm.addEventListener("submit", submitCustomRecipe);
  els.cancelEdit.addEventListener("click", () => els.editDialog.close());
  els.editForm.addEventListener("submit", saveRecipeEdit);
}

async function refreshAll() {
  const recipesPayload = await apiGet("/api/recipes");
  state.recipes = recipesPayload.recipes || [];
  state.schedule = recipesPayload.schedule || {};
  state.summary = await apiGet("/api/summary");
  renderCalendar();
  renderSummary();
  renderCookbook();
}

function renderCalendar() {
  els.calendarGrid.innerHTML = state.weeks
    .map((week) => {
      const rows = state.days
        .map((day) => {
          const entry = state.schedule?.[week]?.[day] || { user: "", recipeId: "", servings: 6 };
          const userSelect = `<select data-week="${week}" data-day="${day}" data-role="user">${makeOptions(state.users, entry.user, true)}</select>`;
          const recipeSelect = `<select data-week="${week}" data-day="${day}" data-role="recipe">${makeRecipeOptions(entry.recipeId)}</select>`;
          const servingsSelect = `<select data-week="${week}" data-day="${day}" data-role="servings">${makeServingOptions(Number(entry.servings) || 6)}</select>`;
          return `<tr><td>${cap(day)}</td><td>${userSelect}</td><td>${recipeSelect}</td><td>${servingsSelect}</td><td><button class="mini-btn" data-week="${week}" data-day="${day}" data-action="save">Save</button></td></tr>`;
        })
        .join("");
      return `
        <article class="card calendar-card">
          <h3>${week === "week1" ? "Week 1" : "Week 2"}</h3>
          <table class="summary-table">
            <thead><tr><th>Day</th><th>Cook</th><th>Recipe</th><th>Servings</th><th>Action</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </article>
      `;
    })
    .join("");

  els.calendarGrid.querySelectorAll("[data-action='save']").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const week = btn.dataset.week;
      const day = btn.dataset.day;
      const user = els.calendarGrid.querySelector(`select[data-week="${week}"][data-day="${day}"][data-role="user"]`).value;
      const recipeId = els.calendarGrid.querySelector(`select[data-week="${week}"][data-day="${day}"][data-role="recipe"]`).value;
      const servings = Number(els.calendarGrid.querySelector(`select[data-week="${week}"][data-day="${day}"][data-role="servings"]`).value);
      if (!user || !recipeId) return alert("Pick both a cook and a recipe.");
      await apiPost("/api/schedule", { week, day, user, recipeId, servings });
      await refreshAll();
    });
  });
}

function makeOptions(values, selectedValue, includeBlank) {
  const opts = [];
  if (includeBlank) opts.push(`<option value="">Select</option>`);
  values.forEach((v) => opts.push(`<option value="${v}" ${v === selectedValue ? "selected" : ""}>${cap(v)}</option>`));
  return opts.join("");
}

function makeRecipeOptions(selectedValue) {
  return [`<option value="">Select recipe</option>`]
    .concat(state.recipes.map((r) => `<option value="${r.id}" ${r.id === selectedValue ? "selected" : ""}>${escapeHtml(r.name)}</option>`))
    .join("");
}

function makeServingOptions(selected) {
  const values = [2, 4, 6, 8, 10, 12];
  if (!values.includes(selected)) values.push(selected);
  return values
    .sort((a, b) => a - b)
    .map((v) => `<option value="${v}" ${v === selected ? "selected" : ""}>${v}</option>`)
    .join("");
}

function renderSummary() {
  const rows = state.summary.calendar
    .map((c) => {
      const weekLabel = c.week === "week1" ? "Week 1" : "Week 2";
      const recipeLabel = c.recipeName || "Not set";
      const link = c.recipeId ? `<a href="#recipe-${c.recipeId}" class="mini-btn">View Recipe</a>` : "";
      return `<tr><td>${weekLabel}</td><td>${cap(c.day)}</td><td>${cap(c.user || "-")}</td><td>${escapeHtml(recipeLabel)}</td><td>${c.servings || 6}</td><td>${link}</td></tr>`;
    })
    .join("");
  els.menuSummary.innerHTML = `
    <table class="summary-table">
      <thead><tr><th>Week</th><th>Day</th><th>Cook</th><th>Meal</th><th>Servings</th><th>Recipe Link</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  const shopRows = (state.summary.combinedShoppingList || [])
    .map((i) => `<tr><td>${escapeHtml(i.item)}</td><td>${i.amount} ${escapeHtml(i.unit || "")}</td></tr>`)
    .join("");
  els.shoppingList.innerHTML = `
    <table class="shop-table">
      <thead><tr><th>Ingredient</th><th>Total Needed</th></tr></thead>
      <tbody>${shopRows || "<tr><td colspan='2'>No meals scheduled yet.</td></tr>"}</tbody>
    </table>
  `;
}

function renderCookbook() {
  const grouped = new Map();
  state.recipes.forEach((recipe) => {
    const cuisine = recipe.cuisine || "Mixed";
    if (!grouped.has(cuisine)) grouped.set(cuisine, []);
    grouped.get(cuisine).push(recipe);
  });

  const cuisineOrder = [
    "Chinese",
    "Thai",
    "French",
    "Italian",
    "Greek",
    "Mediterranean",
    "American",
    "Persian",
    "Indian",
    "Japanese",
    "Middle Eastern",
    "Mexican",
    "British",
    "Mixed"
  ];
  const sortedCuisines = [...grouped.keys()].sort((a, b) => {
    const ia = cuisineOrder.indexOf(a);
    const ib = cuisineOrder.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  const cuisineTabs = ["All", ...sortedCuisines];
  if (state.activeCuisine !== "All" && !sortedCuisines.includes(state.activeCuisine)) {
    state.activeCuisine = "All";
  }
  els.cookbookCuisineTabs.innerHTML = cuisineTabs
    .map((c) => `<button class="chip ${state.activeCuisine === c ? "active" : ""}" data-cuisine-tab="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
    .join("");
  els.cookbookCuisineTabs.querySelectorAll("[data-cuisine-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeCuisine = btn.dataset.cuisineTab;
      renderCookbook();
    });
  });

  const cuisinesToRender = state.activeCuisine === "All" ? sortedCuisines : [state.activeCuisine];
  els.cookbookList.innerHTML = cuisinesToRender
    .map((cuisine) => {
      if (!grouped.has(cuisine)) return "";
      const cards = grouped
        .get(cuisine)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((recipe) => {
          const selectedServings = state.recipeServingPreview[recipe.id] || recipe.servings || 6;
          const scale = selectedServings / (recipe.servings || 6);
          const ingredients = recipe.ingredients
            .map((i) => `<li>${formatAmount((Number(i.amount) || 0) * scale)} ${escapeHtml(i.unit)} ${escapeHtml(i.item)}</li>`)
            .join("");
          return `
            <article class="plan-item" id="recipe-${recipe.id}">
              <h4>${escapeHtml(recipe.name)} <span class="muted">(base serves ${recipe.servings})</span></h4>
              <p class="muted"><strong>Cuisine:</strong> ${escapeHtml(recipe.cuisine || "Mixed")}</p>
              <p><strong>View servings:</strong>
                <select data-serving-preview="${recipe.id}">
                  ${makeServingOptions(selectedServings)}
                </select>
              </p>
              <div class="action-row">
                <button class="mini-btn" data-edit-id="${recipe.id}">Edit</button>
                <button class="mini-btn delete-btn" data-delete-id="${recipe.id}">Delete</button>
              </div>
              <p><strong>Ingredients:</strong></p>
              <ul>${ingredients}</ul>
              <p><strong>Method:</strong></p>
              <p class="method">${escapeHtml(recipe.method)}</p>
            </article>
          `;
        })
        .join("");
      return `<section class="cuisine-group"><h3>${escapeHtml(cuisine)}</h3>${cards}</section>`;
    })
    .join("");

  els.cookbookList.querySelectorAll("[data-edit-id]").forEach((btn) => {
    btn.addEventListener("click", () => openEdit(btn.dataset.editId));
  });
  els.cookbookList.querySelectorAll("[data-serving-preview]").forEach((sel) => {
    sel.addEventListener("change", () => {
      state.recipeServingPreview[sel.dataset.servingPreview] = Number(sel.value) || 6;
      renderCookbook();
    });
  });
  els.cookbookList.querySelectorAll("[data-delete-id]").forEach((btn) => {
    btn.addEventListener("click", () => deleteRecipe(btn.dataset.deleteId));
  });
}

async function submitCustomRecipe(e) {
  e.preventDefault();
  const name = els.customRecipeName.value.trim();
  if (!name) return;
  els.customRecipeMsg.textContent = "Generating recipe...";
  try {
    await apiPost("/api/custom-recipe", { name });
    els.customRecipeName.value = "";
    els.customRecipeMsg.textContent = "Recipe added.";
    await refreshAll();
  } catch {
    els.customRecipeMsg.textContent = "Failed to generate recipe.";
  }
}

function openEdit(recipeId) {
  const recipe = state.recipes.find((r) => r.id === recipeId);
  if (!recipe) return;
  els.editRecipeId.value = recipe.id;
  els.editRecipeName.value = recipe.name;
  els.editCuisine.value = recipe.cuisine || "Mixed";
  els.editMethod.value = recipe.method || "";
  els.editIngredients.value = recipe.ingredients.map((i) => `${i.amount}|${i.unit}|${i.item}`).join("\n");
  els.editDialog.showModal();
}

async function saveRecipeEdit(e) {
  e.preventDefault();
  const recipeId = els.editRecipeId.value;
  const name = els.editRecipeName.value.trim();
  const cuisine = els.editCuisine.value.trim();
  const method = els.editMethod.value.trim();
  const ingredients = parseIngredientLines(els.editIngredients.value);
  if (!name || !cuisine || !method || !ingredients.length) return alert("Please complete name, cuisine, method, and ingredients.");
  await apiPatch(`/api/recipe/${encodeURIComponent(recipeId)}`, { name, cuisine, method, ingredients });
  els.editDialog.close();
  await refreshAll();
}

async function deleteRecipe(recipeId) {
  if (!confirm("Delete this recipe? This will also clear it from scheduled days.")) return;
  await apiDelete(`/api/recipe/${encodeURIComponent(recipeId)}`);
  await refreshAll();
}

function parseIngredientLines(raw) {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [amountRaw, unitRaw, ...itemParts] = line.split("|");
      return { amount: Number((amountRaw || "").trim()), unit: (unitRaw || "").trim(), item: itemParts.join("|").trim() };
    })
    .filter((x) => x.item && Number.isFinite(x.amount) && x.amount > 0);
}

function cap(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function escapeHtml(str) {
  return String(str || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function formatAmount(value) {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

async function apiGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed`);
  return res.json();
}

async function apiPost(url, data) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  if (!res.ok) throw new Error(`POST ${url} failed`);
  return res.json();
}

async function apiPatch(url, data) {
  const res = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  if (!res.ok) throw new Error(`PATCH ${url} failed`);
  return res.json();
}

async function apiDelete(url) {
  const res = await fetch(url, { method: "DELETE" });
  if (!res.ok) throw new Error(`DELETE ${url} failed`);
  return res.json();
}
