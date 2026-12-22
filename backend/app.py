import json
from pathlib import Path
from flask import Flask, jsonify, request
from flask_cors import CORS

app = Flask(__name__)
# Enable CORS so a separately hosted frontend (GitHub Pages / Netlify / Live Server) can call this API
CORS(app)

# =====================================================================
# 1. EASILY TWEAKABLE CONSTANTS (Great for live code-walkthrough edits!)
# =====================================================================
GOAL_ADJUSTMENTS = {
    "cut": -450,       # Calorie deficit per day
    "maintain": 0,     # Maintenance calories
    "bulk": 350,       # Lean surplus per day
}

PROTEIN_PER_KG = {
    "cut": 2.2,        # Higher protein preserves muscle during a cut
    "maintain": 1.8,
    "bulk": 2.0,
}

FAT_CALORIE_SHARE = {
    "cut": 0.25,
    "maintain": 0.27,
    "bulk": 0.25,
}

ACTIVITY_MULTIPLIERS = {
    "sedentary": 1.2,
    "light": 1.375,
    "moderate": 1.55,
    "active": 1.725,
    "athlete": 1.9,
}

MEAL_CALORIE_SHARES = {
    "breakfast": 0.24,
    "lunch": 0.30,
    "snack": 0.17,
    "dinner": 0.29,
}

MEAL_ORDER = ["breakfast", "lunch", "snack", "dinner"]


# =====================================================================
# 2. DATA LOADING (Reads the 24-recipe JSON database into a Python list)
# =====================================================================
def load_recipes():
    data_path = Path(__file__).parent / "recipes.json"
    with data_path.open("r", encoding="utf-8") as file:
        return json.load(file)


RECIPES = load_recipes()


# =====================================================================
# 3. VALIDATION & CORE NUTRITION CALCULATIONS
# =====================================================================
def validate_user_input(data):
    """Checks user inputs using conditionals and returns (clean_data, error_message)."""
    try:
        weight = float(data.get("weight", 0))
        height = float(data.get("height", 0))
        age = int(data.get("age", 0))
    except (TypeError, ValueError):
        return None, "Weight, height, and age must be valid numbers."

    gender = str(data.get("gender", "")).lower()
    activity = str(data.get("activity", "")).lower()
    goal = str(data.get("goal", "")).lower()

    if weight < 30 or weight > 250:
        return None, "Weight must be between 30 kg and 250 kg."
    if height < 120 or height > 240:
        return None, "Height must be between 120 cm and 240 cm."
    if age < 14 or age > 90:
        return None, "Age must be between 14 and 90."
    if gender not in ("male", "female"):
        return None, "Gender must be 'male' or 'female'."
    if activity not in ACTIVITY_MULTIPLIERS:
        return None, "Invalid activity level selected."
    if goal not in GOAL_ADJUSTMENTS:
        return None, "Goal must be 'cut', 'maintain', or 'bulk'."

    return {
        "weight": weight,
        "height": height,
        "age": age,
        "gender": gender,
        "activity": activity,
        "goal": goal,
    }, None


def calculate_targets(user):
    """Computes BMR (Mifflin-St Jeor), TDEE, daily calories, and macro grams."""
    if user["gender"] == "male":
        bmr = (10 * user["weight"]) + (6.25 * user["height"]) - (5 * user["age"]) + 5
        min_safe_calories = 1400
    else:
        bmr = (10 * user["weight"]) + (6.25 * user["height"]) - (5 * user["age"]) - 161
        min_safe_calories = 1200

    tdee = bmr * ACTIVITY_MULTIPLIERS[user["activity"]]
    raw_target = tdee + GOAL_ADJUSTMENTS[user["goal"]]

    # Prevent extreme unsafe calorie cuts using a conditional floor check
    target_calories = round(max(raw_target, min_safe_calories))

    protein_g = round(user["weight"] * PROTEIN_PER_KG[user["goal"]])
    fat_g = round((target_calories * FAT_CALORIE_SHARE[user["goal"]]) / 9)

    remaining_carb_calories = max(target_calories - (protein_g * 4) - (fat_g * 9), 120)
    carbs_g = round(remaining_carb_calories / 4)

    return {
        "bmr": round(bmr),
        "tdee": round(tdee),
        "calories": target_calories,
        "protein": protein_g,
        "carbs": carbs_g,
        "fat": fat_g,
        "adjustment": GOAL_ADJUSTMENTS[user["goal"]],
    }


# =====================================================================
# 4. RECIPE SCALING & SELECTION FUNCTIONS (Loops + Conditionals)
# =====================================================================
def scale_ingredient(ingredient, scale_factor):
    """Scales one ingredient amount and rounds to kitchen-friendly numbers."""
    unit = ingredient["unit"]
    if unit == "to taste":
        return {"name": ingredient["name"], "amount": 0, "unit": unit}

    raw_amount = ingredient["amount"] * scale_factor

    if unit in ("g", "ml"):
        if raw_amount >= 20:
            scaled = max(5, round(raw_amount / 5) * 5)
        else:
            scaled = max(1, round(raw_amount))
    elif unit in ("egg", "eggs", "slice", "slices", "piece", "pieces", "wrap", "pita"):
        scaled = max(0.5, round(raw_amount * 2) / 2)
    else:
        scaled = round(raw_amount, 1)

    return {"name": ingredient["name"], "amount": scaled, "unit": unit}


def scale_recipe(recipe, target_meal_calories):
    """Returns a copy of a recipe scaled proportionally to hit target_meal_calories."""
    base_cal = recipe["baseMacros"]["calories"]
    scale_factor = round(max(0.5, min(2.2, target_meal_calories / base_cal)), 2)

    scaled_ingredients = []
    for item in recipe["ingredients"]:
        scaled_ingredients.append(scale_ingredient(item, scale_factor))

    return {
        "id": recipe["id"],
        "mealType": recipe["mealType"],
        "name": recipe["name"],
        "prepMinutes": recipe["prepMinutes"],
        "cookMinutes": recipe["cookMinutes"],
        "tags": recipe["tags"],
        "scaleFactor": scale_factor,
        "targetCalories": round(target_meal_calories),
        "macros": {
            "calories": round(recipe["baseMacros"]["calories"] * scale_factor),
            "protein": round(recipe["baseMacros"]["protein"] * scale_factor),
            "carbs": round(recipe["baseMacros"]["carbs"] * scale_factor),
            "fat": round(recipe["baseMacros"]["fat"] * scale_factor),
        },
        "ingredients": scaled_ingredients,
        "steps": recipe["steps"],
        "storageTip": recipe["storageTip"],
    }


def pick_best_recipe(meal_type, target_calories, goal):
    """Loops through all recipes in a meal slot and picks the strongest fit for the goal."""
    candidates = [r for r in RECIPES if r["mealType"] == meal_type]
    if not candidates:
        return None

    best_recipe = candidates[0]
    best_score = -99999

    for recipe in candidates:
        protein_ratio = recipe["baseMacros"]["protein"] / recipe["baseMacros"]["calories"]
        calorie_diff = abs(recipe["baseMacros"]["calories"] - target_calories)

        if goal == "cut":
            score = (protein_ratio * 1000) - (calorie_diff * 0.25)
        elif goal == "bulk":
            score = (recipe["baseMacros"]["calories"] * 0.35) + (protein_ratio * 400)
        else:
            score = -calorie_diff

        if score > best_score:
            best_score = score
            best_recipe = recipe

    return best_recipe


def sum_plan_macros(meals):
    """Sums macros across all 4 chosen daily meals."""
    totals = {"calories": 0, "protein": 0, "carbs": 0, "fat": 0}
    for meal in meals:
        totals["calories"] += meal["macros"]["calories"]
        totals["protein"] += meal["macros"]["protein"]
        totals["carbs"] += meal["macros"]["carbs"]
        totals["fat"] += meal["macros"]["fat"]
    return totals


# =====================================================================
# 5. REST API ENDPOINTS
# =====================================================================
@app.route("/api/health", methods=["GET"])
def health_check():
    return jsonify({"status": "ok", "recipeCount": len(RECIPES)})


@app.route("/api/recipes", methods=["GET"])
def list_recipes():
    meal_type = request.args.get("meal_type", "").lower()
    if meal_type:
        filtered = [r for r in RECIPES if r["mealType"] == meal_type]
        return jsonify({"count": len(filtered), "recipes": filtered})
    return jsonify({"count": len(RECIPES), "recipes": RECIPES})


@app.route("/api/recipes/<recipe_id>", methods=["GET"])
def get_recipe(recipe_id):
    for recipe in RECIPES:
        if recipe["id"] == recipe_id:
            return jsonify(recipe)
    return jsonify({"error": "Recipe not found."}), 404


@app.route("/api/plan", methods=["POST"])
def generate_plan():
    payload = request.get_json(silent=True) or {}
    clean_user, error = validate_user_input(payload)
    if error:
        return jsonify({"error": error}), 400

    targets = calculate_targets(clean_user)
    meals = []

    for meal_type in MEAL_ORDER:
        meal_target_cal = targets["calories"] * MEAL_CALORIE_SHARES[meal_type]
        chosen = pick_best_recipe(meal_type, meal_target_cal, clean_user["goal"])
        if chosen:
            meals.append(scale_recipe(chosen, meal_target_cal))

    return jsonify({
        "user": clean_user,
        "targets": targets,
        "meals": meals,
        "planTotals": sum_plan_macros(meals),
    })


@app.route("/api/swap", methods=["POST"])
def swap_meal():
    payload = request.get_json(silent=True) or {}
    meal_type = str(payload.get("mealType", "")).lower()
    current_id = str(payload.get("currentId", ""))

    try:
        target_calories = float(payload.get("targetMealCalories", 0))
    except (TypeError, ValueError):
        return jsonify({"error": "targetMealCalories must be a valid number."}), 400

    candidates = [r for r in RECIPES if r["mealType"] == meal_type]
    if not candidates:
        return jsonify({"error": f"Unknown meal type: {meal_type}"}), 400
    if target_calories <= 0:
        return jsonify({"error": "targetMealCalories must be greater than 0."}), 400

    # Cycle cleanly to the next recipe in the slot (loops back to 0 at the end)
    next_index = 0
    for index, recipe in enumerate(candidates):
        if recipe["id"] == current_id:
            next_index = (index + 1) % len(candidates)
            break

    chosen = candidates[next_index]
    scaled = scale_recipe(chosen, target_calories)
    scaled["slotPosition"] = next_index + 1
    scaled["slotTotal"] = len(candidates)
    return jsonify(scaled)


if __name__ == "__main__":
    app.run(debug=True, port=5000)
