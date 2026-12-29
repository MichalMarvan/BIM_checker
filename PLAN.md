# BIM Checker – Plán práce

## Hotové (Done)

### Základní funkcionalita
- [x] IFC Multi-File Viewer s pokročilým vyhledáváním
- [x] IDS Parser a Vizualizér (strom, XML, regex vysvětlení)
- [x] IDS Editor (kompletní editor specifikací v prohlížeči)
- [x] IDS-IFC Validátor s Web Workers
- [x] PWA podpora (offline, instalace)
- [x] Bilingvální rozhraní CZ/EN
- [x] IndexedDB úložiště souborů
- [x] Cloudflare Pages deployment

### bSDD integrace
- [x] bSDD API service s cachingem a debounce
- [x] Autocomplete pro Classification, Property, Material
- [x] Searchable dictionary filter (350+ slovníků)
- [x] Cloudflare Pages proxy pro production bSDD API
- [x] Auto-transfer applicability → requirements
- [x] bSDD URI atribut v IDS XML (export i import)

### Excel roundtrip
- [x] Excel export/import všech facet typů
- [x] Requirements sheet pro classification/material/attribute
- [x] bSDD URI v Excel exportu
- [x] Šablona s Top 20 IFC4 property sets

### i18n (internacionalizace)
- [x] Kompletní překlad IDS editoru (modály, labels, chybové hlášky)
- [x] Překlad tooltipů na všech stránkách
- [x] Re-render editoru při přepnutí jazyka

### IDS validace correctness (Phase 1, 2026-05-08)
- [x] Sjednocení dvou paralelních IDS parserů do `assets/js/common/ids-parser.js`
- [x] IFC class hierarchy data + lazy-loaded `IFCHierarchy` modul (IFC2X3 / IFC4 / IFC4X3)
- [x] Subtype-aware applicability matching (`IFCWALL` chytí i `IFCWALLSTANDARDCASE` přes dědičnost)
- [x] PredefinedType matching včetně USERDEFINED + ObjectType fallback
- [x] XSD validace proti IDS 1.0 schématu přes xmllint-wasm
  - Bannér při importu, modální dialog před exportem, plně offline (PWA)
- [x] +50 nových testů (305 → 350)

### IFC Viewer — edit correctness (Phase 2, 2026-05-08)
- [x] Refaktor `applyModificationsToIFC` na tři jasně oddělené case (A edit / B add-prop / C create-pset)
- [x] Nová `IfcPsetUtils` knihovna (parsePsetHasProperties, addPropertyIdToPset, parsePropertyName, findPsetOnElement)
- [x] Případ B (přidat property do existujícího psetu na elementu) korektně rozšíří pset entitu místo vytvoření paralelního
- [x] Případ C izoluje nový pset (žádné sdílení s existujícím stejnojmenným)
- [x] Qto edit zachovává `IFCELEMENTQUANTITY` / `IFCQUANTITY*` entity types
- [x] +30 nových testů (350 → 380)

### In-app bug report (Phase 5, 2026-05-08)
- [x] Tlačítko 🐛 v navbaru všech 4 stránek
- [x] Modal s formulářem (název, popis, kroky k reprodukci)
- [x] Auto-attached metadata: app version, user agent, page path, language, timestamp, last 5 console errors
- [x] Cloudflare Pages Function `/api/bug-report` s origin check + rate limit (5/h, 20/d per IP) přes KV
- [x] GitHub Issues integrace (labels: bug-report, user-submitted, lang:cs|en)
- [x] Failsafe link na ruční GitHub issue creation
- [x] +17 nových testů

### IndexedDB compression (Phase 3a, 2026-05-08)
- [x] `Compression` modul nad native CompressionStream API (gzip)
- [x] Transparent compression v `StorageManager.addFile` + `getFileContent`
- [x] Backward compat přes magic-byte detection — legacy nezkomprimované soubory čitelné
- [x] Lazy migrace — staré soubory se zkomprimují při dalším save
- [x] Očekávaná úspora: 60–80 % místa v IndexedDB pro typické IFC
- [x] +21 nových testů

### IFC parser Web Worker (Phase 4, 2026-05-08)
- [x] Sjednocený `IFCParserCore` modul (sync pure parser, dual-context export)
- [x] Worker rewrite: 213 řádků → ~30 (thin PARSE wrapper)
- [x] Validator dispatchuje IFC parsing přes `WorkerPool` (4 paralelní workery)
- [x] Graceful fallback na main-thread, pokud worker init/parse selže
- [x] UI 60 FPS i během parsing — main thread je free
- [x] +19 nových testů (snapshot kompatibilita + worker integration)

### CLS hotfix (2026-05-08)
- [x] Validator empty-state přesunut z JS do statického HTML — eliminuje 0.19 layout shift na DOMContentLoaded
- [x] `pwaInstallBtn` rezervuje slot v navbaru přes `visibility: hidden` místo `display: none` — eliminuje 0.04 navbar wrap shift
- [x] CLS validatoru: 0.226 → 0.000 (Good); homepage 0.037 → 0.000; parser 0.040 → 0.003
- [x] `tests/cls-debug.js` — Puppeteer diagnostika pro budoucí CLS regrese

### Validation Presety (Phase 6, 2026-05-09)
- [x] `ValidationPresets` modul (localStorage CRUD + debounced last-session)
- [x] Pojmenované presety: save / load / delete + překryv konfirmace
- [x] Auto-restore last session na DOMContentLoaded (s CLS mitigací přes minHeight)
- [x] Reference podle jména souboru (verzování zadarmo via BIMStorage dedup)
- [x] Missing-file pily se ⚠️ markrem; auto-resolve při dodání souboru
- [x] +32 unit testů + 5 integračních testů

### AI chat infrastructure (Phase 7, 2026-05-09)
- [x] `chat-storage.js` modul — agents + threads + messages + settings v IndexedDB
- [x] 5 OpenAI-compatible provideři: Ollama (lokální), Google AI, OpenAI, OpenRouter, Custom
- [x] Streaming chat completion přes Server-Sent Events
- [x] Right-side chat panel s threads sidebarem + bottom-right kruhový launcher s popoverem oblíbených agentů
- [x] Settings modal s agent CRUD (provider, model, system prompt, temperature)
- [x] CZ + EN i18n (57 nových klíčů)
- [x] Mimo scope: tools / function calling (Phase 8+), 3D viewer integrace (Phase 9+)
- [x] +43 unit + integračních testů (518 → 527)

### AI tools / function calling (Phase 8, 2026-05-10) ✅
- [x] 15 tools (storage 2, validator 5, IDS 1, IFC 5, UI 2)
- [x] OpenAI function-calling protocol
- [x] Cross-page write tools via ValidationPresets last-session + `ai:applyLastSession` event
- [x] LRU cache (max 3) for parsed IFC files
- [x] Native confirm() for destructive ops (delete file, delete validation group)
- [x] Tool-call iteration loop in chat-panel (max 5 iterations)
- [x] Tool-call/result bubbles inline in chat
- [x] 56 new tests (527 → 583)

Branch: phase-8-ai-tools

## Phase 9a: User config + agents ✅
- [x] 13 tools (settings 8, agents 5)
- [x] Active-agent global (`window.__bimAiActiveAgentId`) prevents self-modification
- [x] Agent CRUD: list/create/update/delete with `cannot_modify_active` and `last_agent` guards
- [x] PWA programmatic API (`window.PWA.canInstall/prompt`)
- [x] ~28 new tests (587 → 615)

Branch: phase-9a-user-config-agents

## Phase 9b: Storage + presets + file ops ✅
- [x] 15 tools (folder CRUD 3, move 2, content 3, replace 1, presets 5, ui 1)
- [x] Folder name → id resolution with `ambiguous_folder` error on collisions
- [x] Native confirm() on destructive ops (delete folder, replace content, delete preset)
- [x] download_file uses Blob + ObjectURL, no LLM payload
- [x] apply_preset / load_preset cross-page via autorun flag (Phase 8 hotfix pattern)
- [x] ~32 new tests (621 → 652)

Branch: phase-9b-storage-presets

## Phase 9c: IDS deep-dive + IDS gen + bSDD + Excel ✅
- [x] 12 tools (IDS detail 2, validation drilldown 2, IFC analysis 2, IDS gen 3, bSDD stubs 2, Excel 1)
- [x] Spec/facet introspection via `IDSParser`
- [x] Validation failure drilldown reads `window.validationResults` (page-locked)
- [x] IDS XML generation via existing `IDSXMLGenerator` (homepage gets script tag for skeleton tool)
- [x] bSDD tools shipped as gated stubs returning `integration_disabled`
- [x] +20 new tests (652 → 672)

Branch: phase-9c-ids-validation-deep

## Phase 10: Chat-heads UI ✅
- [x] Stack circular avatars above launcher (max 5 + "+N" overflow)
- [x] Single-chat-active rule — opening a head minimizes the previously open one
- [x] Hover slide-out label (right→left, cubic-bezier spring)
- [x] Ripple unread state on stream completion while minimized
- [x] Persistence via `settings.activeChatHeads`; survives page navigation
- [x] +12 tests (672 → 684)

Branch: phase-10-chat-heads-ui

## Phase 11: Tool routing + preset agents ✅
- [x] Per-agent `enabledTools` whitelist filter v chat-panel
- [x] Tool catalog: 9 kategorií covering 56 toolů (`tool-catalog.js`)
- [x] 6 preset agentů (`agent-presets.js`): Generalist, Storage Organizer, Validator, IDS Author, Settings Butler, IFC Analyst
- [x] Settings UI tool picker (accordion + counter + per-cat select-all)
- [x] "Start from preset" dropdown při create-mode
- [x] Backward compat: existující agenti `enabledTools=undefined` = all 56 (no change)
- [x] +21 testů (684 → 705)

Branch: phase-11-tool-routing

## Phase 12a: Mobile foundation ✅
- [x] mobile-nav.css — sticky top bar (48px) + fixed bottom tabs (64px)
- [x] mobile-nav.js — active-tab class from `body[data-page]`
- [x] 4 i18n keys CZ+EN (`mobile.nav.home/validator/parser/viewer`)
- [x] Top bar + bottom tabs HTML on all 4 pages
- [x] Existing `.navbar` hidden < 1024px
- [x] Compact footer < 1024px (tech badges hidden)
- [x] safe-area insets for iPhone X+
- [x] +9 tests (705 → 714)

Branch: phase-12a-mobile-foundation

First piece of Phase 12 (mobile/tablet responsive). Pages still desktop layout inside — separate sub-phases handle each page's mobile redesign.

## Phase 12b: Mobile modals ✅
- [x] All `.modal-overlay` / `.modal-container` go fullscreen < 1024px
- [x] Both `.show` (legacy) and `.active` (AI Settings) open states supported
- [x] Modal header sticky top with close button
- [x] Body scrollable (`-webkit-overflow-scrolling: touch`)
- [x] Footer sticky bottom when present
- [x] Higher-specificity selectors (0,3,0) override `.ai-settings-modal .modal-container` + same-specificity rules in common.css / ids-editor-styles.css / ids-validator.css / ifc-viewer.css
- [x] +4 tests (714 → 718)

Branch: phase-12b-mobile-modals

Affects all existing modals: AI Settings, Bug Report, IDS/IFC storage pickers, bulk edit, add pset, rename pset/property, XSD export, validation result modals.

## Phase 12c: Homepage mobile ✅
- [x] Storage cards: header stacks (title on top, 4 icon buttons below)
- [x] `.btn-icon-modern` enforced to 44×44px on touch (WCAG 2.5.5)
- [x] Drop zones compact padding + smaller icon on phone
- [x] `tools-grid-modern` + `about-grid` single-column at < 1024px (was < 768px)
- [x] +4 tests (718 → 722)

Branch: phase-12c-homepage-mobile

No HTML/JS changes — drop zone click→file-picker already works on touch.

## Phase 12d: Chat bottom sheet ✅
- [x] Chat panel docks to bottom edge < 1024px (full-width, above bottom tabs, rounded top corners)
- [x] Drag-handle pill (40×4px) at top of header
- [x] Tap handle cycles 3 heights: default (60vh) → expanded (full) → collapsed (header-only)
- [x] `assets/js/ai-ui/chat-panel-mobile.js` IIFE, exposes `window.__bimChatPanelMobile`
- [x] Phase 10 chat-heads stack hidden < 1024px (per spec — agent switching via launcher popover)
- [x] Launcher button repositioned above bottom tabs
- [x] +5 tests (722 → 727)

Branch: phase-12d-chat-bottom-sheet

## Phase 12e: Validator + Parser mobile ✅
- [x] Validator filters-grid stacks (1 col); spec-header stacks; results-header stacks; presets panel stacks
- [x] Stat cards 2-column on phone (was 4 auto-fit)
- [x] Form inputs `font-size: 16px` to prevent iOS auto-zoom on focus
- [x] All interactive controls ≥ 44×44px touch (min-width + min-height)
- [x] Compact section padding (40px → spacing-lg/md)
- [x] Parser ids-info-grid stacks; cards compact
- [x] +5 tests (727 → 732)

Branch: phase-12e-validator-parser-mobile

Note: per-row master-detail card layout for results tables (per spec line 95) deferred — current results stay as desktop-style cards which stack adequately at < 1024px.

## Phase 12f: IFC Viewer mobile ✅
- [x] Upload section + file-list stack vertically; file cards full-width
- [x] Controls (search + filter selects) stack; iOS 16px no-zoom; 44px touch
- [x] Column manager + Pset groups + prop items: compact padding, 44px tap targets
- [x] Data table keeps horizontal scroll (overflow-x); padding compact; smaller font-size
- [x] Pagination container stacks info above controls; buttons 44×44px
- [x] Edit panel compact margins/padding
- [x] iOS-no-zoom rule covers `.form-group select` + `.form-group input` (higher specificity than base)
- [x] +5 tests (732 → 737)

Branch: phase-12f-ifc-viewer-mobile

Note: full virtual-scrolled card list (per spec line 102) deferred — keeps table with horizontal scroll. Future enhancement.

---

## Phase 12 COMPLETE 🎉

Six sub-phases delivered:
- 12a Foundation (top bar + bottom tabs, 1024px breakpoint)
- 12b Modals (fullscreen modals < 1024px)
- 12c Homepage (storage card stack, 44px touch, compact drop zones)
- 12d Chat bottom sheet (docked panel, drag handle, chat-heads hidden)
- 12e Validator + Parser (stacked filters/headers, iOS 16px)
- 12f IFC Viewer (stacked controls, compact table, horizontal scroll)

Test growth: 705 → 737 (+32 mobile tests).
SW cache progression: v39 → v45.
Single breakpoint `< 1024px` across all sub-phases.
All interactive controls ≥ 44×44px touch (WCAG 2.5.5/2.5.8).
All form inputs `font-size: 16px` (no iOS Safari auto-zoom).

Deferred for future polish:
- Virtual-scrolled entity card list (Viewer)
- Master-detail card pattern for validator results table
- Real drag-to-resize gestures on chat sheet
- Wizard/tour mobile redesign

## i18n Complete EN Localization ✅
- [x] i18n.js engine extended: `data-i18n-content` (meta tags) + `data-i18n-aria-label` (accessibility)
- [x] ~120 new translation keys CS+EN (page.title, page.meta.description, ai.tool.*, viewer.error, etc.)
- [x] 154+ hardcoded CS strings replaced via `i18n.t()` across 20 source files
- [x] Sample IDS in parser.js rewritten to English (international audience)
- [x] Agent presets: dual CS/EN schema with locale-aware `resolvePreset()` resolution
- [x] tool-defs.js (LLM-facing) translated CS → EN (71 strings)
- [x] CSS `.file-tree-modern:empty::before` dual-language via `[data-lang="cs"]` selector
- [x] Regression test enforces no CS chars outside allowlist (i18n-completeness.test.js)
- [x] +3 regression tests (737 → 740)

Branch: i18n-cleanup-complete-en

Trigger: external user feedback on LinkedIn about incomplete EN translation.

## Local Folder Storage v1 (Read-only) ✅
- [x] StorageBackend abstraction (`IndexedDBStorageBackend` + `LocalFolderStorageBackend`)
- [x] FS Access API integration (`showDirectoryPicker`, recursive scan, `getFile`)
- [x] `FileSystemDirectoryHandle` persistence in dedicated IndexedDB store
- [x] Permission flow (granted / prompt / denied) with banner-based reconnect
- [x] First-launch popup with onboarding state machine (null / dismissed / accepted / disabled, 7-day cooldown, max 3×)
- [x] AI Settings modal: Storage Backend section with radio toggle + connect/change/disconnect buttons
- [x] Homepage storage cards: 4 states (A IndexedDB / B granted / C reconnect / D unavailable)
- [x] 4 new AI tools: `connect_local_folder`, `disconnect_local_folder`, `rescan_local_folder`, `get_storage_info` (60 total tools)
- [x] Read-only guards on 7 AI write tools (`delete_file`, `create_folder`, `rename_folder`, `delete_folder`, `move_file`, `move_files_batch`, `replace_file_content`)
- [x] Hard limit 2000 files + warning at 500
- [x] ~30 new translation keys (CS + EN) under `storage.folder.*`, `storage.popup.*`, `settings.storage.*`, `ai.tool.localFolder.*`
- [x] +33 new tests (740 → 773)

Branch: local-folder-storage-v1

v1 = read-only (browse files from disk). Write-back deferred to v2.
Desktop Chromium only; mobile/Firefox/Safari fall back gracefully to IndexedDB.
Use case: connect to a CDE-sync folder (OneDrive/SharePoint/Box) and validate/parse/view IFC/IDS files directly.

## Local Folder Storage v2 (Write-back) ✅
- [x] LocalFolderStorageBackend: `readwrite` permission at connect, `saveFileContent` + `writeNewFile`
- [x] mtime tracking on read, external change detection at save with `force` bypass
- [x] Auto-suffix on filename collision (`_v2`, `_v3`...)
- [x] `BIMSaveToFolderDialog` component (overwrite/copy variant + conflict variant)
- [x] `BIMSaveFile` helper — centralized save routing per backend
- [x] IDS Editor save (`idsEditorCore.downloadIDS`) routed through helper in folder mode
- [x] IFC Viewer edit save (`exportModifiedIFC`) routed through helper in folder mode
- [x] 3 new AI tools (`save_file_to_folder`, `check_folder_writable`, `get_file_mtime`) — 63 total
- [x] Delete/rename/create-folder remain blocked (read-only guards from v1 preserved)
- [x] +23 new tests (773 → 796)

Branch: local-folder-storage-v2 (stacked on v1; PR combines both for one merge).

CDE workflow end-to-end: pull from cloud → edit in BIM_checker → save back → cloud picks up the change.

---

## Projects: multi-folder support ✅
- [x] `BIMProjects` API (`list / get / add / rename / remove / setActive`) with persistent handles in IDB v2 schema
- [x] Settings → Storage rewritten with project list, add/rename/remove, radio-switch active
- [x] Live backend swap on switch (no navigation); confirm guard when editor has unsaved changes
- [x] Auto-migration of legacy single-handle (one-shot, on first `list()` call)
- [x] `LocalFolderStorageBackend.connect()` auto-registers project (dedup via `isSameEntry`)
- [x] Save-target globals (`_currentIDS*` / `_currentIFC*`) reset on switch
- [x] Validator pickers + last-session restore fixed for folder mode (path-based IDs preserved; `storage:backendChanged` re-applies session after async restore)
- [x] `Stáhnout IDS` / `Export XLSX` buttons relabel to `Uložit do složky` in folder mode and write through folder backend

---

## K dokončení (TODO)

### Vysoká priorita

- [x] **Registrace domény u buildingSMART** – `checkthebim.com` přidán na CORS whitelist (potvrzeno Erik Baars, duben 2026), proxy odstraněn

### Střední priorita

- [ ] **AI chat-heads UI** (Phase 9, **až po Phase 8 tools**) – Minimalizované chaty se zobrazí jako kruhová kolečka (avatar agenta + krátký popisek nastavený v settings) stackovaná nad hlavním 🤖 launcherem. Style á la Facebook Messenger chat heads. Umožní paralelní konverzace s více agenty s rychlým přepínáním.

- [ ] **IDS šablony** – Předdefinované specifikace pro běžné use cases
  - Šablona pro požární bezpečnost
  - Šablona pro energetický štítek
  - Šablona pro koordinační model

- [ ] **BCF export** – Export výsledků validace do BIM Collaboration Format
  - Standardní formát pro issue tracking v BIM

- [ ] **Lazy loading s cache** – Načítat obsah souborů až když je potřeba
  - LRU cache s konfigurovatelným limitem
  - Rychlejší start aplikace s mnoha soubory

### Nízká priorita

- [ ] **Virtual scrolling** – Pro strom souborů s 1000+ položkami
- [ ] **Incremental updates** – Ukládat jen změněné části dat v IndexedDB
- [ ] **Batch operace IndexedDB** – Seskupit více operací do jedné transakce

---

## Poznámky
- Projekt běží na Cloudflare Pages z GitHubu (auto-deploy při push)
- Doména: checkthebim.com
- Testy: 283 testů (Puppeteer + custom Jasmine-like framework)
- Stack: Vanilla JS, žádné frameworky, čistě client-side

## 3D viewer: kompatibilita exportérů (Revit/Tekla/merged) ✅ (2026-07-07)
- [x] Jednotky: `parser/units.js` — IfcProject.UnitsInContext má prioritu, podpora IfcConversionBasedUnit (FOOT), per-context scale mapa pro Xbim merged soubory s mixem mm/m (D226X)
- [x] Geometrie: cache tessellace pro IfcMappedItem instance (`_leafGeomCache`) — 197MB Revit interiér (2M entit, 69k meshů) se dřív nenačetl vůbec, teď ~7,7 min na RPi5
- [x] Vykreslení: IfcOpeningElement + IfcSpace se nekreslí jako solidy (`HIDDEN_PRODUCT_TYPES`) — otvory dveří/oken už nejsou zakryté
- [x] Feature edges: memo přes leafId + auto-skip nad 20k itemů
- [x] `parser/product-detect.js` — dynamická detekce produktových typů (IfcFurniture, IfcFlowTerminal, IfcLightFixture… dřív neviditelné pro search/strom/bbox/RAG/diff)
- [x] Diagnostika: `scripts/analyze-ifc-coverage.js`, `scripts/debug-bigload.js`, `scripts/debug-phases.js`
- [x] +9 testů (911 celkem), SW cache v135 → v136

Branch: 3d-viewer-integration

## 3D viewer: Tekla geometrie + responzivní načítání ✅ (2026-07-07)
- [x] IfcRevolvedAreaSolid přepsán z lathe aproximace na korektní ring-sweep kolem IfcAxis1Placement (osa 100+ m od profilu = zakřivené vaznice; dřív levitovaly o desítky metrů) + podpora děr v profilu (RHS trubky) + end caps
- [x] IfcVoidingFeature/IfcOpeningStandardCase do HIDDEN_PRODUCT_TYPES (Tekla vrtné/řezné reference — 31m kruhy v D222_SO127401_SKR)
- [x] addModel async s kooperativními yieldy (~33 ms budget) — viewport žije během stavby geometrie; pauza renderingu jen přes parse worker fázi
- [x] Detekce software WebGL (SwiftShader/llvmpipe) → SSAO off + pixelRatio 1 na slabých strojích
- [x] +4 testy (915 celkem), import mapa three v test-runneru, SW cache v137

## 3D viewer: zachování pohledu při dávkovém načítání ✅ (2026-07-07)
- [x] fitAll jen pro první model na prázdné scéně — další loady drží uživatelský pohled (dřív 290 souborů = 290 resetů kamery)
- [x] Pauza renderingu při parse/IO jen na software GL — HW-akcelerované stroje mají plynulý orbit i během načítání
- [x] `window.__loadIfcFromStorage` expose pro debug harness, SW cache v138

## 3D viewer: paralelní načítání + RAM dieta ✅ (2026-07-07)
- [x] Picker batch: 2 souběžné lajny (pipeline overlap — geometrie jednoho modelu na main threadu, parse dalšího ve workeru); race-safe initial fit
- [x] RAM: raw text + vstupní buffer uvolněny hned po parse (−2× velikost souboru na model v letu)
- [x] RAM: merged mód sdílí cached leaf geometrii mezi IfcMappedItem instancemi (bez klonů; legacy path klony drží kvůli federation bake)
- [x] Feature-edge cap >20k itemů platí i pro merged path
- [x] Ověřeno headless: 4 modely souběžně přes reálnou page cestu, kamera zachována; end-to-end RAM měření 197MB Revitu na RPi5 vyteklo z timeoutu (stroj je pomalý) — korektnost potvrzena, číslo chybí

## 3D viewer: .bimcache — cache načtených modelů v1 (IndexedDB) ✅ (2026-07-07)
- [x] `cache/model-cache.js` — binární serializace hotového modelu (merged geometry buffery, element tabulky, hrany, kompaktovaný index entit, vrstvy, geo-coords); versioned formát (CACHE_FORMAT_VERSION + GEOMETRY_PIPELINE_VERSION — bump při změně geometry pipeline!)
- [x] `cache/cache-store.js` — IndexedDB store klíčovaný SHA-256 obsahu, LRU evikce při quota
- [x] engine.exportModelCache / loadModelFromCache; viewer.addModelFromCache (sdílená registrace s addModel přes _finishMergedModel)
- [x] Integrace v loadIfcFromStorage: hash → hit (skip parse+triangulace) / miss (load → export před federation bake → async put); ?cache=0 bypass; status „⚡ cache"
- [x] Ověřeno headless: 2. načtení stejného souboru — engine část 32 ms místo ~9 s; tabulky/bbox/vlastnosti identické
- [x] +3 testy (918 celkem), SW v140
- [ ] v2: zápis .bimcache do připojené složky (`BIM_checker/cache/`) — přenositelnost mezi počítači; vyžaduje write permission ve folder storage

## 3D viewer: .bimcache v2 — přenositelná cache v připojené složce ✅ (2026-07-07)
- [x] `cache/folder-cache.js` — zrcadlení .bimcache do `<složka>/BIM_checker/cache/<sha256>.bimcache` přes File System Access API (handle z fs-handle-store; jen queryPermission, žádný extra prompt — connect flow už žádá readwrite)
- [x] Lookup pořadí: IndexedDB → složka (s backfillem IDB při hitu ze složky); zápis do obou vrstev; graceful degradace (bez složky/permission/Chromium = no-op)
- [x] Status rozlišuje „⚡ cache" vs „⚡ cache (složka)"
- [x] Testy přes OPFS root jako reálný FileSystemDirectoryHandle (+2, celkem 920); e2e simulace přenosu: IDB wipe → hit ze složky za 6 ms + backfill
- [x] SW v141

## 3D viewer: niveleta (LandXML), staniční řezy + gizmo ✅ (2026-07-08)
- [x] LandXML niveleta import zprovozněn — `alignment/vertical-profile.js` parsuje vertikální profil (PVI, kruhové i parabolické oblouky), doplňuje 3D výšku k horizontální ose; jednotky z LandXML `<Units>` (metric/imperial), detekce formátů a graceful warnings při chybějících/neúplných datech
- [x] Řezy po staničení — `viewer/station-section-visuals.js`: markery řezů podél trasy dle staničení, hromadný DXF export všech staničních řezů přes `panels/dxf-export.js`
- [x] Section gizmo menší a screen-constant (konstantní velikost bez ohledu na zoom) s delta dragem řezné roviny
- [x] Napojení do `alignment-panel.js` + `section-panel.js`; `section-curves.js` / `section-visuals.js` / `viewer-core.js` / `index.js` integrace
- [x] +testy (dxf-export, landxml-parser, landxml-vertical-profile, section-bounds-clip), celkem 945; SW v142
- [x] Plán: `docs/superpowers/plans/2026-07-08-niveleta-stanicni-rezy-gizmo.md`

Branch: 3d-viewer-integration

## 3D viewer: měření, snapping, persistence, pohledy ✅ (2026-07-09)
- [x] Měření zprovozněno — 4 typy (vzdálenost, ΔXYZ osové čáry, úhel, souřadnice bodu) s CAD snap glyfy (endpoint/midpoint/center/edge), rubber-band náhledem během tažení, edge highlightem a bohatšími labely; seznam měření se skrýváním jednotlivých položek
- [x] Oprava souřadnicového bugu snapu — správná transformace mezi lokálním a světovým prostorem (`state/local-transform.js`)
- [x] Face-pick kurzor u řezů — `pickEdgeAt` endpointy, měření registrována jako objekty engine (`viewer/measure-registry.js`, visibility)
- [x] Screen-constant markery měření + CAD snap glyfy přes sdílený screen-scale helper (`viewer/screen-scale.js`)
- [x] Auto-persistence měření + řezných rovin per model (klíč = content hash, IndexedDB) — `viewer-state-persistence.js`, `state/viewer-state-store.js`
- [x] Pohledy s náhledy — ukládají řezy i měření, vazba na model; migrace z localStorage do IndexedDB (`panels/viewpoints-panel.js`)
- [x] SW cache v142 → v143
- [x] Plán: `docs/superpowers/plans/2026-07-09-mereni-snapping-persistence-pohledy.md`

Branch: 3d-viewer-integration

## 3D viewer: viewer-link — propojení validátoru a Multi-File tabulky s 3D viewerem ✅ (2026-07-09)
- [x] Živý skok do 3D vieweru přes BroadcastChannel (`common/viewer-link.js` odesílá akci, `3d/viewer-link-receiver.js` ji přijme a provede — zvýraznění/isolace prvku, načtení souboru ze storage) s ack potvrzením
- [x] Deep-link fallback — když viewer neběží, otevře se nová záložka s payloadem v URL a boot akce se přehraje po startu
- [x] Validace přímo v modelu — prvky obarveny zeleně (pass) / červeně (fail) dle výsledku validátoru, s legendou; tlačítka „Zobrazit ve 3D" u spec i entit
- [x] `resolveGuids` — `3d/ifc-engine/parser/guid-resolve.js` mapuje IFC GUID na expressID prvků v načteném modelu
- [x] Napojení: `validator.js` (tlačítka + feedback), `ifc/viewer-ui.js` + `ifc/viewer-init.js` + `3d/viewer-page.js`, `common/translations.js`, CSS (3d-viewer/ids-validator/ifc-viewer); obě stránky `ids-ifc-validator.html` a `ifc-viewer-multi-file.html`
- [x] SW cache v143 → v144; `common/viewer-link.js` přidán do ASSETS_TO_CACHE
- [x] Plán: `docs/superpowers/plans/2026-07-09-viewer-link-validace-tabulka.md`

Branch: 3d-viewer-integration

## 3D viewer: přiblížení kamery na osu + validace „Otevřít model ve 3D" per soubor ✅ (2026-07-10)
- [x] Přiblížení kamery na osu — automaticky po importu LandXML a přes 🔍 tlačítko; `focusAlignment` v `ifc-engine/viewer/viewer-core.js` + `bboxFromPoints` v novém `ifc-engine/viewer/points-bbox.js` (bounding box z bodů osy); napojení v `panels/alignment-panel.js` a `ifc-engine/index.js`
- [x] Validace „Otevřít model ve 3D" per soubor — načte celý model do vieweru a obarví prvky zeleně (pass) / červeně (fail) dle výsledku validátoru; `validator.js` předává soubory ve validation payloadu, `common/viewer-link.js` zprostředkuje skok do vieweru
- [x] SW cache v144 → v145 (žádné `assets/js/3d/` moduly nejsou v ASSETS_TO_CACHE — `points-bbox.js` proto nepřidán)
- [x] Plán: `docs/superpowers/plans/2026-07-10-osa-zoom-validace-model.md`

Branch: 3d-viewer-integration

## 3D viewer: IFC 4.3 Alignment-basedView (MVD) ✅ (2026-07-14)
- [x] `IfcLinearPlacement` — `resolvePlacement` dispatch + `alignment/linear-placement.js`: spec-sankcionovaný `CartesianPosition` fallback s prioritou, jinak plná evaluace `IfcPointByDistanceExpression` (DistanceAlong + OffsetLateral kladně vlevo + OffsetVertical; default orientace = tečný rámec, explicitní osy respektovány, PlacementRelTo chain)
- [x] Evaluátor geometrické vrstvy osy — `alignment/curve-evaluator.js` (THREE-free): `IfcCompositeCurve`/`IfcGradientCurve` přes `IfcCurveSegment` s kotvením na Placement (směr jízdy — CW oblouky se zápornou SegmentLength), klotoida κ(t)=t/(A·|A|) (Fresnel/Simpson, všech 6 kombinací testováno), niveleta line+polynom s kotvením na RefDirection placementu (Newton), parametrizace = vodorovný průmět
- [x] Osa ve vieweru z geometrické vrstvy (presampled, včetně nivelety) + staničení z referentu (`Pset_Stationing.Station − DistanceAlong`; staniční rovnice zatím ne — warn); oprava `_useRawDir` v `discretize.js` (IFC radiány vs LandXML bearing)
- [x] `parseWrappedNum` pro `IFCLENGTHMEASURE(...)`/`IFCPARAMETERVALUE(...)`; `compact()` drží closure IFCLINEARPLACEMENT
- [x] MVD detekce — `ViewDefinition [...]` z FILE_DESCRIPTION → `meta.viewDefinitions` → řádek MVD v panelu modelů
- [x] Validace: `scripts/validate-linear-placement.js` proti CartesianPosition ground truth — (28): max 0.001 mm/962 placementů, (26): max 0.000 mm/1071; testovací soubory mají dokumentovanou vadu exportu (past č. 3: SegmentStart=A²·κ₁ u exit-spirál z levých oblouků, A<0 & start>0) — detekováno signaturou, render imunní díky CartesianPosition
- [x] GEOMETRY_PIPELINE_VERSION 1 → 2 (.bimcache invalidace), SW cache v145 → v146, dist mirror
- [x] Plán: `docs/superpowers/plans/2026-07-14-ifc43-alignment-based-view.md`

Branch: 3d-viewer-integration

## 3D viewer: měření — režim Bod (souřadnice na ploše) ✅ (2026-07-16)
- [x] Nový typ měření `point`: klik na plochu vytvoří měření se souřadnicemi bodu v IFC rámu modelu (u S-JTSK modelů rovnou reálné hodnoty) — marker + třířádkový popisek X/Y/Z, položka v seznamu panelu, živý tooltip souřadnic při hoveru, snapy fungují
- [x] `worldToIfcFrame` (`ifc-engine/coords/federation.js`, čistá funkce + testy) — inverze viewer-page federation bake přes kotvu; `worldToIfcCoords` ve viewer-core (fallback `worldToModelLocal` pro nebakovaný režim); `worldToModelLocal` záměrně nezměněn (persistence round-trip)
- [x] Registr: `coords` pole (klonování, `value: null`), exporty CSV (`x,y,z` sloupce) + JSON (`coords`); CSV injection guard už neničí záporné numerické buňky (apostrof jen pro nenumerické)
- [x] Persistence beze změn schématu — coords se přepočítají při restore (starší uložená měření se automaticky povýší)
- [x] Vizuální ověření Chrome MCP na D214_SO112201.ifc (2 kola — 1. kolo odhalilo scene-local coords, opraveno; 2. kolo vše PASS vč. CSV a persistence); testy 1024/1024
- [x] SW cache v150 → v151, dist mirror
- [x] Spec: `docs/superpowers/specs/2026-07-16-measure-point-mode-design.md`, plán: `docs/superpowers/plans/2026-07-16-measure-point-mode.md`

Branch: 3d-viewer-integration

## IFC parser: diagnostika + STEP lexer (buildingSMART korpus) — rozpracováno (2026-10-29)
Cíl: viewer a parser správně podle buildingSMART; postup = validace → viewer → diagnostika → oprava → regresní fixtura. Korpus: `~/shared/buildingsmart/` (IFC4.x-specification-models, Certification-datasets, ifc-gherkin-rules, validate, IDS; 1360 IFC; Community-Sample-Test-Files vyžaduje git-lfs, zatím nestaženo).
- [x] F1/A: `scripts/ifc-diag/parser-inventory.mjs` — referenční STEP skener vs `parseStepText`, kolize GUID; baseline: 65 ztracených záznamů v 8 souborech, 44 rozbitých params v 9 souborech (mezera před `(`, komentář za `;`, komentář v parametrech)
- [x] F2: `parseStepText` přepsán na jednoprůchodový automat (řetězce, `/* */`, `;`), nové `diagnostics` (invalid/duplicate/complex/comments/unterminated); po opravě 0 ztrát / 0 rozbitých params na 1360 souborech; shodný výstup na D214_SO112201 (338 968 entit), ~15 % pomalejší
- [x] Testy: `tests/test-suites/ifc-step-lexer.test.js` (12), `scripts/ifc-diag/step-edge-cases.mjs`; celkem 1085/1085
- [x] GEOMETRY_PIPELINE_VERSION 4 → 5, přegenerován PWA manifest
- [ ] Vizuální ověření Chrome MCP (nebylo k dispozici: bez serveru pro viewer) — brep-model, geographic-referencing-gk, mapped-shape-*
- [x] GlobalId: `EntityIndex` schema-aware (první atribut + podtypy IfcRoot z EXPRESS IFC2X3/IFC4/IFC4X3_DEV — ADD2 .exp nedostupné, neověřeno), 25 363 falešných GUID odmítnuto
- [ ] F2b: sjednocení tokenizeru s `ifc-parser-core.js` / `ifc-stream-parser.js`, STEP encoding
- [x] F1/B: `scripts/ifc-diag/geometry-diagnose.mjs` (Codex) — stav každého produktu před compact(); osy, křivky a bbox = NOT_APPLICABLE
- [x] F3a: profily IfcCompositeCurve/IfcTrimmedCurve; vadný IfcMappedItem hlášen jako invalid-reference
- [x] F3b: IfcSectionedSolidHorizontal (`geometry/sectioned-solid.js`; ADD2 orientace dle návrhu buildingSMART #1163, vůči normě neověřeno); testy 1120
- [x] GEOMETRY_PIPELINE_VERSION 5 → 6
- [ ] F1/C: zobrazení přes viewer-page (screenshot, Chrome MCP)
- [ ] F3: geometrie dle frekvence z baseline (křivky profilů, BRep s otvory, swept disk, CSG/halfspace, nové typy)
- [ ] F4: nezávislý oracle (web-ifc / IfcOpenShell), buildingSMART validator jako brána
- [ ] F5: CI brána (rychlá PR sada + noční korpus)
- [x] Reálné modely (390 souborů RuzLet + Ifc_creator, 54 073 produktů): 0 FAILED/UNSUPPORTED/NaN; falešný PARTIAL z reprezentací typu Point opraven (2026-10-30)
- [x] Degenerované trojúhelníky (14 638 v korpusu): příčina = kolineární vrcholy ve vstupu (Revit/ArchiCAD face sets); `mergeVerticesInPlace` je zahazuje; pipeline v7
- [x] F4a: oracle web-ifc (`scripts/ifc-diag/oracle-compare.mjs`, bbox podle GlobalId, 47 souborů): D214 202/202 shoda; nalezeny a opraveny chyby T/L profil (počátek = střed obalu) a nonuniform scale (Scale2/3); pipeline v8
- [x] F3c: IfcAdvancedBrep, IfcFaceBasedSurfaceModel, CSG primitiva (`geometry/advanced-brep.js`); IfcBooleanResult zůstává fallback FirstOperand (bath-csg-solid = jen blok); pipeline v9; oracle: 364 spárováno, 11 nad 1 % (10× IfcReferent = web-ifc vyhodnocuje křivku vs naše CartesianPosition, 1× web-ifc default Scale2)
- [x] Vizuální kontrola Chrome MCP (statický server na ThinkPadu): D214 + sectioned solid bez chyb v konzoli (software WebGL, pixelované)
- [x] F3d: halfspace clip (`halfspace-clip.js`), obecný extruded DIFFERENCE (`boolean-extra.js`, objem = web-ifc 1,0000 u 27/29 reálných produktů), IfcFixedReferenceSweptAreaSolid + TIN (`swept-extra.js`; web-ifc ignoruje Start/EndParam, bbox bez ořezu 0,03 %); pipeline v11; reálné modely: PARTIAL 0, degenerované 0
- [x] F2b: čtyři tokenizery sjednoceny (parita 107/107 souborů), F5: korpusová brána `test:ifc-corpus` v CI (19 fixtur)
- [x] IfcReferent/linear placement: náš engine (CartesianPosition) chyba 0,00016 mm, web-ifc až 14,9 mm → 10 odchylek v oracle jsou chyby web-ifc (docs/ifc-linear-placement-analysis.md)
- [x] Soubory do 453 MB (D214X) projdou celým viewerem (RSS 4,8 GB); nad 512 MiB hlásí srozumitelnou chybu místo tichého prázdného modelu; streaming parser by byl 3–5 dní
- [x] Soubory >512 MiB: bajtový lexer (SoA index), načtení z bajtů bez JS řetězce, import velkých souborů jako Blob, ochrana proti tiché ztrátě; UI test syntetického 768 MiB IFC bez chyb (281 s, RSS 3,6 GiB), D214X RSS 4596→2190 MiB
- [x] Vizuální kontrola nových typů (částečně): advanced brep odpovídá datům, faceted brep shora odpovídá datům; 3D tvar faceted brep, CSG blok, surface-model a georeferencování vizuálně NEOVĚŘENY (kryje je jen oracle web-ifc v korpusové bráně)
- [ ] Geometrie ve více workerech (návrh: Fable analýza SharedArrayBuffer vs kopie bajtů)
- [ ] Zbývá: ADD2 EXPRESS pro IFC4X3

## Soulad s buildingSMART: oprava nálezů z auditu ✅ (2026-12-26)
- [x] IFC export přepsán (`ifc-export.js`); 42 souborů (3 certifikační modely × 14 scénářů) ověřeno v IfcOpenShell bez nových chyb
- [x] IDS validace podle aktuálního korpusu buildingSMART (334/334), rozsahy bez tolerance, korpus v CI připnut na `development`
- [x] IDS editor: 887 facetů z 346 oficiálních souborů otevřeno a uloženo beze změny; bSDD vyplňuje kódy z IFC
- [x] BCF 2.1: export ze skutečného vieweru validní proti XSD, kamera a výběr se vrátí při importu
- [x] bSDD proxy, nestabilní testy přístupnosti a e2e
- [ ] Přenést opravu exportu do `master` (web má tytéž chyby)

## 3D viewer: dokončení viditelných nástrojů ✅ (2026-12-26)
- [x] Otvory a booleany ve všech tělesech, objemy porovnány s web-ifc a OpenCascade; pipeline v12
- [x] Terén v `IfcSite`, stavby IFC 4.3 ve stromu, staničení se skoky (IFC i LandXML)
- [x] Zaměření osy, měření plochy, popisky řezů, texty viditelných panelů česky i anglicky
- [x] Skryté nástroje projity beze změny, stav a místo na poznámky v `docs/3D_SKRYTE_NASTROJE.md`
- [x] Skryté nástroje přepracovány a zapnuty (2026-12-27), popis a poznámky v `docs/3D_SKRYTE_NASTROJE.md`
- [ ] Michalova kontrola nástrojů a úpravy podle poznámek
- [x] Harmonogramy MS Project a Primavera na skutečných souborech, 3D Tiles v CesiumJS, GPS proti 154 bodům ČÚZK (2026-12-27)
- [x] Spline plochy a dutiny v advanced brep, sklon přírub, složené profily v rotačních tělesech; pipeline v13 (2026-12-27)
- [x] Strop 512 MiB odstraněn ve validátoru, IFC tabulce a exportu; ověřeno souborem 703 MB (2026-12-27)
- [x] Prvky delší než 1 km se už nezahazují (skrytá tělesa silnic v 5 reálných modelech), tenké liniové stavby jsou vidět i v celkovém pohledu (2026-12-27)
- [x] Ověřit plynulost na skutečné grafické kartě — 27. 12. 2026, ThinkPad, Intel UHD (CometLake GT2), 1920×1032, otáčení myší: D214_SO112201 36 FPS, D218_SO125008 40 FPS, D214_SO112402 33 FPS, D218_SO115005 (231 MB) 35 FPS. Displej s pixelRatio 2 neměřen.
- [x] Zrychlit otáčení: když karta nestíhá, při pohybu kamery se vynechá SSAO a pak sníží rozlišení (`motion-quality.js`), po zastavení plná kvalita; pozadí se nestínuje, normály jen když je někdo čte. Naměřeno 27. 12. 2026 na Intel UHD (celý model / detail): D214_SO112201 60 / 58 FPS, D214_SO112402 55 / 41, D218_SO115005 59 / 50; pixelRatio 2: D214_SO112201 58 / 50 (dřív 11 celý), D214_SO112402 50 / 42 (dřív 11 celý)
- [ ] Zbývá: ADD2 EXPRESS pro IFC4X3

Branch: 3d-viewer-integration

## Příprava IFC předem (2026-12-28)

Návrh: `docs/superpowers/specs/2026-12-28-priprava-ifc-design.md`

- [x] Tabulka: soubor z úvodní obrazovky se připraví na pozadí a otevře bez čtení IFC
  - Ověřeno 28. 12. 2026 · ThinkPad · D214_SO112402 (138 MB) 3,8 s → 0,17 s, D214_SO112201 0,04 s; data shodná s čerstvým čtením
- [x] 3D viewer: model se sestaví na úvodní obrazovce bez vykreslování, viewer nečte IFC znovu
  - Ověřeno 28. 12. 2026 · ThinkPad, softwarová grafika · D214_SO112402 20,6 s → 3,9 s a 5,9 s ve dvou měřeních; příprava trvá asi 15 s, nejdelší zaseknutí stránky 0,6 s
  - Příprava pro klikání se počítá až po zobrazení modelu; zrychlení tímto krokem v klidu neměřeno
- [x] Validátor: čte jen prvky, které může IDS vybrat (místo přípravy předem)
  - Ověřeno 28. 12. 2026 · ThinkPad · čtení D214_SO112402 4,7 s → 2,5 s, výsledky shodné; korpus buildingSMART 334/334
- [ ] Vyzkoušet na skutečné grafické kartě, s připojenou složkou a na mobilu

## IFC tabulka: mřížka a panel vlastností (2026-12-27)

Návrh: `docs/superpowers/specs/2026-12-27-ifc-tabulka-design.md`

- [x] Oprava: Escape v buňce úpravu opravdu zruší, čísla se řadí podle velikosti, stránka varuje před zavřením s neuloženými úpravami
- [x] Schválení návrhu Michalem (27. 12. 2026), doplněno mazání vlastností a sad
- [x] Etapa 1: mřížka (kreslí jen viditelné buňky, společné hodnoty nad tabulkou, filtry v hlavičce, skupiny, uložená rozložení; stránkování, editační režim a statistiky zrušeny)
  - Ověřeno 27. 12. 2026 · ThinkPad · D214_SO112201, D214_SO112402 a oba najednou, proklikáno v prohlížeči včetně zápisu úprav do IFC; 1654/1654 testů, přístupnost naplněné tabulky bez nálezů
  - Rolování D214_SO112402 na stroji vytíženém jinou prací: 53 snímků/s svisle, 58 vodorovně; filtr a řazení do 100 ms, se dvěma soubory najednou do 130 ms
  - Zbývá do etapy 4: odstranit nepoužité překlady staré tabulky (`viewer.*`)
- [x] Porovnání souborů: stejné prvky, stejně vyplněné vlastnosti (schváleno a hotovo 28. 12. 2026; podle čeho se prvky poznají, vybírá uživatel)
  - Ověřeno 28. 12. 2026 · ThinkPad · D214_SO112201 + D214_SO112402 proklikáno: 8 společných skupin, 36 rozdílů, klepnutí otevře prvky k doplnění; 1659/1659 testů, přístupnost bez nálezů
- [x] Export z porovnání: co má který soubor doplnit (CSV)
  - Ověřeno 28. 12. 2026 · ThinkPad · stejné dva modely, 38 řádků, obsah souboru zkontrolován; otevření přímo v Excelu nezkoušeno; 1661/1661 testů
- [x] Etapa 2: úpravy a panel, mazání vlastností a sad (krok zpět a vpřed, přehled změn, rozdělaná práce, uložení všech souborů naráz)
  - Ověřeno 28. 12. 2026 · ThinkPad · D214_SO112201 a D214_SO112402 i oba najednou proklikány v prohlížeči; uložené IFC znovu načteno: vlastnosti všech prvků odpovídají tabulce, žádná zdvojená čísla záznamů ani odkazy do prázdna; 1697/1697 testů, přístupnost panelu a přehledu změn bez nálezů
  - Změna 3 542 prvků najednou asi 0,5 s, uložení souboru se 137 MB asi 3 s
  - Neověřeno: uložení do připojené složky, telefon do ruky, otevření uloženého IFC v jiném programu
  - Tabulka zatím neukazuje množství (IFCELEMENTQUANTITY); oficiální šablony vlastností čekají na prověření licence
- [ ] Etapa 3: práce jako v Excelu (označení oblasti, schránka, vyplnění dolů) a množství z IFCELEMENTQUANTITY v tabulce (schváleno 29. 12. 2026; začít, až Michal vyzkouší etapu 2)
- [ ] Etapa 4: dokončení a úklid
