# GitHub Status Contribution Generator

A Node.js (ES Modules) project that generates completely randomized GitHub contribution graphs with real backdated Git commits, varied green intensity levels (Levels 1–4), and naturally skipped inactive days (0 commits).

## How It Works

- **True Randomness by Default (`src/randomizer.js`)**: Uses `crypto` random seeds per run (or `--seed <value>` for reproducible patterns) to produce non-repetitive daily commit counts across 5 intensity tiers:
  - `inactive` (Level 0, `0` commits — ~25% skipped days)
  - `low` (Level 1, `1–2` commits — ~25%)
  - `medium` (Level 2, `3–5` commits — ~24%)
  - `high` (Level 3, `6–9` commits — ~16%)
  - `very-high` (Level 4, `10–15` commits — ~10%)
- **Rolling GitHub Profile Grid (`src/calendar.js`)**: Targets GitHub's exact 52-week rolling profile window ending today (never generating invisible future commits unless `--allow-future` is passed), or supports `--year <yyyy>`, `--days <N>`, and `--from`/`--to`.
- **Fast Real Git History (`src/gitManager.js`)**: Writes genuine non-empty commits via `git fast-import` using your verified `user.name` and `user.email`, placing past commits around midday UTC (`09:00–15:00 UTC`) so dates stay consistent across UTC, `+05:30`, and Americas timezones.
- **Automatic Commit Hook (`.githooks/post-commit`)**: When enabled (`npm run hooks:install`, auto-configured on `npm install`), any regular `git commit` automatically fills ungenerated days up to today without duplicating already-populated dates — so `git commit` + `git push` keeps your GitHub contribution status green automatically.
- **Local Visual Preview (`preview/index.html`)**: Interactive GitHub-style calendar viewer reflecting `data/contributions.json`.

## Quick Start

### 1. One-Command Generate, Commit & Push

```bash
npm run sync -- --yes
```

### 2. Generate Randomized Commits Manually

```bash
# Fill the rolling 52-week window ending today (skips dates already generated)
npm run generate

# Layer additional randomized commits onto existing dates
npm run generate -- --append

# Target a specific year or rolling day count
npm run generate -- --year 2025
npm run generate -- --days 90
```

Then push to GitHub:

```bash
git push
```

### 3. Commit & Push Helper

```bash
npm run commit -- -m "Update project" --push
```

### 4. Inspect Status & Preview Locally

```bash
npm run status
npm run preview
```

### 5. Run Verification Suite

```bash
npm test
```
