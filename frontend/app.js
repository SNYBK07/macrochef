// =====================================================================
// CONFIGURATION: Update the production URL after hosting your backend
// =====================================================================
const API_BASE_URL =
  window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1" ||
  window.location.protocol === "file:"
    ? "http://127.0.0.1:5000"
    : "https://macrochef-9l7d.onrender.com/";

// Application state
let selectedGoal = "bulk";
let currentTargets = null;
let currentMeals = [];
let allRecipes = [];

// DOM references
const apiStatusEl = document.getElementById("api-status");
const formEl = document.getElementById("macro-form");
const errorBannerEl = document.getElementById("error-banner");
const resultsSectionEl = document.getElementById("results-section");
const mealPlanGridEl = document.getElementById("meal-plan-grid");
const planTotalsBadgeEl = document.getElementById("plan-totals-badge");
const catalogGridEl = document.getElementById("catalog-grid");
const catalogCountEl = document.getElementById("catalog-count");
const modalEl = document.getElementById("recipe-modal");

// Helper to prevent unsafe HTML injection when rendering text
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showError(message) {
  errorBannerEl.textContent = message;
  errorBannerEl.classList.remove("hidden");
}

function clearError() {
  errorBannerEl.textContent = "";
  errorBannerEl.classList.add("hidden");
}

// =====================================================================
// 1. CHECK BACKEND HEALTH & LOAD FULL 24-RECIPE LIBRARY
// =====================================================================
async function checkBackendHealth() {
  try {
    const res = await fetch(`${API_BASE_URL}/api/health`);
    if (!res.ok) throw new Error("Non-OK health response");
    const data = await res.json();
    apiStatusEl.textContent = `API Connected · ${data.recipeCount} Recipes`;
    apiStatusEl.className = "status-pill online";
  } catch {
    apiStatusEl.textContent = "API Offline — start backend/app.py";
    apiStatusEl.className = "status-pill offline";
  }
}

async function loadCatalog(mealType = "all") {
  try {
    const query = mealType === "all" ? "" : `?meal_type=${encodeURIComponent(mealType)}`;
    const res = await fetch(`${API_BASE_URL}/api/recipes${query}`);
    if (!res.ok) throw new Error("Could not fetch recipes.");
    const data = await res.json();
    allRecipes = data.recipes;
    renderCatalog(allRecipes);
  } catch {
    catalogCountEl.textContent = "0";
    catalogGridEl.innerHTML = `<p class="macro-mini">Start the Flask backend to load the recipe catalog.</p>`;
  }
}

function renderCatalog(recipes) {
  catalogCountEl.textContent = String(recipes.length);
  catalogGridEl.innerHTML = "";

  recipes.forEach((recipe) => {
    const card = document.createElement("article");
    card.className = "meal-card";
    const totalMins = recipe.prepMinutes + recipe.cookMinutes;
    card.innerHTML = `
      <div class="meal-header">
        <span class="pill">${escapeHtml(recipe.mealType)}</span>
        <span class="macro-mini">${totalMins} min</span>
      </div>
      <h3>${escapeHtml(recipe.name)}</h3>
      <p class="macro-mini">
        ${recipe.baseMacros.calories} kcal · ${recipe.baseMacros.protein}g P ·
        ${recipe.baseMacros.carbs}g C · ${recipe.baseMacros.fat}g F
      </p>
      <div class="card-actions">
        <button type="button" class="btn-secondary">View Recipe</button>
      </div>
    `;
    card.querySelector("button").addEventListener("click", () => openModal(recipe, false));
    catalogGridEl.appendChild(card);
  });
}

// =====================================================================
// 2. GENERATE TARGETS & SCALED MEAL PLAN VIA POST /api/plan
// =====================================================================
async function handleFormSubmit(event) {
  event.preventDefault();
  clearError();

  const payload = {
    weight: Number(document.getElementById("weight").value),
    height: Number(document.getElementById("height").value),
    age: Number(document.getElementById("age").value),
    gender: document.getElementById("gender").value,
    activity: document.getElementById("activity").value,
    goal: selectedGoal,
  };

  try {
    const res = await fetch(`${API_BASE_URL}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (!res.ok) {
      showError(data.error || "Invalid input. Please check your numbers.");
      return;
    }

    currentTargets = data.targets;
    currentMeals = data.meals;
    renderTargets(data.targets);
    renderMealPlan();
    resultsSectionEl.classList.remove("hidden");
    resultsSectionEl.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch {
    showError("Could not reach the backend API. Make sure backend/app.py is running on port 5000.");
  }
}

function renderTargets(targets) {
  document.getElementById("res-calories").textContent = `${targets.calories} kcal`;
  const sign = targets.adjustment > 0 ? `+${targets.adjustment}` : `${targets.adjustment}`;
  document.getElementById("res-adjustment").textContent = `${sign} kcal vs TDEE`;
  document.getElementById("res-protein").textContent = `${targets.protein}g`;
  document.getElementById("res-carbs").textContent = `${targets.carbs}g`;
  document.getElementById("res-fat").textContent = `${targets.fat}g`;
  document.getElementById("res-bmr").textContent = targets.bmr;
  document.getElementById("res-tdee").textContent = targets.tdee;

  const pCal = targets.protein * 4;
  const cCal = targets.carbs * 4;
  const fCal = targets.fat * 9;
  const total = pCal + cCal + fCal || 1;

  document.getElementById("bar-protein").style.width = `${(pCal / total) * 100}%`;
  document.getElementById("bar-carbs").style.width = `${(cCal / total) * 100}%`;
  document.getElementById("bar-fat").style.width = `${(fCal / total) * 100}%`;
}

function renderMealPlan() {
  mealPlanGridEl.innerHTML = "";
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0 };

  currentMeals.forEach((meal, index) => {
    totals.calories += meal.macros.calories;
    totals.protein += meal.macros.protein;
    totals.carbs += meal.macros.carbs;
    totals.fat += meal.macros.fat;

    const card = document.createElement("article");
    card.className = "meal-card";
    const totalMins = meal.prepMinutes + meal.cookMinutes;
    card.innerHTML = `
      <div class="meal-header">
        <span class="pill">${escapeHtml(meal.mealType)}</span>
        <span class="macro-mini">x${meal.scaleFactor} · ${totalMins} min</span>
      </div>
      <h3>${escapeHtml(meal.name)}</h3>
      <p class="macro-mini">
        <strong>${meal.macros.calories} kcal</strong> · ${meal.macros.protein}g P ·
        ${meal.macros.carbs}g C · ${meal.macros.fat}g F
      </p>
      <div class="card-actions">
        <button type="button" class="btn-secondary view-btn">Cook Steps</button>
        <button type="button" class="btn-ghost swap-btn">Swap</button>
      </div>
    `;

    card.querySelector(".view-btn").addEventListener("click", () => openModal(meal, true));
    card.querySelector(".swap-btn").addEventListener("click", () => swapMeal(index));
    mealPlanGridEl.appendChild(card);
  });

  const diff = totals.calories - currentTargets.calories;
  const diffLabel = diff >= 0 ? `+${diff}` : `${diff}`;
  planTotalsBadgeEl.textContent =
    `Plan Total: ${totals.calories} kcal (${diffLabel}) · ` +
    `${totals.protein}g P · ${totals.carbs}g C · ${totals.fat}g F`;
}

// =====================================================================
// 3. SWAP MEAL VIA POST /api/swap (Cycles through all 6 slot recipes)
// =====================================================================
async function swapMeal(mealIndex) {
  const current = currentMeals[mealIndex];
  try {
    const res = await fetch(`${API_BASE_URL}/api/swap`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mealType: current.mealType,
        currentId: current.id,
        targetMealCalories: current.targetCalories,
      }),
    });
    if (!res.ok) throw new Error("Swap failed");
    const updatedMeal = await res.json();
    currentMeals[mealIndex] = updatedMeal;
    renderMealPlan();
  } catch {
    showError("Could not swap this meal. Check that the backend API is running.");
  }
}

// =====================================================================
// 4. MODAL CONTROLLER
// =====================================================================
function openModal(recipe, isScaled) {
  const macros = isScaled ? recipe.macros : recipe.baseMacros;
  document.getElementById("modal-meal-type").textContent = recipe.mealType;
  document.getElementById("modal-title").textContent = recipe.name;

  document.getElementById("modal-meta").textContent =
    `${macros.calories} kcal · ${macros.protein}g P · ${macros.carbs}g C · ${macros.fat}g F · ` +
    `Prep ${recipe.prepMinutes}m / Cook ${recipe.cookMinutes}m` +
    (isScaled ? ` · Scaled x${recipe.scaleFactor}` : " · Base 1 serving");

  const ingList = document.getElementById("modal-ingredients");
  ingList.innerHTML = "";
  recipe.ingredients.forEach((ing) => {
    const li = document.createElement("li");
    li.textContent = ing.unit === "to taste"
      ? `${ing.name} (to taste)`
      : `${ing.amount} ${ing.unit} ${ing.name}`;
    ingList.appendChild(li);
  });

  const stepList = document.getElementById("modal-steps");
  stepList.innerHTML = "";
  recipe.steps.forEach((step) => {
    const li = document.createElement("li");
    li.textContent = step;
    stepList.appendChild(li);
  });

  document.getElementById("modal-tip").textContent = `Meal Prep Tip: ${recipe.storageTip}`;
  modalEl.classList.remove("hidden");
}

function closeModal() {
  modalEl.classList.add("hidden");
}

// =====================================================================
// 5. EVENT WIRING
// =====================================================================
document.querySelectorAll(".goal-card").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".goal-card").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    selectedGoal = btn.dataset.goal;
  });
});

document.getElementById("demo-fill-btn").addEventListener("click", () => {
  document.getElementById("weight").value = "78";
  document.getElementById("height").value = "187";
  document.getElementById("age").value = "20";
  document.getElementById("gender").value = "male";
  document.getElementById("activity").value = "moderate";
});

document.querySelectorAll("#filter-tabs .tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll("#filter-tabs .tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    loadCatalog(tab.dataset.filter);
  });
});

formEl.addEventListener("submit", handleFormSubmit);
document.getElementById("modal-close").addEventListener("click", closeModal);
document.getElementById("modal-backdrop").addEventListener("click", closeModal);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeModal();
});

// Boot
checkBackendHealth();
loadCatalog("all");
