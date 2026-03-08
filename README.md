# ShopCooking Family Meal Planner

Mobile-first app for:
- User assignment by name: levi, jaxon, jaiden, william, karisa
- 2-week meal calendar: Monday-Sunday for Week 1 and Week 2 (no dates)
- Public summary page (no password) with week/day/cook/meal and recipe links
- Shopping list only from meals actually scheduled on the calendar
- Cookbook tab with 50 recipes, ingredients, and cooking methods (includes Chicken Fried Rice)
- Editable recipes/ingredients/methods from the app
- Custom recipe generation with OpenAI API (or local fallback)
- All recipes configured for 6 servings

## Run

1. Optional: copy `.env.example` to `.env` and set `OPENAI_API_KEY`.
2. Start app:

```powershell
npm start
```

3. Open:

`http://localhost:7100`

For other devices on your home network:
`http://<your-computer-lan-ip>:7100`
