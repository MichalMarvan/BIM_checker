# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Fixed
- An update from an older release no longer shows new pages with old styles and texts
- **IFC export** rewritten (`ifc-export.js`): correct STEP text encoding, typed values, quantities, shared property sets are copied instead of changing other elements, edits that cannot be written are reported
- **IDS validation** follows the current buildingSMART test corpus (334/334): ranges have no tolerance, units and temperature offsets, bounded/list/enumerated values, predefined types from the type object, XML Schema regular expressions (`^` and `$` are literal characters)
- **IDS editor** no longer loses data types, patterns, exclusive or zero bounds, several patterns, name restrictions or annotations when a facet is opened and saved
- **bSDD** fills in the names used in IFC files (property code, property set, data type, classification system) instead of display names
- Property set lists replaced with the official buildingSMART templates; two entities that do not exist in IFC removed
- **BCF 2.1 export** is valid against the official schema and carries the camera, selected elements and comments; import reads them back and updates a topic with the same GUID
- bSDD proxy accepts only the exact bSDD origin
- **3D viewer:** openings and all boolean operations are cut out of the elements, terrain and excavations stored in `IfcSite` are drawn, IFC 4.3 facilities appear in the spatial structure
- **3D viewer:** alignments follow station equations from IFC and LandXML, and focusing an alignment moves the camera to the right place
- **3D viewer:** area measurement no longer returns zero when the first points lie on one line
- **3D viewer:** visible tools and panels are available in English as well as Czech

- Pages open again when the server redirects `page.html` to `page` (Cloudflare Pages)
- Offline cache is renewed also when only a bundled library changes
- Elements that share a GUID with another element no longer disappear from search, tree and tables of the 3D viewer

- **3D viewer:** solids with free-form (spline) surfaces and inner voids, sloped flanges of rolled profiles, tapered solids and composite profiles in revolved solids are drawn in their real shape
- **3D viewer:** Czech names in schedules from Primavera and Excel are readable; tasks that end before they start are left out
- **3D viewer:** elements longer than 1 km (road and railway bodies, terrain) are no longer left out, and thin linear structures stay visible when the whole model is in view
- **3D viewer:** turning the model is smoother on weaker graphics cards: when the card cannot keep up, shading of corners and then resolution are reduced while the camera moves; a still picture keeps the full quality
- A file that the browser could not store is no longer listed as saved
- **IFC table:** Escape in a cell really cancels the edit (the cancelled value used to be written to the exported IFC), numbers are sorted by size, and the page warns before it is closed with unsaved edits

### Added
- **IFC table, editing:** a panel shows the properties of all selected elements and changes them at once, optionally only where nothing is filled in; properties and whole sets can be added, renamed and deleted
- IFC table: undo and redo, an overview of changes where each one can be reverted, and saving of all changed files at once
- IFC table: unfinished edits stay in the browser and are offered when the file is opened again
- IFC table: a value that does not match the type of the property is marked before saving; an added property gets the type it has at other elements
- IFC files uploaded on the home page are prepared in the background, so the IFC table and the 3D viewer open them without reading the whole file again; the state is shown next to each file
- IDS validation of large files is faster: only elements a specification can select are read
- **Files over 512 MB** open also in the validator, the IFC table and its export
- **3D viewer: all tools are on** and work with one selection: search (text or meaning), model tree, colours, saved selections, element table, issues with pins and BCF, image, PDF report and shared links
- **3D viewer, clashes:** computed on the real shape with the size of the overlap; touching elements are not reported; optional minimum gap; an issue can be made from a clash
- **3D viewer, two versions:** added, removed and changed elements in colours, with the old and new values
- **3D viewer, construction progress:** schedule by storeys, from CSV, MS Project, Primavera or the IFC file, with playback
- **3D viewer, walking** with solid floors and walls, **coordinates** of a point in S-JTSK and GPS, and **3D Tiles export** with an editable position
- **IFC table, comparing files:** choose what makes elements the same (type, layer, any property) and see which properties one file fills and another leaves out; a click opens the elements so the values can be added, and a CSV lists what each file has to add

### Changed
- **IFC table** rebuilt: the header and the name stay in view, thousands of rows scroll without pages, values that all elements share are listed above the table, every column shows how far it is filled and has its own filter, rows can be grouped, and the arrangement of columns is remembered. A cell opens with a double click or by typing; there is no separate edit mode
- **IFC table:** CSV files made in Czech use semicolons, so Czech Excel splits them into columns
- Dependencies updated, no known vulnerabilities left; DOMPurify inside the PDF library is 3.5.2. Development needs Node.js 22.12 or newer
- CI uses the `development` commit of the buildingSMART/IDS corpus with no accepted mismatches

## [0.12.0] - 2026-05-12

### Added
- **Local folder write-back (v2)** — desktop Chromium users can save edited IFC/IDS files directly to the connected folder
- **Projects: multiple local folders** — Settings → Storage lists local folders as named projects; radio-switch active project live, with confirm-on-unsaved guard. Editors, viewers, and validator pickers follow the active project. Legacy single-folder users are auto-migrated on first load.
- `LocalFolderStorageBackend.saveFileContent` — overwrite existing file with mtime conflict detection (`force` bypass option)
- `LocalFolderStorageBackend.writeNewFile` — create new file with auto-suffix (`_v2`, `_v3`...) on name collision
- `BIMSaveToFolderDialog` — reusable save dialog with overwrite/copy choices and conflict-resolution variant
- `BIMSaveFile` — centralized save helper routing per active backend (IDB → direct save; folder → dialog + FS write)
- `BIMProjects` API (`list / get / add / rename / remove / setActive / getActive`) with persistent handles in IDB v2 schema
- 3 new AI tools: `save_file_to_folder`, `check_folder_writable`, `get_file_mtime` (60 → 63 total)
- IDS Editor (`downloadIDS`) + IFC Viewer (`exportModifiedIFC`) save buttons route through `BIMSaveFile` in folder mode
- IDS Editor "Stáhnout IDS" + Validator "Export XLSX" buttons relabel to "Uložit do složky" in folder mode and write to disk via folder backend
- mtime tracking on file read; external change detection at save with force-bypass and copy-instead options
- +23 regression tests (773 → 796)

### Changed
- `showDirectoryPicker` now requests `mode: 'readwrite'` (was `'read'` in v1)
- `LocalFolderStorageBackend.isReadOnly()` returns `false` (was `true` in v1)
- IDB schema for `bim-checker-fs-handles` bumped v1 → v2 with new `projects` store; legacy `handles.root` migrated on first `BIMProjects.list()`
- Read-only banners and i18n strings updated to reflect full read/write
- v1 read-only guards preserved for delete/rename/create-folder operations (those remain blocked)
- SW cache bumped v48 → v54 across the combined v1+v2+projects effort

### Fixed
- Validator IFC/IDS pickers in folder mode: second-level folders now expand and files can be (de)selected — `data-folder-id` / `data-file-id` no longer strip `/` and `.` from path-based IDs
- Validator last-session restore in folder mode: hydrate decodes ArrayBuffer → UTF-8, and re-applies on `storage:backendChanged` (covers async backend restore and project switching)
- Parser IDS storage picker now honors folder backend (previously only IDB)
- Folder mode picker rebuilds metadata on each open so late async backend restore is reflected immediately

### Notes
- v1 + v2 + projects ship together in a single combined merge to master.
- CDE workflow end-to-end: pull from cloud → edit in BIM_checker → save back → cloud picks up the change.

## [0.11.0] - 2026-05-12

### Added
- **Local PC folder as storage backend (read-only v1)** — desktop Chromium users can connect a folder on disk and browse IFC/IDS files directly. Enables CDE-sync workflow (OneDrive/SharePoint/Box → BIM_checker).
- `StorageBackend` abstraction in `assets/js/common/storage.js` — `IndexedDBStorageBackend` (default) and `LocalFolderStorageBackend` (opt-in)
- `assets/js/common/local-folder-storage.js` — File System Access API wrapper (recursive scan, permission flow, read-only stubs)
- `assets/js/common/fs-handle-store.js` — `FileSystemDirectoryHandle` persistence in dedicated IndexedDB store
- `assets/js/common/first-launch-popup.js` — onboarding popup with state machine (null / dismissed / accepted / disabled, 7-day cooldown, max 3×)
- `assets/js/common/storage-card-folder-states.js` — homepage card rendering for 4 folder states (A/B/C/D)
- AI Settings modal: Storage Backend section (radio toggle + connect/change/disconnect)
- 4 new AI tools: `connect_local_folder`, `disconnect_local_folder`, `rescan_local_folder`, `get_storage_info` (total 56 → 60)
- ~30 new translation keys (CS + EN) under `storage.folder.*`, `storage.popup.*`, `settings.storage.*`, `ai.tool.localFolder.*`
- +33 regression tests (740 → 773)

### Changed
- 7 AI write tools (`delete_file`, `delete_folder`, `create_folder`, `rename_folder`, `move_file`, `move_files_batch`, `replace_file_content`) now refuse with `{ error: 'read_only_backend' }` when local folder backend is active
- Tool catalog `TOTAL_TOOLS` auto-updates from 56 → 60
- SW cache bumped v46 → v47

### Notes
- **v1 is read-only.** Write-back to disk (overwrite / save as copy) deferred to v2.
- Mobile / Firefox / Safari fall back to default IndexedDB backend transparently. Settings radio shows disabled "Requires Chrome / Edge on desktop".
- Browser support detection via `'showDirectoryPicker' in window`.
- Hard limit 2000 files per scan; warning at 500.

## [0.10.6] - 2026-05-11

### Added
- `data-i18n-content` attribute handler in i18n.js (translates `<meta>` content)
- `data-i18n-aria-label` attribute handler (translates accessibility labels)
- `resolvePreset(preset, lang)` export in agent-presets.js — locale-aware agent creation
- ~120 new translation keys (CS + EN) across page.title.*, page.meta.description.*, ai.tool.*, viewer.error.*, viewer.warn.*, validator.results.*, progress.*, chat.*, settings.*, update.*, wizard.*
- Regression test (`tests/test-suites/i18n-completeness.test.js`) — fails CI if CS chars appear in source outside allowlist
- +3 regression test cases (737 → 740)

### Changed
- 154+ hardcoded Czech strings replaced via `i18n.t()` across 22 source files
- Sample IDS in `parser.js` rewritten to English (international audience priority)
- `tool-defs.js` LLM-facing tool descriptions translated to English (industry default — 71 strings)
- Agent presets: dual `nameCs`/`nameEn`, `descriptionCs`/`descriptionEn`, `systemPromptCs`/`systemPromptEn` schema; consumer routes via `resolvePreset()` based on current UI language
- HTML `<title>` and `<meta name="description">` fallback text changed to English (SEO/share previews; i18n.t still translates at runtime)
- CSS `.file-tree-modern:empty::before` dual-language via `html[data-lang="cs"]` selector (default EN)
- `parser.js` Czech regex character classes converted to Unicode escapes (`á-ž` → `á-ž`)
- SW cache bumped v45 → v46

### Fixed
- External user-reported issue on LinkedIn: EN UI mode no longer leaks Czech text anywhere
- HTML comments in 2 pages translated CS → EN

### Notes
- Trigger: external user feedback on LinkedIn about incomplete EN translation
- `tool-defs.js` kept in English only (LLM-facing schema, not user-facing)

## [0.10.5] - 2026-05-11

### Added
- IFC Viewer mobile responsive (Phase 12f, completes Phase 12): upload + file-list stack, file cards full-width
- Controls (search + filter selects) stack vertically, iOS 16px font (no auto-zoom), 44px touch
- Column manager compact; Pset groups + prop items touch-friendly (44px)
- Data table keeps horizontal scroll (`overflow-x: auto` already in place); padding + font-size compacted
- Pagination container stacks vertically; buttons 44×44px
- Edit panel compact margins
- iOS-no-zoom rule extended to `.form-group select` + `.form-group input` (higher specificity than base)
- +5 smoke tests (732 → 737)

### Changed
- SW cache bumped v44 → v45

### Phase 12 complete summary
All 6 sub-phases delivered (12a–12f). Test growth 705 → 737 (+32). Single 1024px breakpoint. All controls 44px+. All inputs 16px font.

### Deferred
- Virtual-scrolled entity card list for IFC Viewer (1000s of rows)
- Master-detail card pattern for validator results
- Real drag-to-resize gestures on chat sheet
- Wizard/tour mobile redesign

## [0.10.4] - 2026-05-11

### Added
- Validator + Parser mobile responsive (Phase 12e): filters-grid stacks to single column, spec headers stack title/badge/stats vertically, results header stacks, presets panel controls stack
- Stat cards 2-column on phone (was auto-fit grid)
- Form inputs use `font-size: 16px` to prevent iOS auto-zoom on focus
- All interactive controls (selects, buttons, delete actions) enforced to ≥ 44×44px touch targets
- +5 smoke tests (727 → 732)

### Changed
- Validator section padding compacted on mobile (40px → spacing-lg)
- Parser ids-info-grid forced to single column at < 1024px (was < 768px)
- SW cache bumped v43 → v44

### Notes
- Desktop ≥ 1024px: no visual changes
- Source-order comment added in validator < 768px block to explain `.results-stats` 2-col override on phone
- Spec mentions master-detail card layout for results tables — deferred (current card list stacks adequately)

## [0.10.3] - 2026-05-11

### Added
- AI chat as bottom sheet < 1024px (Phase 12d): docks to bottom edge above bottom tab bar, full-width, rounded top corners, drag-handle pill on top of header
- Tap drag-handle area cycles 3 heights: default 60vh → expanded full → collapsed (header only)
- `assets/js/ai-ui/chat-panel-mobile.js` — IIFE handles tap-to-cycle, exposes `window.__bimChatPanelMobile`
- +5 smoke tests (722 → 727)

### Changed
- Phase 10 chat-heads stack HIDDEN < 1024px per mobile design spec — agent switching via launcher popover
- Mobile chat breakpoint raised from < 767px to < 1024px (matches Phase 12a foundation)
- Chat launcher button repositioned above bottom tabs on mobile
- 44px touch targets on chat panel header buttons (WCAG 2.5.5)
- SW cache bumped v42 → v43, `chat-panel-mobile.js` added to `ASSETS_TO_CACHE`

### Notes
- Desktop ≥ 1024px: no visual changes
- All 4 HTML pages include `chat-panel-mobile.js` as `defer` before AI init module

## [0.10.2] - 2026-05-11

### Added
- Homepage mobile responsive (Phase 12c): storage card headers stack on phone (title above 4 icon buttons row)
- `.btn-icon-modern` enforced to 44×44px touch targets (WCAG 2.5.5)
- Drop zones compact padding + smaller icon on phone
- `tools-grid-modern` and `about-grid` now single-column at < 1024px (matches mobile foundation breakpoint)
- +4 smoke tests (718 → 722)

### Changed
- SW cache bumped v41 → v42

### Notes
- No HTML/JS changes — drop zone click handler already triggers native file picker on touch, no DnD-only path

## [0.10.1] - 2026-05-11

### Added
- Mobile modals fullscreen < 1024px (Phase 12b): all `.modal-overlay` / `.modal-container` become fullscreen on phone + tablet
- Modal header sticky top, body scrollable, footer sticky bottom
- Supports both `.show` (legacy) and `.active` (AI Settings, Phase 7+) open-state classes
- Higher-specificity selectors `(.modal-overlay.show|.modal-overlay.active) .modal-container` override per-modal CSS (e.g., `.ai-settings-modal .modal-container { max-width: 720px }`) on mobile
- +4 smoke tests (714 → 718)

### Changed
- SW cache bumped v40 → v41
- `tests/test-runner.html` now links `mobile-nav.css` for CSS-presence assertions

### Notes
- Affected modals (verified): AI Settings, AI agent form, Bug Report, IDS storage picker, IFC storage picker, bulk edit, add pset, rename pset/property, XSD export, validation preset save/load.

## [0.10.0] - 2026-05-11

### Added
- Mobile/tablet responsive foundation (Phase 12a): sticky top bar (48px) + fixed bottom tab bar (64px) for viewports < 1024px
- `assets/css/mobile-nav.css` — styles for top bar, bottom tabs, breakpoint hiding of desktop navbar
- `assets/js/common/mobile-nav.js` — active-tab assignment from `<body data-page>` attribute
- 4 new i18n keys (CZ + EN): `mobile.nav.home`, `mobile.nav.validator`, `mobile.nav.parser`, `mobile.nav.viewer`
- safe-area-inset support for iPhone X+ notch + home indicator
- Settings button in mobile top bar opens existing AI agents modal

### Changed
- Existing desktop `.navbar` hidden < 1024px via media query
- `body` reserves 64px bottom padding < 1024px to clear fixed bottom tabs
- Footer tech badges hidden < 1024px; meta items wrap

### Notes
- Page content inside each route still uses the desktop layout — separate Phase 12b-f handle per-page mobile redesigns.

SW cache bumped v39 → v40.

## [0.9.0] - 2026-05-10

### Added
- Per-agent tool routing (Phase 11): `agent.enabledTools` whitelist filters `TOOL_DEFINITIONS` before each API call — drastically reduces Gemini payload for focused agents
- `assets/js/ai/tool-catalog.js`: 9 categories covering all 56 tools (single source of truth)
- `assets/js/ai/agent-presets.js`: 6 role-specific presets — Generalist, Storage Organizer, Validator, IDS Author, Settings Butler, IFC Analyst
- Settings tool picker: accordion grouped by category, counter "X/56", select-all/none + per-category toggles
- "Start from preset" dropdown when creating agents — prefills name, icon, system prompt, enabledTools
- ~70 new i18n keys (CZ + EN) for categories, presets, tool labels

### Changed
- `_safeAgent` in tool-agents.js now exposes `enabledTools` field to AI
- SW cache bumped v34 → v35

### Backward compatibility
- Existing agents with `enabledTools=undefined` continue to receive all 56 tools (zero behavior change)

## [0.8.0] - 2026-05-10

### Added
- Chat-heads UI (Phase 10): minimized chats become circular avatars above the launcher
- `assets/js/ai-ui/chat-heads.js` module — state mgmt + DOM render
- Hover slide-out label (8px gap from circle, spring ease)
- Ripple animation on chat-head when AI response arrives during minimize
- Overflow +N pill + popover for >5 active threads
- `settings.activeChatHeads` for cross-page persistence

### Changed
- Minimize button (▼) on chat panel now collapses panel to chat-head (not header strip)
- Close button (✕) removes the chat-head from the stack (thread persists in storage)
- SW cache bumped v30 → v31

## [0.7.0] - 2026-05-10

### Added
- AI tools (Phase 9c, 12 new): IDS deep-dive, validation drilldown, IFC analysis, IDS generation, bSDD stubs, Excel export
- `tool-bsdd.js` module — gated stubs for upcoming bSDD integration
- IDSXMLGenerator now loaded on homepage (was only on parser/viewer)
- AI catalog reaches 56 tools end-to-end

### Changed
- `tool-executor.js` `_bootstrap()` registers `tool-bsdd`
- SW cache bumped v29 → v30

## [0.6.0] - 2026-05-10

### Added
- AI tools (Phase 9b, 15 new): folder CRUD, file move/download/snippet/summary/replace, preset CRUD + apply, request_user_attention
- `tool-presets.js` module wraps `ValidationPresets` for chat-driven preset management
- Folder operations resolve user-friendly names; ambiguous matches return `ambiguous_folder` with candidates
- `download_file` triggers a real browser download via Blob + ObjectURL (no LLM payload bloat)
- `apply_preset` / `load_preset` integrate with Phase 8 cross-page autorun flag (sets bim_validator_autorun=1, navigates to validator)

### Changed
- `tool-executor.js` `_bootstrap()` now also registers `tool-presets`
- SW cache bumped v28 → v29

## [0.5.0] - 2026-05-10

### Added
- AI tools (Phase 9a, 13 new): settings (theme/language/wizard/PWA install/bug report) + agent CRUD
- `window.PWA.canInstall()` / `window.PWA.prompt()` programmatic install API
- `window.__bimAiActiveAgentId` global identifies the agent driving the current chat
- Active-agent guard: `update_agent`/`delete_agent` refuse with `cannot_modify_active` if target == active id
- `last_agent` guard: refuse to delete the only remaining agent

### Changed
- `tool-executor.js` `_bootstrap()` now also registers `tool-settings` and `tool-agents` modules
- SW cache bumped v23 → v24

## [0.4.0] - 2026-05-10

### Added
- AI tools / function calling (Phase 8): 15 tools across storage, validator, IDS, IFC, and UI
- Storage tools: list_storage_files, delete_file_from_storage
- Validator tools: list/add/delete validation groups, run_validation, get_validation_results
- IDS tools: list_ids_specifications
- IFC tools: search_ifc_entities, count_entities_by_type, find_ifc_files_with_entity, get_entity_properties, get_property_value
- UI tools: get_current_page, navigate_to_page
- Tool-call iteration loop in chat-panel (max 5 iterations)
- Cross-page write tool support via ValidationPresets last-session preset + `ai:applyLastSession` event
- LRU cache for parsed IFC files (max 3) to avoid re-parsing across tool calls
- Native browser confirm() dialogs for destructive operations
- 5 new i18n keys in CZ + EN: ai.chat.toolCalling, toolReturned, toolFailed, toolCancelled, maxIterations

### Fixed
- IFCParserCore: entity records now include the missing `id` (Express ID) field

## [0.3.0] — 2026-05-09

### Added
- AI chat infrastructure — settings UI for managing AI agents, bottom-right launcher with popover, right-side chat panel with persisted threads. 5 OpenAI-compatible providers (Ollama, Google AI, OpenAI, OpenRouter, Custom). Streaming responses via SSE.
- IndexedDB schema extension for AI: `ai_agents`, `ai_settings`, `ai_threads`, `ai_messages_<threadId>` keys in existing `bim_checker_storage` DB.
- 57 new CZ + EN i18n keys under `ai.*` namespace.

### Changed
- Three pages (validator, parser, viewer) gain a navbar settings icon and a bottom-right launcher button. Settings modal and chat panel are lazy-injected on first open.

### Internal
- New `assets/js/ai/` (logic) and `assets/js/ai-ui/` (UI) module trees.
- 46 new tests added across Tasks 1-14 (storage, agent-manager, ai-client, ui-integration, i18n). Final test count: 527.
- Tools (function calling) intentionally out of scope — framework wired with empty `tool-defs` and stub `tool-executor` so Phase 8+ can add BIM_checker-specific tools incrementally.

## [0.2.6] — 2026-05-09

### Added
- Validation presets — validator now persists group configurations as named presets in localStorage. Save/Load/Delete UI in a new panel above validation groups; presets reference files by name so newer file versions are picked up automatically.
- Auto-restore last session — opening the validator restores the most recent group configuration from a debounced last-session slot. CLS impact mitigated via reserved `min-height` during async hydration.
- Missing-file indicator — when a preset references a file that's no longer in IndexedDB storage, the group renders a dashed warning pill. Re-uploading the file (drop or storage picker) resolves the slot automatically.

### Changed
- `assets/js/common/validation-presets.js` (new) — singleton owning preset CRUD, debounced last-session save (500 ms), and BIMStorage-backed hydration.
- In-memory validation group shape extended with `missingIfcNames` and `missingIdsName` fields. Groups created via "Přidat skupinu" initialise these to empty; no regression for existing flows.

### Internal
- 37 new tests (32 unit + 5 integration). Total suite at 481 tests.

## [0.2.5] — 2026-05-08

### Fixed
- Cumulative Layout Shift on validator page reduced from 0.226 (Poor) to 0.000 (Good). Empty-state markup now rendered statically in HTML instead of injected from JS at DOMContentLoaded.
- PWA install button reserves its navbar slot via `visibility: hidden` instead of `display: none`, so the navbar no longer reflows by ~43 px when `beforeinstallprompt` fires.

### Added
- `tests/cls-debug.js` — Puppeteer-based CLS diagnostic that captures `layout-shift` PerformanceObserver entries with source elements and DOM mutations near each shift. Useful for catching CLS regressions.

## [0.2.4] — 2026-05-08

### Added
- IFC parser Web Worker pool — IFC content parsing now runs across up to 4 worker threads in parallel. UI thread stays at 60 FPS during parsing of multi-MB IFC files.
- `IFCParserCore` shared module — single source of truth for IFC parsing, called identically from worker and main-thread fallback.

### Changed
- `assets/js/validator.js parseIFCFileAsync` dispatches to WorkerPool when available; gracefully falls back to main-thread sync parsing when Worker API unavailable or worker init fails.
- `assets/js/workers/ifc-parser.worker.js` rewritten from 213 lines to ~30 — single PARSE message type, delegates to IFCParserCore.

### Internal
- Migrated 7 parsing helpers (extractGUID, extractName, decodeIFCString, splitParams, parsePropertySet, parseProperty, parseRelDefines) from validator.js to ifc-parser-core.js.
- 19 new tests (10 unit + 3 backward-compat snapshot + 6 worker integration).

## [0.2.3] — 2026-05-08

### Added
- `Compression` module — gzip-encode IFC/IDS file content in IndexedDB via native CompressionStream API. Typical 60–80% storage savings for text-based IFC files.
- Transparent compression in storage layer — `BIMStorage.saveFile` and `getFileContent` API unchanged for consumers.
- Backward compatibility via gzip magic-byte detection — legacy uncompressed files remain readable; lazy migration on next save.
- 21 new tests covering compression roundtrip, magic-byte detection, and storage integration.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.2] — 2026-05-08

### Added
- In-app bug report — bug button in navbar of all 4 pages opens a modal that creates a GitHub issue via Cloudflare Pages Function.
- Auto-attached metadata: app version, user agent, page path, language, timestamp, last 5 console errors.
- `ErrorHandler` ring buffer (5 entries) fed by `window.error` and `unhandledrejection` listeners.
- Anonymous reporting (no email/name field), no screenshot in v1, fallback link to manual GitHub issue when worker fails.

## [0.2.1] — 2026-05-08

### Fixed
- IFC Viewer: adding a property to an element that didn't have it (but the pset existed) now correctly extends the existing pset entity instead of creating a parallel pset, producing valid IFC output.
- IFC Viewer: editing quantity (`IFCELEMENTQUANTITY`) now preserves quantity entity types instead of overwriting with property entities.

### Added
- `IfcPsetUtils` shared utility module for IFC pset/qto parsing and manipulation (`assets/js/ifc/ifc-pset-utils.js`).
- Explicit case classification in `applyModificationsToIFC` (edit / add-prop / create-pset).
- 30 new tests covering all three modification cases plus roundtrip verification.

## [0.2.0] — 2026-05-08

### Added
- Unified IDS parser (`common/ids-parser.js`) — single source of truth shared by Parser/Visualizer and Validator pages.
- Full IFC class hierarchy support: applicability with `IFCWALL` now correctly matches subtypes (`IFCWALLSTANDARDCASE` etc.).
- `PredefinedType` matching in entity facets, including `USERDEFINED` → `ObjectType` fallback.
- XSD validation against official IDS 1.0 schema using xmllint-wasm. Banner on import, modal on export, fully offline (PWA-cached).
- Generated IFC class hierarchy data for IFC2X3 / IFC4 / IFC4X3 (`assets/data/ifc-hierarchy-*.json`).
- Generator script `scripts/generate-ifc-hierarchy.cjs` for refreshing hierarchy data when buildingSMART releases new IFC versions.

### Fixed
- Validator no longer silently treats unrecognized entity facet shapes as "match all" (now defaults to "no match").
- Spec cardinality (REQ/OPT/PROH badge) now correctly reflects `<applicability minOccurs/maxOccurs>` in source IDS.

### Internal
- ~50 new test cases (305 → 350).
- `validator.js` shed ~276 lines of duplicate parser code.
- Worker pool, validation orchestrator, and inline validation paths all updated to async signature for hierarchy preload.

## [Unreleased]

### Changed
- Documentation translated to English

### Fixed
- Dark mode heading visibility improvements

## [0.1.2] - 2025-01-XX

### Added
- Separate file storage for improved performance with large files
- Horizontal scroll speed limiter for tables

### Changed
- Major security and code quality refactoring

### Fixed
- Tekla IFC encoding support and splitParams parsing
- Loading overlay display using classList instead of style.display
- Loading overlay position in validator - centered on screen
- Storage key inconsistency causing 'Error loading data from storage'
- Critical bug in IFCRELCONTAINEDINSPATIALSTRUCTURE parsing
- IFC viewer spatial hierarchy for IFCELEMENTASSEMBLY
- Test for special character encoding (š not in ISO-8859-1)

## [0.1.1] - 2025-01-XX

### Added
- Internationalization (i18n) support - Czech/English bilingual UI
- Spatial tree structure for IFC Viewer
- IDS cardinality support (specification and facet level)
- Test sample files

### Changed
- Deployment migrated from Vercel to Cloudflare Pages
- Project prepared for open source publication
- Entity facet form simplified
- Editor buttons moved to Editor tab only

### Fixed
- Storage Module: File overwrite on duplicate names
- Storage Module: Added getFile() and support for name-based deletion
- Remaining test failures - achieved 100% test pass rate
- BIMStorage API and improved i18n
- Missing quotes in i18n.t() calls causing IFC storage crash
- Unified icons for IDS Parser and Validator

## [0.1.0] - 2025-01-XX

### Added
- Initial release
- IFC Viewer with multi-file support
- IDS Parser and Editor
- IDS-IFC Validator
- Local file storage using IndexedDB
- Dark mode support
- Export to Excel functionality

[Unreleased]: https://github.com/MichalMarvan/BIM_checker/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/MichalMarvan/BIM_checker/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/MichalMarvan/BIM_checker/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/MichalMarvan/BIM_checker/releases/tag/v0.1.0
