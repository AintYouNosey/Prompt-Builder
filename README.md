# Prompt Builder

**🌐 Web app: [aintyounosey.github.io/Prompt-Builder](https://aintyounosey.github.io/Prompt-Builder/)**

Prompt Builder comes in two versions:

- **Web app** (in `docs/`): runs in any modern browser on desktop, tablet or phone. Nothing to install.
- **Windows desktop app** (`StyleOrganizer.exe`): the original app, unchanged. Its guide is further down this page.

## Web app

The web app has the same four tabs as the desktop app (Styles, Character, Style Builder, Wildcards), the prompt footer as a side panel (a pull-up drawer on smaller screens), and the header tools (Duplicates, Random, Constrained, Chaos, Clear).

### Privacy

The app runs entirely in your browser. Files you import (CSV, JSON, wildcard TXT, `tags.json`), styles you create, saved characters and settings are stored only in your browser's local storage and IndexedDB. Nothing is uploaded, there is no server or account, and the page's Content Security Policy blocks requests to any other site. Clearing your browser's site data deletes everything, so use **⋮ Data → Export full backup** to keep a copy.

### Bundled presets

The web app ships with the general-purpose presets only:

- `styles_sfw_v2.csv` (587 styles)
- The SFW wildcard files (26 wildcards, each with a `_negative` pair)

The adult CSVs and `nsfw_all` wildcards in this repository are **not** bundled into the website, so the public site stays within GitHub's acceptable use policies. You can still load any of them yourself: drop the files onto the page or use **⋮ Data → Import**. They stay on your device like any other import.

### Importing your files

Drop files anywhere on the page, or use **⋮ Data → Import files**:

| File | Treated as |
| --- | --- |
| `.csv` | A Forge/A1111 style file (`name,prompt,negative_prompt[,description,category]`) |
| `.txt` | A wildcard, one option per line. `name.txt` and `name_negative.txt` pair into one row |
| `style_organizer_data.json` | The desktop app's data file: all CSVs, favourites, recents, usage, characters and quality words |
| `prompt_builder_backup_*.json` | A full backup exported from the web app (same format, plus wildcards and settings) |
| `tags.json` | Tag database for autocomplete, Similar search and Chaos (**⋮ Data → Import tags.json**) |

Without a `tags.json`, autocomplete and Chaos use the tags found in your loaded styles and wildcards.

### Notes on the web version

- Inserted weighted tags use InvokeAI syntax `(tag)1.0` by default. Switch to A1111/Forge `(tag:1.0)` in **⋮ Data → Settings**. The weight editor reads and writes both.
- Conflict detection flags a tag that one selection adds and another excludes, plus anything a style's description lists after `Conflicts:`.
- The prompt text boxes can be edited by hand. **↺ Rebuild** returns to the automatic prompt.
- Right-click a card, or tap its ⋯ button on touch screens, to copy, edit or delete it.

### Deploying to GitHub Pages

The site is the static `docs/` folder: plain HTML, CSS and JavaScript with no build step and only relative paths, so it works at `https://aintyounosey.github.io/Prompt-Builder/`.

**Option A: GitHub Actions (recommended).** `.github/workflows/pages.yml` runs the unit tests and then publishes `docs/` on every push to `main` that touches the web app.

1. Merge the web app branch into `main`.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **GitHub Actions**.
4. Open the **Actions** tab, select **Deploy web app to GitHub Pages**, and click **Run workflow** (or push any change to `docs/`).
5. After about a minute the site is live at <https://aintyounosey.github.io/Prompt-Builder/>.

**Option B: deploy from a branch.** In **Settings → Pages**, choose **Deploy from a branch**, then select `main` and the `/docs` folder. If you use this option, delete `.github/workflows/pages.yml` so the workflow doesn't fail on every push.

### Running locally

Browsers block module scripts on `file://` pages, so serve the folder instead of double-clicking `index.html`:

```sh
python3 -m http.server 8000 -d docs
# then open http://localhost:8000/
```

### Tests

```sh
node --test tests/unit.test.mjs          # CSV, JSON and tag parsing, prompt assembly, weights, conflicts, wildcard randomisation
python3 tests/e2e_test.py <base-url>     # browser test (needs Playwright); see the file header for setup
```

---

# Desktop app (StyleOrganizer.exe)

🎨 Style Organizer tab
What it does: Loads your CSV style files and displays them as a visual card grid so you can browse and pick styles without scrolling through a dropdown.
How to use it:

Hit ⊕ Load CSV to import any Forge/A1111 style CSV file
Cards are grouped by category automatically — LIGHTING_Golden_Hour goes under LIGHTING, STYLE_Watercolor goes under STYLE
Click a card to select it — its prompt gets added to the footer
Click again to deselect
★ on a card to favourite it
Right-click a card to copy its prompt, edit it, or delete it
Click a category header (▼/▶) to collapse/expand it — the app remembers which ones you had collapsed

Source toggles (top bar): each loaded CSV file gets its own toggle pill. Click to turn it on/off. You can have 5 CSVs loaded but only show 2 at once. ★ Favs and 🕑 Recent filter on top of whatever's toggled.
Sidebar: click any category to see only that category's cards.
Search: filters cards by name or prompt content across all visible sources.

👤 Character Builder tab
What it does: Structured fields for building a character description. Everything you type gets automatically formatted with context so you don't have to.
Example: Type red in Hair Colour → outputs red hair. Type 12 in Age → outputs 12 years old. Type sidecut in Hair Style → outputs sidecut hairstyle.
Fields available:

Body: Gender, Species, Age, Build, Height, Skin/Fur
Face: Eye colour, Eye shape, Nose, Lips, Facial hair, Expression
Hair: Colour, Style, Length, Texture
Clothing: Top, Bottom, Footwear, Accessories, Outfit style
Extra Positive: Free-type anything that doesn't fit the fields above
Character Negative: Things to exclude for this character (goes into the negative prompt)

🐾 Furry Mode toggle: flips Skin/Fur to Fur Colour, outputs red fur instead of red skin, and prepends anthro automatically if no species is specified.
Saved characters: Hit Save, give it a name, and the whole character is stored. Load it back any time — useful if you regularly generate the same character. All fields including furry mode and free-form notes are saved.

✚ Style Builder tab
What it does: Create new styles from scratch and add them to any of your loaded CSVs, or a brand new one you create here.
How to use it:

Type a Category (e.g. LIGHTING) and a Style name (e.g. Sunset) — the full name becomes LIGHTING_Sunset
The category field autocompletes from your existing categories
Type tags in the Positive or Negative tag fields — the tag autocomplete searches your tags.json as you type

Tag search modes (checkboxes above the field):

Default — searches tag names only
Similar — also matches synonyms, so typing woman can surface 1girl
Category — filter by tag category (Subject, Hair, Attire, etc.) with descriptions shown

Clicking a suggestion:

Normal click → inserts 1girl
⚖ Weighted toggle on → inserts (1girl)1.0 ready to adjust the weight
⚡ Brute Force toggle on → inserts 1girl, single girl, one woman, solo character (expands to all synonyms, for tags that have them)

Save to: dropdown lets you pick which CSV to add the style to — or create a brand new one with ✚ New CSV.
CSV Editor (bottom of this tab): pick any loaded CSV, browse all its styles, delete individual ones, and hit ⬇ Export CSV to save it as a shareable file. This is how you'd build and export something like pokemon.csv to share with friends.

🎲 Wildcards tab
What it does: Random prompt variation using .txt wildcard files. Put your wildcard files in a wildcards\ folder next to the exe.
How to use it:

Each .txt file appears as a row (e.g. Accessory, Lighting, Outfit)
＋ → picks a random line from that file and adds it to your positive prompt (row turns green)
－ → picks a random line and adds it to your negative prompt (row turns red)
You can have both ＋ and － active on the same wildcard at once
Click ＋ or － again on an active wildcard → re-rolls to a different line
🎲 Re-roll All → re-randomizes every active wildcard at once
×＋ / ×－ → remove just that side

If you have accessory.txt and accessory_negative.txt they automatically pair into one row — ＋ uses the positive file, － uses the negative file.
Wildcard contributions appear in the main footer prompt alongside your styles.

The footer (bottom, always visible)
This is where your full assembled prompt lives no matter which tab you're on.
Prompt order:

Quality words (editable in Character Builder tab)
Character fields
Selected styles (one block per style)
Wildcard picks

Copy buttons:

⎘ Copy Positive — just the positive prompt
⎘ Copy Negative — just the negative prompt
⎘ Copy Block — both together formatted as POSITIVE:\n...\n\nNEGATIVE:\n... for easy pasting

Weight Editor: if any selected styles contain weighted tags like (watercolor)1.3, sliders appear so you can nudge weights up or down without editing text. Each slider has a ↺ reset button.
Conflict detection: if two selected styles contradict each other (e.g. one adds flat lighting and another adds dramatic lighting) a red warning banner appears above the prompts telling you exactly which tags are clashing.

Header buttons (always visible)

🔍 Duplicates — scans all loaded styles for duplicate names or identical prompts across CSVs. Shows results with a Delete button for each duplicate found
🎲 Random — picks one random style from whatever you're currently viewing
🔀 Constrained — picks a random style but won't pick a second one from a category you already have selected
💥 Chaos — ignores your styles entirely, pulls random raw tags straight from tags.json with a slider for how many (1–30)
✕ Clear — deselects all selected styles


Example workflow

"I want to generate a red-haired wolf girl in a fantasy outfit with soft lighting"


Character Builder → Gender: female, Species: wolf, Hair Colour: red, Hair Style: long flowing, toggle 🐾 Furry Mode on → outputs female, wolf, red fur, long flowing hairstyle
Style Organizer → click STYLE_Fantasy + LIGHTING_Soft
Wildcards → hit ＋ on Outfit to randomly pick a fantasy outfit variation
Footer shows the full combined prompt
Hit ⎘ Copy Block → paste into InvokeAI → generate
