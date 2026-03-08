const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 7100);
const USERS = ["levi", "jaxon", "jaiden", "william", "karisa"];
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const WEEKS = ["week1", "week2"];
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const PUBLIC_DIR = path.join(ROOT, "public");
const RECIPES_PATH = path.join(DATA_DIR, "recipes.json");
const STATE_PATH = path.join(DATA_DIR, "state.json");
const ENV_PATH = path.join(ROOT, ".env");

loadDotEnv();
ensureDataFiles();

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
      return serveStatic(req, res, url.pathname);
    } catch (err) {
      return sendJson(res, 500, { error: "Internal server error", details: String(err.message || err) });
    }
  })
  .listen(PORT, "0.0.0.0", () => console.log(`ShopCooking running at http://localhost:${PORT}`));

function ensureDataFiles() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const state = safeReadJson(STATE_PATH, {});
  const fixedCustomRecipes = sanitizeCustomRecipes(Array.isArray(state.customRecipes) ? state.customRecipes : []);
  const deletedRecipeIds = Array.isArray(state.deletedRecipeIds) ? state.deletedRecipeIds.map((x) => String(x)) : [];
  const seeded = seedRecipes().filter((r) => !deletedRecipeIds.includes(r.id));
  // Refresh seeded recipes each startup so quality/category improvements are applied.
  writeJson(RECIPES_PATH, seeded);
  writeJson(STATE_PATH, {
    schedule: migrateSchedule(state),
    customRecipes: fixedCustomRecipes.map(normalizeRecipe),
    deletedRecipeIds
  });
}

function emptySchedule() {
  const schedule = {};
  for (const w of WEEKS) {
    schedule[w] = {};
    for (const d of DAYS) schedule[w][d] = { user: "", recipeId: "", servings: 6 };
  }
  return schedule;
}

function migrateSchedule(state) {
  const out = emptySchedule();
  if (state?.schedule) {
    for (const w of WEEKS) {
      for (const d of DAYS) {
        const e = state.schedule?.[w]?.[d];
        if (e) out[w][d] = { user: normalizeUser(e.user) || "", recipeId: String(e.recipeId || ""), servings: normalizeServings(e.servings) };
      }
    }
    return out;
  }
  if (state?.weeklyPlan) {
    for (const user of USERS) {
      const old = state.weeklyPlan[user];
      const day = normalizeDay(old?.day);
      if (day && !out.week1[day].recipeId) out.week1[day] = { user, recipeId: String(old.recipeId || ""), servings: 6 };
    }
  }
  return out;
}

async function serveStatic(req, res, pathname) {
  const method = req.method || "GET";
  if (!["GET", "HEAD"].includes(method)) return sendJson(res, 405, { error: "Method not allowed" });
  const safe = path.normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[\/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return sendJson(res, 404, { error: "Not found" });
  }
  const ext = path.extname(filePath).toLowerCase();
  const ct =
    {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8"
    }[ext] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": ct, "Cache-Control": "no-store" });
  if (method === "HEAD") return res.end();
  return fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  const method = req.method || "GET";
  const p = url.pathname;
  if (method === "GET" && p === "/api/config") return sendJson(res, 200, { users: USERS, days: DAYS, weeks: WEEKS, port: PORT });
  if (method === "GET" && p === "/api/recipes") {
    const state = safeReadJson(STATE_PATH, {});
    return sendJson(res, 200, { recipes: getAllRecipes(), schedule: migrateSchedule(state) });
  }
  if (method === "POST" && p === "/api/schedule") {
    const body = await readJsonBody(req);
    const week = normalizeWeek(body.week);
    const day = normalizeDay(body.day);
    const user = normalizeUser(body.user);
    const recipeId = String(body.recipeId || "");
    const servings = normalizeServings(body.servings);
    if (!week || !day || !user || !recipeExists(recipeId) || !servings) return sendJson(res, 400, { error: "Invalid schedule payload" });
    const state = safeReadJson(STATE_PATH, {});
    state.schedule = migrateSchedule(state);
    state.schedule[week][day] = { user, recipeId, servings };
    state.customRecipes = Array.isArray(state.customRecipes) ? state.customRecipes : [];
    writeJson(STATE_PATH, state);
    return sendJson(res, 200, { ok: true });
  }
  if (method === "GET" && p === "/api/summary") return sendJson(res, 200, buildSummary());
  if (method === "PATCH" && p.startsWith("/api/recipe/")) {
    const result = updateRecipe(p.replace("/api/recipe/", ""), await readJsonBody(req));
    return result.ok ? sendJson(res, 200, { ok: true, recipe: result.recipe }) : sendJson(res, 400, { error: result.error });
  }
  if (method === "DELETE" && p.startsWith("/api/recipe/")) {
    const result = deleteRecipe(p.replace("/api/recipe/", ""));
    return result.ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 400, { error: result.error });
  }
  if (method === "POST" && p === "/api/custom-recipe") {
    const name = String((await readJsonBody(req)).name || "").trim();
    if (!name) return sendJson(res, 400, { error: "Recipe name is required" });
    const state = safeReadJson(STATE_PATH, {});
    state.schedule = migrateSchedule(state);
    state.customRecipes = Array.isArray(state.customRecipes) ? state.customRecipes : [];
    state.customRecipes.push(await generateCustomRecipe(name));
    writeJson(STATE_PATH, state);
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 404, { error: "Not found" });
}

function buildSummary() {
  const allRecipes = getAllRecipes();
  const byId = Object.fromEntries(allRecipes.map((r) => [r.id, r]));
  const schedule = migrateSchedule(safeReadJson(STATE_PATH, {}));
  const calendar = [];
  const recipeInstances = [];
  for (const week of WEEKS) {
    for (const day of DAYS) {
      const slot = schedule[week][day];
      const recipe = byId[slot.recipeId] || null;
      const servings = normalizeServings(slot.servings);
      calendar.push({ week, day, user: slot.user || "", recipeId: recipe?.id || "", recipeName: recipe?.name || "", servings });
      if (recipe) recipeInstances.push({ recipe, servings });
    }
  }
  return { users: USERS, weeks: WEEKS, days: DAYS, schedule, calendar, allRecipes, combinedShoppingList: combineIngredients(recipeInstances) };
}

function combineIngredients(recipeInstances) {
  const map = new Map();
  for (const entry of recipeInstances) {
    const recipe = entry.recipe;
    const scale = (normalizeServings(entry.servings) || 6) / (Number(recipe.servings) || 6);
    for (const ing of recipe.ingredients) {
      const key = `${norm(ing.item)}|${norm(ing.unit)}`;
      if (!map.has(key)) map.set(key, { item: ing.item, unit: ing.unit, amount: 0 });
      map.get(key).amount += (Number(ing.amount) || 0) * scale;
    }
  }
  return [...map.values()].map((i) => ({ ...i, amount: Number(i.amount.toFixed(2)) })).sort((a, b) => a.item.localeCompare(b.item));
}

function updateRecipe(recipeId, payload) {
  const name = String(payload.name || "").trim();
  const cuisine = String(payload.cuisine || "").trim();
  const method = String(payload.method || "").trim();
  const ingredients = Array.isArray(payload.ingredients) ? payload.ingredients : [];
  if (!name || !method || !ingredients.length) return { ok: false, error: "Name, method, and ingredients are required." };
  const clean = ingredients
    .map((i) => ({ item: String(i.item || "").trim(), amount: Number(i.amount) || 0, unit: String(i.unit || "").trim() }))
    .filter((i) => i.item && i.amount > 0);
  if (!clean.length) return { ok: false, error: "Need at least one valid ingredient." };
  const base = safeReadJson(RECIPES_PATH, []).map(normalizeRecipe);
  const bidx = base.findIndex((r) => r.id === recipeId);
  if (bidx >= 0) {
    base[bidx] = { ...base[bidx], name, cuisine: cuisine || base[bidx].cuisine || "Mixed", method, servings: 6, ingredients: clean };
    writeJson(RECIPES_PATH, base);
    return { ok: true, recipe: base[bidx] };
  }
  const state = safeReadJson(STATE_PATH, {});
  const custom = Array.isArray(state.customRecipes) ? state.customRecipes.map(normalizeRecipe) : [];
  const cidx = custom.findIndex((r) => r.id === recipeId);
  if (cidx < 0) return { ok: false, error: "Recipe not found." };
  custom[cidx] = { ...custom[cidx], name, cuisine: cuisine || custom[cidx].cuisine || "Mixed", method, servings: 6, ingredients: clean };
  state.schedule = migrateSchedule(state);
  state.customRecipes = custom;
  writeJson(STATE_PATH, state);
  return { ok: true, recipe: custom[cidx] };
}

function deleteRecipe(recipeId) {
  const base = safeReadJson(RECIPES_PATH, []).map(normalizeRecipe);
  const bidx = base.findIndex((r) => r.id === recipeId);
  if (bidx >= 0) {
    base.splice(bidx, 1);
    writeJson(RECIPES_PATH, base);
    const state = safeReadJson(STATE_PATH, {});
    state.schedule = removeRecipeFromSchedule(migrateSchedule(state), recipeId);
    state.customRecipes = sanitizeCustomRecipes(Array.isArray(state.customRecipes) ? state.customRecipes : []);
    state.deletedRecipeIds = Array.isArray(state.deletedRecipeIds) ? state.deletedRecipeIds.map(String) : [];
    if (!state.deletedRecipeIds.includes(recipeId)) state.deletedRecipeIds.push(recipeId);
    writeJson(STATE_PATH, state);
    return { ok: true };
  }

  const state = safeReadJson(STATE_PATH, {});
  const custom = sanitizeCustomRecipes(Array.isArray(state.customRecipes) ? state.customRecipes : []);
  const cidx = custom.findIndex((r) => String(r.id) === recipeId);
  if (cidx < 0) return { ok: false, error: "Recipe not found." };
  custom.splice(cidx, 1);
  state.customRecipes = custom;
  state.schedule = removeRecipeFromSchedule(migrateSchedule(state), recipeId);
  state.deletedRecipeIds = Array.isArray(state.deletedRecipeIds) ? state.deletedRecipeIds.map(String) : [];
  writeJson(STATE_PATH, state);
  return { ok: true };
}

function removeRecipeFromSchedule(schedule, recipeId) {
  for (const week of WEEKS) {
    for (const day of DAYS) {
      if (schedule[week][day].recipeId === recipeId) {
        schedule[week][day] = { user: "", recipeId: "", servings: 6 };
      }
    }
  }
  return schedule;
}

function getAllRecipes() {
  const base = safeReadJson(RECIPES_PATH, []).map(normalizeRecipe);
  const custom = (safeReadJson(STATE_PATH, {}).customRecipes || []).map(normalizeRecipe);
  return [...base, ...custom];
}

function normalizeRecipe(r) {
  return {
    id: String(r.id || `r-${Date.now()}`),
    name: String(r.name || "Untitled Recipe"),
    cuisine: String(r.cuisine || "Mixed"),
    servings: 6,
    method: String(r.method || "1. Prep.\n2. Cook.\n3. Serve."),
    ingredients: (Array.isArray(r.ingredients) ? r.ingredients : [])
      .map((i) => ({ item: String(i.item || "").trim(), amount: Number(i.amount) || 0, unit: String(i.unit || "").trim() }))
      .filter((i) => i.item && i.amount > 0)
  };
}

function sanitizeCustomRecipes(customRecipes) {
  return customRecipes.map((raw) => {
    const recipe = normalizeRecipe(raw);
    const fixed = curatedRecipeForName(recipe.name);
    if (fixed && normalizeText(recipe.name).includes("family bowl")) {
      return { ...fixed, id: recipe.id };
    }
    if (normalizeText(recipe.name).includes("beef burgundy")) {
      return { ...curatedRecipeForName("Beef Bourguignon"), id: recipe.id };
    }
    return recipe;
  });
}

function seedRecipes() {
  const catalog = [
    { name: "Chicken Fried Rice", cuisine: "Chinese" },
    { name: "Lemon Herb Chicken Quinoa Bowls", cuisine: "Mediterranean" },
    { name: "Turkey and Bean Chili", cuisine: "American" },
    { name: "High Fiber Chicken Fajita Wraps", cuisine: "Mexican" },
    { name: "Mediterranean Chickpea Chicken Salad", cuisine: "Mediterranean" },
    { name: "Beef and Lentil Stuffed Peppers", cuisine: "Mixed" },
    { name: "Greek Yogurt Chicken Pasta Bake", cuisine: "Italian" },
    { name: "Tofu Veggie Peanut Stir Fry", cuisine: "Thai" },
    { name: "Turkey Meatballs and Whole Wheat Spaghetti", cuisine: "Italian" },
    { name: "Chicken Lentil Curry with Brown Rice", cuisine: "Indian" },
    { name: "Lean Beef Burrito Bowls", cuisine: "Mexican" },
    { name: "Sheet Pan Chicken and Sweet Potatoes", cuisine: "American" },
    { name: "Beef and Black Bean Taco Salad", cuisine: "Mexican" },
    { name: "Chicken and White Bean Soup", cuisine: "American" },
    { name: "Turkey Stuffed Zucchini Boats", cuisine: "Italian" },
    { name: "Chicken Shawarma Rice Bowls", cuisine: "Middle Eastern" },
    { name: "Beef and Broccoli Brown Rice", cuisine: "Chinese" },
    { name: "Lentil and Turkey Shepherd Pie", cuisine: "British" },
    { name: "Chicken Enchilada Casserole", cuisine: "Mexican" },
    { name: "Vegetarian Bean and Veggie Burritos", cuisine: "Mexican" },
    { name: "Chicken and Spinach Lasagna Rollups", cuisine: "Italian" },
    { name: "Turkey and Quinoa Stuffed Cabbage", cuisine: "Mixed" },
    { name: "Beef Bourguignon", cuisine: "French" },
    { name: "Tofu Chickpea Curry", cuisine: "Indian" },
    { name: "Chicken Pesto Veggie Pasta", cuisine: "Italian" },
    { name: "Beef and Sweet Potato Hash", cuisine: "American" },
    { name: "Chicken and Bean Quesadillas", cuisine: "Mexican" },
    { name: "Turkey Burger Bowls", cuisine: "American" },
    { name: "Chicken and Broccoli Alfredo Light", cuisine: "Italian" },
    { name: "Veggie and Lentil Bolognese", cuisine: "Italian" },
    { name: "Chicken Taco Soup", cuisine: "Mexican" },
    { name: "Beef and Quinoa Stuffed Tomatoes", cuisine: "Mediterranean" },
    { name: "Turkey and Spinach Meatloaf", cuisine: "American" },
    { name: "Chicken and Barley Vegetable Stew", cuisine: "American" },
    { name: "Tofu and Edamame Grain Bowls", cuisine: "Japanese" },
    { name: "Chicken and Pinto Bean Nacho Bake", cuisine: "Mexican" },
    { name: "Beef and Cabbage Stir Fry", cuisine: "Chinese" },
    { name: "Turkey Chili Mac", cuisine: "American" },
    { name: "Chicken Parmesan Meatballs", cuisine: "Italian" },
    { name: "Bean and Veggie Power Chili", cuisine: "American" },
    { name: "Chicken Burrito Casserole", cuisine: "Mexican" },
    { name: "Protein Veggie Egg Scramble Bowls", cuisine: "American" },
    { name: "Beef and Bean Whole Wheat Tacos", cuisine: "Mexican" },
    { name: "Chicken Teriyaki Brown Rice Bowls", cuisine: "Japanese" },
    { name: "Persian Saffron Chicken and Rice", cuisine: "Persian" },
    { name: "Tofu Mushroom Garlic Noodles", cuisine: "Chinese" },
    { name: "Chicken Tomato Basil Orzo", cuisine: "Italian" },
    { name: "Beef and Bean Enchilada Skillet", cuisine: "Mexican" },
    { name: "Turkey and Vegetable Stir Fry", cuisine: "Chinese" },
    { name: "Chicken Greek Power Plates", cuisine: "Greek" }
  ];
  const profiles = profileLibrary();
  return catalog.map((entry, i) => {
    const profile = chooseProfileForRecipe(entry.name, entry.cuisine, profiles);
    return {
      id: `r${i + 1}`,
      name: entry.name,
      cuisine: entry.cuisine,
      servings: 6,
      ingredients: profile.ingredients.map((x) => ({ ...x })),
      method: profile.method
    };
  });
}

function profileLibrary() {
  return {
    a: { ingredients: [{ item: "chicken breast", amount: 3, unit: "lb" }, { item: "brown rice", amount: 3, unit: "cups" }, { item: "broccoli florets", amount: 7, unit: "cups" }, { item: "garlic", amount: 6, unit: "cloves" }, { item: "onion", amount: 2, unit: "whole" }, { item: "olive oil", amount: 3, unit: "tbsp" }, { item: "spinach", amount: 4, unit: "cups" }, { item: "lemon", amount: 2, unit: "whole" }], method: "1. Pat chicken dry, season with salt and pepper, and sear in batches for color.\n2. Lower heat and saute onion and garlic in the same pot.\n3. Add rice and measured water/broth; simmer covered until tender.\n4. Steam broccoli separately until just crisp-tender.\n5. Slice chicken and return to warm through.\n6. Fold in spinach at the end and finish with lemon juice and olive oil." },
    b: { ingredients: [{ item: "lean ground turkey", amount: 3, unit: "lb" }, { item: "whole wheat pasta", amount: 2.5, unit: "lb" }, { item: "diced tomatoes", amount: 6, unit: "cups" }, { item: "bell pepper", amount: 3, unit: "whole" }, { item: "onion", amount: 2, unit: "whole" }, { item: "garlic", amount: 5, unit: "cloves" }, { item: "black beans", amount: 3, unit: "cups" }, { item: "parmesan", amount: 1.5, unit: "cups" }], method: "1. Cook pasta in salted water to al dente; reserve some pasta water.\n2. Brown turkey thoroughly and break into small crumbles.\n3. Add onion, pepper, and garlic; cook until aromatic and soft.\n4. Stir in tomatoes and beans and simmer 15-20 minutes.\n5. Fold in pasta and loosen with pasta water as needed.\n6. Finish with parmesan and rest 5 minutes before serving." },
    c: { ingredients: [{ item: "lean ground beef", amount: 3, unit: "lb" }, { item: "quinoa", amount: 3, unit: "cups" }, { item: "chickpeas", amount: 3, unit: "cups" }, { item: "carrots", amount: 4, unit: "whole" }, { item: "onion", amount: 2, unit: "whole" }, { item: "olive oil", amount: 3, unit: "tbsp" }, { item: "tomato sauce", amount: 4, unit: "cups" }, { item: "mozzarella", amount: 1.5, unit: "cups" }], method: "1. Rinse quinoa and cook until fluffy; hold warm.\n2. Brown beef deeply to build flavor, then drain excess fat.\n3. Add onion and carrot; cook until softened.\n4. Stir in chickpeas and tomato sauce and simmer until thickened.\n5. Fold in cooked quinoa for body.\n6. Top with mozzarella and cover until melted." },
    d: { ingredients: [{ item: "chicken thighs", amount: 3, unit: "lb" }, { item: "whole wheat tortillas", amount: 12, unit: "whole" }, { item: "black beans", amount: 4, unit: "cups" }, { item: "corn", amount: 3, unit: "cups" }, { item: "bell pepper", amount: 3, unit: "whole" }, { item: "onion", amount: 2, unit: "whole" }, { item: "salsa", amount: 3, unit: "cups" }, { item: "cheddar", amount: 2, unit: "cups" }], method: "1. Season chicken with cumin, chili powder, salt, and pepper.\n2. Sear chicken, then finish cooking through; slice thin.\n3. Saute peppers and onions until lightly charred.\n4. Warm beans and corn with a little salsa.\n5. Assemble tortillas or casserole layers with chicken and vegetables.\n6. Add cheddar and heat until melted, then serve." },
    e: { ingredients: [{ item: "firm tofu", amount: 3, unit: "lb" }, { item: "brown rice", amount: 3, unit: "cups" }, { item: "edamame", amount: 4, unit: "cups" }, { item: "broccoli florets", amount: 6, unit: "cups" }, { item: "carrots", amount: 4, unit: "whole" }, { item: "low sodium soy sauce", amount: 0.4, unit: "cup" }, { item: "sesame oil", amount: 2, unit: "tbsp" }, { item: "ginger", amount: 1, unit: "tbsp" }], method: "1. Press tofu 20 minutes, cut into cubes, and crisp in a hot pan.\n2. Cook rice separately and keep covered.\n3. Blanch or steam edamame and broccoli until tender-crisp.\n4. Stir-fry carrots with ginger until fragrant.\n5. Combine soy sauce and sesame oil, then toss with tofu and vegetables.\n6. Serve over rice immediately." },
    f: { ingredients: [{ item: "chicken breast", amount: 3, unit: "lb" }, { item: "brown rice", amount: 4, unit: "cups" }, { item: "egg", amount: 6, unit: "whole" }, { item: "peas", amount: 3, unit: "cups" }, { item: "carrots", amount: 4, unit: "whole" }, { item: "onion", amount: 2, unit: "whole" }, { item: "low sodium soy sauce", amount: 0.5, unit: "cup" }, { item: "sesame oil", amount: 3, unit: "tbsp" }], method: "1. Cook rice in advance and chill so grains dry slightly.\n2. Scramble eggs in a wok and remove.\n3. Stir-fry diced chicken until fully cooked and browned.\n4. Add onion, carrots, and peas; cook until tender.\n5. Add chilled rice and toss over high heat.\n6. Return eggs and season with soy sauce and sesame oil." },
    g: { ingredients: [{ item: "chicken thighs", amount: 3, unit: "lb" }, { item: "greek yogurt", amount: 2, unit: "cups" }, { item: "tomato sauce", amount: 4, unit: "cups" }, { item: "light cream", amount: 1.5, unit: "cups" }, { item: "onion", amount: 2, unit: "whole" }, { item: "garlic", amount: 7, unit: "cloves" }, { item: "garam masala", amount: 2, unit: "tbsp" }, { item: "brown rice", amount: 3, unit: "cups" }], method: "1. Marinate chicken in yogurt, garlic, and half the garam masala for at least 30 minutes.\n2. Sear marinated chicken in batches until browned; set aside.\n3. Saute onions until golden, then add remaining garlic and spices.\n4. Stir in tomato sauce and simmer 10 minutes.\n5. Return chicken, add cream, and simmer gently until chicken is tender.\n6. Serve with brown rice and a squeeze of lemon." },
    h: { ingredients: [{ item: "chicken breast", amount: 3, unit: "lb" }, { item: "whole wheat pasta", amount: 2.5, unit: "lb" }, { item: "marinara sauce", amount: 6, unit: "cups" }, { item: "parmesan", amount: 1.5, unit: "cups" }, { item: "mozzarella", amount: 2, unit: "cups" }, { item: "garlic", amount: 6, unit: "cloves" }, { item: "olive oil", amount: 3, unit: "tbsp" }, { item: "basil", amount: 1, unit: "cup" }], method: "1. Season chicken and pan-sear until golden on both sides.\n2. Finish chicken in the oven until cooked through, then slice.\n3. Simmer marinara with garlic and basil for deeper flavor.\n4. Cook pasta to al dente and toss lightly with sauce.\n5. Layer chicken over pasta, add mozzarella and parmesan.\n6. Broil briefly to melt cheese and serve immediately." },
    i: { ingredients: [{ item: "lean ground beef", amount: 2.5, unit: "lb" }, { item: "kidney beans", amount: 4, unit: "cups" }, { item: "diced tomatoes", amount: 7, unit: "cups" }, { item: "bell pepper", amount: 4, unit: "whole" }, { item: "onion", amount: 2, unit: "whole" }, { item: "garlic", amount: 5, unit: "cloves" }, { item: "chili powder", amount: 2, unit: "tbsp" }, { item: "brown rice", amount: 3, unit: "cups" }], method: "1. Brown beef until deeply caramelized.\n2. Add onion, pepper, and garlic and cook until soft.\n3. Stir in chili powder and toast 30 seconds.\n4. Add tomatoes and beans and simmer uncovered until thick.\n5. Cook brown rice separately.\n6. Serve chili over rice with optional herb garnish." },
    j: { ingredients: [{ item: "chicken thighs", amount: 3, unit: "lb" }, { item: "quinoa", amount: 3, unit: "cups" }, { item: "cucumber", amount: 3, unit: "whole" }, { item: "tomatoes", amount: 4, unit: "whole" }, { item: "chickpeas", amount: 3, unit: "cups" }, { item: "feta cheese", amount: 1.5, unit: "cups" }, { item: "olive oil", amount: 4, unit: "tbsp" }, { item: "lemon", amount: 2, unit: "whole" }], method: "1. Marinate chicken with olive oil, lemon, garlic, salt, and oregano.\n2. Grill or roast chicken until charred edges and juicy center.\n3. Cook quinoa and cool slightly.\n4. Toss quinoa with chopped cucumber, tomatoes, and chickpeas.\n5. Add feta and a lemon-olive oil dressing.\n6. Slice chicken and serve over salad bowls." },
    k: { ingredients: [{ item: "beef chuck roast", amount: 4, unit: "lb" }, { item: "yellow onion", amount: 2, unit: "whole" }, { item: "carrots", amount: 5, unit: "whole" }, { item: "cremini mushrooms", amount: 6, unit: "cups" }, { item: "garlic", amount: 8, unit: "cloves" }, { item: "beef broth", amount: 5, unit: "cups" }, { item: "red wine", amount: 3, unit: "cups" }, { item: "thyme", amount: 6, unit: "sprigs" }], method: "1. Sear beef cubes in a Dutch oven until browned on all sides.\n2. Add onion, carrot, and garlic and cook until aromatic.\n3. Pour in red wine and reduce by about one-third.\n4. Add broth and thyme, then cover and braise at 325F until tender.\n5. Brown mushrooms separately and stir in near the end.\n6. Simmer uncovered to thicken and serve hot." },
    p: { ingredients: [{ item: "chicken thighs", amount: 3, unit: "lb" }, { item: "basmati rice", amount: 3, unit: "cups" }, { item: "onion", amount: 2, unit: "whole" }, { item: "garlic", amount: 5, unit: "cloves" }, { item: "turmeric", amount: 2, unit: "tsp" }, { item: "saffron", amount: 0.5, unit: "tsp" }, { item: "greek yogurt", amount: 1.5, unit: "cups" }, { item: "lemon", amount: 2, unit: "whole" }], method: "1. Bloom saffron in warm water for 10 minutes.\n2. Marinate chicken with yogurt, turmeric, garlic, and lemon.\n3. Sear marinated chicken until golden; finish cooking gently.\n4. Cook basmati rice until fluffy.\n5. Fold saffron water into rice and rest covered.\n6. Serve saffron rice with sliced chicken and onions." }
  };
}

function chooseProfileForRecipe(name, cuisine, profiles) {
  const n = normalizeText(name);
  const c = normalizeText(cuisine);
  if (n.includes("fried rice")) return profiles.f;
  if (n.includes("bourguignon") || n.includes("burgundy") || c.includes("french")) return profiles.k;
  if (c.includes("persian") || n.includes("saffron")) return profiles.p;
  if (c.includes("chinese")) return profiles.e;
  if (n.includes("curry")) return profiles.g;
  if (n.includes("bolognese") || n.includes("alfredo") || n.includes("orzo") || n.includes("pasta") || n.includes("lasagna")) return profiles.h;
  if (n.includes("chili")) return profiles.i;
  if (n.includes("enchilada") || n.includes("burrito") || n.includes("quesadilla") || n.includes("taco")) return profiles.d;
  if (n.includes("stir fry") || n.includes("noodles")) return profiles.e;
  if (n.includes("shawarma") || n.includes("greek") || c.includes("mediterranean") || c.includes("greek")) return profiles.j;
  if (n.includes("burger") || n.includes("meatloaf") || n.includes("hash") || c.includes("american")) return profiles.c;
  if (n.includes("soup") || n.includes("stew")) return profiles.a;
  if (n.includes("turkey")) return profiles.b;
  if (n.includes("beef")) return profiles.c;
  if (n.includes("chicken")) return profiles.a;
  return profiles.g;
}

async function generateCustomRecipe(name) {
  const curated = curatedRecipeForName(name);
  if (curated) return curated;
  if (!process.env.OPENAI_API_KEY) return localFallbackRecipe(name);
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      input:
        "Generate one accurate recipe for the exact requested dish (non-seafood, serves 6). " +
        "Do not substitute a different dish. Return strict JSON only with keys: name, method, ingredients. " +
        "ingredients must be an array of objects with keys item, amount, unit and numeric amount. " +
        `Requested dish: ${name}`
    })
  });
  if (!response.ok) throw new Error(`OpenAI error ${response.status}`);
  const parsed = safeParseRecipe((await response.json()).output_text || "");
  if (!parsed || !looksRelevantToRequest(name, parsed)) return localFallbackRecipe(name);
  return {
    id: `custom-${Date.now()}`,
    name: String(parsed.name || name),
    cuisine: inferCuisine(String(parsed.name || name)),
    servings: 6,
    method: String(parsed.method || "1. Prep.\n2. Cook.\n3. Serve."),
    ingredients: normalizeRecipe({ ingredients: parsed.ingredients }).ingredients
  };
}

function safeParseRecipe(text) {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    const obj = JSON.parse(text.slice(s, e + 1));
    return Array.isArray(obj.ingredients) ? obj : null;
  } catch {
    return null;
  }
}

function localFallbackRecipe(name) {
  const lowered = String(name || "").toLowerCase();
  let profile = profileLibrary().a;
  if (lowered.includes("beef")) profile = profileLibrary().c;
  if (lowered.includes("turkey")) profile = profileLibrary().b;
  if (lowered.includes("tofu") || lowered.includes("vegetarian")) profile = profileLibrary().e;
  if (lowered.includes("fried rice")) profile = profileLibrary().f;
  return {
    id: `custom-${Date.now()}`,
    name: `${name} (Fallback Recipe)`,
    cuisine: "Mixed",
    servings: 6,
    ingredients: profile.ingredients.map((x) => ({ ...x })),
    method: profile.method
  };
}

function curatedRecipeForName(name) {
  const lowered = String(name || "").toLowerCase();
  if (lowered.includes("beef burgundy") || lowered.includes("beef bourguignon") || lowered.includes("beef burgandy")) {
    return {
      id: `custom-${Date.now()}`,
      name: "Beef Bourguignon",
      cuisine: "French",
      servings: 6,
      ingredients: [
        { item: "beef chuck roast", amount: 4, unit: "lb" },
        { item: "turkey bacon", amount: 10, unit: "slices" },
        { item: "yellow onion", amount: 2, unit: "whole" },
        { item: "carrots", amount: 5, unit: "whole" },
        { item: "cremini mushrooms", amount: 6, unit: "cups" },
        { item: "garlic", amount: 8, unit: "cloves" },
        { item: "tomato paste", amount: 3, unit: "tbsp" },
        { item: "beef broth", amount: 5, unit: "cups" },
        { item: "red wine", amount: 3, unit: "cups" },
        { item: "olive oil", amount: 3, unit: "tbsp" },
        { item: "whole wheat flour", amount: 0.5, unit: "cup" },
        { item: "fresh thyme", amount: 6, unit: "sprigs" },
        { item: "bay leaf", amount: 2, unit: "whole" },
        { item: "baby potatoes", amount: 3, unit: "lb" }
      ],
      method:
        "1. Pat beef dry, cut into chunks, and season with salt and pepper.\n" +
        "2. In a Dutch oven, brown turkey bacon pieces in olive oil; remove and set aside.\n" +
        "3. Sear beef in batches until deeply browned; remove.\n" +
        "4. Add onion and carrots, cook until softened, then stir in garlic and tomato paste.\n" +
        "5. Sprinkle flour over vegetables and stir 1 minute.\n" +
        "6. Pour in red wine and scrape browned bits from the pan.\n" +
        "7. Return beef and bacon, add broth, thyme, and bay leaf. Bring to simmer.\n" +
        "8. Cover and braise at 325F for about 2.5 hours until beef is tender.\n" +
        "9. Saute mushrooms separately until browned, then stir into stew for the last 20 minutes.\n" +
        "10. Roast or boil baby potatoes and serve stew over potatoes."
    };
  }
  return null;
}

function looksRelevantToRequest(requestName, candidate) {
  const r = String(requestName || "").toLowerCase();
  const name = String(candidate?.name || "").toLowerCase();
  const ingredients = (candidate?.ingredients || []).map((i) => String(i?.item || "").toLowerCase()).join(" ");
  if (r.includes("beef") && !name.includes("beef") && !ingredients.includes("beef")) return false;
  if (r.includes("chicken") && !name.includes("chicken") && !ingredients.includes("chicken")) return false;
  if (r.includes("turkey") && !name.includes("turkey") && !ingredients.includes("turkey")) return false;
  if (r.includes("fried rice") && !name.includes("fried rice") && !ingredients.includes("rice")) return false;
  if ((r.includes("bourguignon") || r.includes("burgundy") || r.includes("burgandy")) && !ingredients.includes("beef")) return false;
  return true;
}

function normalizeUser(v) { const x = String(v || "").trim().toLowerCase(); return USERS.includes(x) ? x : ""; }
function normalizeWeek(v) { const x = String(v || "").trim().toLowerCase(); return WEEKS.includes(x) ? x : ""; }
function normalizeDay(v) { const x = String(v || "").trim().toLowerCase(); return DAYS.includes(x) ? x : ""; }
function normalizeServings(v) { const n = Number(v); if (!Number.isFinite(n)) return 6; const i = Math.round(n); return i >= 1 && i <= 24 ? i : 6; }
function recipeExists(id) { return getAllRecipes().some((r) => r.id === id); }
function norm(v) { return String(v || "").trim().toLowerCase(); }
function normalizeText(v) { return String(v || "").trim().toLowerCase().replace(/\s+/g, " "); }
function inferCuisine(name) {
  const n = normalizeText(name);
  if (n.includes("bourguignon") || n.includes("burgundy")) return "French";
  if (n.includes("teriyaki") || n.includes("edamame")) return "Japanese";
  if (n.includes("fried rice") || n.includes("stir fry") || n.includes("noodle")) return "Chinese";
  if (n.includes("curry")) return "Indian";
  if (n.includes("bolognese") || n.includes("alfredo") || n.includes("lasagna") || n.includes("orzo") || n.includes("parmesan")) return "Italian";
  if (n.includes("shawarma")) return "Middle Eastern";
  if (n.includes("greek")) return "Greek";
  if (n.includes("taco") || n.includes("enchilada") || n.includes("quesadilla") || n.includes("burrito")) return "Mexican";
  return "Mixed";
}
function safeReadJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } }
function writeJson(file, data) { fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8"); }

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 1_000_000) reject(new Error("Body too large"));
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(payload), "Cache-Control": "no-store" });
  res.end(payload);
}

function loadDotEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  for (const rawLine of fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
}
