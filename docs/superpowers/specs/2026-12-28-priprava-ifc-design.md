# Spec: Příprava IFC předem

Datum: 2026-12-28 · Větev: `3d-viewer-integration` · Schváleno Michalem (návrh v konverzaci)

## Cíl
Soubor nahraný na úvodní obrazovce se na pozadí připraví pro ostatní aplikace, aby se v nich otevřel hned.

Naměřeno 28. 12. 2026 (ThinkPad, D214_SO112402, 138 MB, jedno měření):
tabulka 3,8 s, 3D viewer 20,6 s poprvé a 5,8 s podruhé, validátor 6,0 s.
Čtení připravených dat tabulky trvá pod 0,1 s.

## Chování
- Po nahrání (a při návratu na úvodní obrazovku) se připraví nejdřív data tabulky všech souborů, pak 3D modely. Vždy jeden soubor naráz, i když je otevřeno víc karet.
- U souboru je vidět „čeká na přípravu“, „připravuje se“, „připraveno“, nebo „připraví se při otevření“.
- Na přípravu se nečeká. Aplikace otevřená dřív načte soubor jako dosud a výsledek uloží pro příště.
- Smazáním IFC se smažou i jeho připravená data tabulky. 3D modely maže podle stáří dosavadní cache.
- Soubory z připojené složky se samy nepřipravují (synchronizovaná složka by je musela celé stáhnout). Uloží se při prvním otevření.
- Velké soubory se předem nepřipravují: tabulka nad 300 MB, 3D nad 200 MB (na zařízení s méně než 8 GB paměti nad 50 MB). Bez volného místa v cache se 3D předem nepřipravuje, aby nevytlačilo modely, které uživatel používá.

## Části
| Soubor | Úkol |
|---|---|
| `common/prepared-files.js` | úložiště připravených dat; jediné místo, které zná jejich podobu |
| `workers/ifc-table.worker.js` | čtení IFC pro tabulku mimo hlavní vlákno |
| `common/prepare-queue.js` | fronta na úvodní obrazovce a stav u souborů |
| `3d/prepare-model.js` | sestavení 3D modelu bez vykreslování |
| `ifc/viewer-parser.js` | čtení IFC oddělené od stránky (`readIfcTable`) |

## Čím se pozná platná příprava
- Klíč: u souboru v prohlížeči jeho ID (obsah se pod stejným ID nemění), u souboru ze složky cesta, velikost a čas změny.
- `TABLE_VERSION` se zvedá při změně výstupu čtení. Hlídá ji test s otiskem výstupu.
- 3D model má dál klíč SHA-256 obsahu a `GEOMETRY_PIPELINE_VERSION`. K souboru se otisk pamatuje, takže viewer nemusí IFC číst.

## Co se nesmí pokazit
- Vlastnosti sdílené více prvky zůstávají po načtení sdílené.
- Export úprav potřebuje původní IFC: jeho kopie se ukládá na pozadí po zobrazení tabulky. Dokud není hotová, čte se z úložiště, u souboru ze složky jen když se mezitím nezměnil.
- Pád při přípravě se nesmí opakovat donekonečna: po třech nedokončených pokusech se soubor vynechá.
- 3D model připravený předem je stejný jako z vieweru (až na vygenerované ID).

## Pořadí
1. tabulka, 2. 3D viewer (i zkrácení opakovaného otevření), 3. validátor.

Validátor se nakonec nepřipravuje předem: celá data mají 264 MB. Místo toho čte jen prvky, které může některá specifikace IDS vybrat (`ValidationEngine.selectedClasses`). Když specifikace typ prvku neurčuje, čte se vše jako dosud.
