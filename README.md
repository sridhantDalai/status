# GitHub Status Contribution Simulator

A modular Node.js (ES Modules) GitHub contribution calendar simulator and genuine Git activity manager for previewing realistic, randomized GitHub contribution graphs.

> **Simulation Notice:** This project generates **simulated preview data only** (`data/contributions.json` + `preview/index.html`). It never fabricates historical commits, alters `GIT_AUTHOR_DATE` / `GIT_COMMITTER_DATE`, or manufactures artificial GitHub contributions.

## Features

- **Seeded Weighted Randomizer (`src/randomizer.js`)**: Deterministic `xmur3` + `Mulberry32` PRNG with calibrated regime switching that generates natural multi-day inactive gaps, scattered low-activity days, medium/high clusters, and rare peak days without repetitive weekly patterns.
- **GitHub X/Y Calendar Mapper (`src/calendar.js`)**: Uses Moment.js in UTC to map every day of the configured year onto GitHub's `(x, y)` grid (`52–54` week columns × `7` weekday rows), accurately handling starting weekdays and leap years (`365` vs `366` days).
- **JSON Data Storage (`src/generator.js`)**: Writes simulated activity entries (`date`, `count`, `level`, `type`, `x`, `y`) plus summary statistics asynchronously to `data/contributions.json`.
- **GitHub-Style Preview UI (`preview/index.html`)**: Interactive local HTML graph with 5 green intensity levels, Light/Dark GitHub theme toggle, month & weekday labels, hover tooltips, legend level filtering, and a clear simulation banner.
- **Genuine Git Manager (`src/gitManager.js`)**: Uses `simple-git` for repository status inspection, `user.name` / `user.email` identity verification, real current-date commits for genuine project changes, and confirmation-gated pushes.

## Project Structure

```text
status/
├── src/
│   ├── config.js       # Seed, year, probabilities, count ranges, colors, and server settings
│   ├── randomizer.js   # Seeded PRNG and weighted cluster/gap pattern algorithm
│   ├── calendar.js     # Moment.js year metadata, leap year handling, and X/Y cell mapping
│   ├── generator.js    # Orchestrates calendar generation and async JSON persistence
│   └── gitManager.js   # simple-git status, identity check, current-date commit, confirmed push
├── data/
│   └── contributions.json
├── preview/
│   └── index.html
├── scripts/
│   ├── generate.js     # CLI entry for npm run generate
│   ├── preview.js      # Local HTTP preview server for npm run preview
│   ├── status.js       # Repository & simulation status for npm run status
│   └── commit.js       # Genuine current-date commit + confirmed push helper
├── tests/
│   └── verify.js       # Node test suite verifying mapping, distribution, and Git integration
├── package.json
├── .gitignore
└── README.md
```

## Installation

Requirements: Node.js 18+ and Git.

```bash
npm install
```

## Usage

### 1. Generate a Simulated Calendar

Uses the defaults in `src/config.js`:

```bash
npm run generate
```

Generate a completely different pattern with a custom seed or leap year:

```bash
npm run generate -- --seed my-new-seed --year 2024
```

### 2. Preview the Visual Contribution Graph

Starts a local HTTP server and opens `preview/index.html` in your default browser:

```bash
npm run preview
```

Pass `--no-open` if you want to start the server without launching a browser window:

```bash
npm run preview -- --no-open
```

### 3. Check Git Repository & Identity Status

```bash
npm run status
```

### 4. Commit Genuine Changes (Current Date Only)

Stages real working-tree changes and commits with the current system timestamp (never alters commit dates). Add `--push` to prompt for explicit push confirmation:

```bash
npm run commit -- -m "Update simulator config"
npm run commit -- -m "Update simulator config" --push
```

### 5. Run Verification Tests

```bash
npm test
```

## Configuration (`src/config.js`)

| Option | Default | Purpose |
| --- | --- | --- |
| `seed` | `'github-status-2026'` | Deterministic seed; change for a different pattern |
| `year` | `2026` | Calendar year (supports leap years like `2024` or `2028`) |
| `inactiveProbability` | `0.30` | Probability of `0` simulated contributions (`level 0`) |
| `activityProbabilities.low` | `0.30` | Probability of `1–2` simulated contributions (`level 1`) |
| `activityProbabilities.medium` | `0.22` | Probability of `3–5` simulated contributions (`level 2`) |
| `activityProbabilities.high` | `0.14` | Probability of `6–9` simulated contributions (`level 3`) |
| `activityProbabilities.very-high` | `0.04` | Probability of `10–12` simulated contributions (`level 4`) |
| `levels` | `0..4` | Min/max count bounds and GitHub light/dark hex colors |
