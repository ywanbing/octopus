# Octopus UI Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the approved reading-first Octopus workbench UI with a static prototype in `ui/` and matching React app landmarks/styles.

**Architecture:** Keep existing React data flow and command APIs. Add a static HTML/CSS prototype, then adapt existing `Sidebar`, `ContentPage`, and global CSS to expose the same three major workbench landmarks: Projects navigation, Release timeline, and Release reader.

**Tech Stack:** React 18, Vite, Ant Design 5, Vitest, Testing Library, static HTML/CSS.

## Global Constraints

- Do not change Tauri/Rust commands or persistence.
- Do not add a new UI framework.
- Preserve existing project grouping, project selection, release selection, sync, add project, and create group behavior.
- UI must prioritize Release reading: left project navigation, middle timeline, right large reader.
- Tests assert landmarks and user-observable behavior, not pixel-level style.
- Git commit messages must use Chinese.

---

### Task 1: Static prototype

**Files:**
- Create: `ui/index.html`
- Create: `ui/styles.css`
- Test: `src/app/staticPrototype.test.ts`

**Interfaces:**
- Produces static landmarks: `nav[aria-label="Projects"]`, `section[aria-label="Release timeline"]`, `article[aria-label="Release reader"]`.

- [ ] Run `npm test -- src/app/staticPrototype.test.ts` and confirm it fails because `ui/index.html` is absent.
- [ ] Create `ui/index.html` with fixed sample Octopus workbench content.
- [ ] Create `ui/styles.css` with the approved reading-first three-column visual design.
- [ ] Run `npm test -- src/app/staticPrototype.test.ts` and confirm it passes.

### Task 2: React landmark structure

**Files:**
- Modify: `src/features/sidebar/Sidebar.tsx`
- Modify: `src/features/releases/ContentPage.tsx`
- Test: `src/app/App.test.tsx`

**Interfaces:**
- `Sidebar` exposes the Projects navigation landmark.
- `ContentPage` exposes Release timeline and Release reader landmarks, visible sync status text, and a `Sync project` button.

- [ ] Run `npm test -- src/app/App.test.tsx` and confirm the reading-first test fails on missing landmarks.
- [ ] Change `Sidebar` root to a named project navigation landmark without changing callbacks.
- [ ] Change `ContentPage` structure labels/roles and visible sync labels without changing data flow.
- [ ] Run `npm test -- src/app/App.test.tsx` and confirm it passes.

### Task 3: Visual styling

**Files:**
- Modify: `src/styles.css`

**Interfaces:**
- CSS class names used by `Sidebar` and `ContentPage` implement the approved static visual direction.

- [ ] Replace the existing workbench styling with the approved design tokens and layout.
- [ ] Preserve focus-visible styles and responsive stacking.
- [ ] Run `npm test -- src/app/App.test.tsx src/app/staticPrototype.test.ts`.

### Task 4: Final verification

**Files:**
- Verify only.

- [ ] Run `npm test -- src/app/App.test.tsx src/app/staticPrototype.test.ts`.
- [ ] Run `npm run build`.
- [ ] Request code review for the completed UI redesign.
