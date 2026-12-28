# IFC tabulka: mřížka a panel vlastností

Datum: 27. 12. 2026 · Stav: schváleno 27. 12. 2026 · Stránka: `pages/ifc-viewer-multi-file.html`

## Cíl

Rychle najít prvky, kterým chybí informace, a hromadně je doplnit, aby výsledkem byl správný IFC soubor.

**Jak se s tabulkou pracuje (Michal, 27. 12. 2026):** doplňují se chybějící hodnoty a porovnává se, zda mají stejné prvky vyplněné stejné vlastnosti napříč IFC soubory. Každý projektant vyplňuje jinak a v IDS se někdy na něco zapomene, proto je potřeba i kontrola okem.

## Proč

Naměřeno 27. 12. 2026 v okně 1600 × 950:

| | D214_SO112201 | D214_SO112402 |
|---|---|---|
| Prvků / vlastností | 202 / 56 | 3 539 / 53 |
| Prázdné nebo „Nevyplněno“ | 72 % | 72 % |
| Vlastnosti, kde se skutečné hodnoty liší | 25 | 10 |
| Šířka tabulky | 10 224 px | 9 570 px |
| Přechod na další stránku (500 řádků) | – | 655 ms |

Hlavička při rolování zmizí, na obrazovku se vejde asi 9 řádků. Mezi prvky jsou vrstvy, osoby a aplikace.

## Rozložení

```
┌ Domů   IFC tabulka   [most.ifc ×] [+ soubor]          ↶ ↷   12 změn  [Uložit IFC] ┐
├ [Hledat…]  [Prvky ▾]  [Seskupit: typ prvku ▾]  [Sloupce ▾]  [Jen nevyplněné]      ┤
├ Společné pro všechny: Status = Nový · DesignPhase = DUSP · … (19)                 ┤
├───────────────────────────────────────────────────────┬───────────────────────────┤
│ ☐ Název / prvek   │ Material ▾ 64 % │ Volume ▾ 100 % │ Vybráno: 48 prvků         │
│ ▾ Nosná konstrukce (48)                               │ Hledat vlastnost…         │
│ ☑ Pilota 1        │ beton           │ 12,4           │ ▾ CZ_S1                   │
│ ☑ Pilota 2        │ Nevyplněno      │ 11,9           │   Material  [různé: 3]    │
│ ▸ Odvodnění (31)                                      │   Reference [Nevyplněno]  │
│                                                       │ [+ Přidat vlastnost]      │
└───────────────────────────────────────────────────────┴───────────────────────────┘
```

Po načtení souboru se velká plocha pro nahrání zmenší na tlačítko v liště. Statistiky pod tabulkou se ruší, počty ukazuje lišta. Na šířce pod 1024 px se panel otevírá přes tabulku.

## Chování

### Zobrazení
- Kreslí se jen viditelné řádky a sloupce, stránkování odpadá. Výška řádku je 32 px, dlouhá hodnota se zkrátí a celá je v popisku.
- Hlavička i první sloupec stojí. První sloupec je název; když chybí, typ prvku a začátek GUID. GUID, typ, vrstva a soubor jsou běžné sloupce. Soubor se ukáže sám při dvou a více souborech.
- Výchozí výběr **Prvky** ukazuje záznamy s platným GlobalId kromě typů prvků. **Vše** ukáže totéž co dnešní tabulka.
- Sloupec, který má u zobrazených řádků všude stejnou hodnotu, se přesune do řádku „Společné pro všechny“. Klepnutím se vrátí do tabulky.
- Zástupné hodnoty („Nevyplněno“, prázdná) jsou šedé a počítají se jako nevyplněné. Seznam zástupných slov jde upravit. Data v souboru se tím nemění.
- Hlavička ukazuje název sady, vlastnost a podíl vyplněných prvků.
- Filtr v hlavičce: seznam hodnot s počty, „jen nevyplněné“, rozsah u čísel. Filtry sloupců se sčítají a jsou vidět v liště.
- Hledání zachová dnešní zápis včetně regulárních výrazů.
- Seskupení podle typu, vrstvy, souboru nebo libovolné vlastnosti. Zaškrtnutí skupiny vybere její prvky.
- Pořadí, šířka, skrytí a připnutí sloupců se pamatují. Rozložení jde uložit pod názvem.

### Porovnání souborů (schváleno 28. 12. 2026)
- Přepínač „Porovnat soubory“ se nabídne při dvou a více souborech. Řádek je vlastnost pod druhem prvku, sloupce jsou soubory a v buňce je podíl vyplněných prvků.
- Podle čeho se poznají stejné prvky, vybírá uživatel z typu, vrstvy, názvu a všech vlastností. Nic není předepsané, protože se negrafické informace mění. Nabídka ukazuje, kolik společných hodnot soubory mají; poslední volba se pamatuje.
- Zvýrazní se vlastnost, kterou jeden soubor vyplňuje a jiný ne, a slaběji ta, která je vyplněná jen u části prvků. Volba „Jen rozdíly“ skryje ostatní.
- Druh prvku, který je jen v některém souboru, se ukáže zvlášť a za rozdíl se nepočítá.
- Klepnutí na buňku otevře v tabulce dotčené prvky, kde jde hodnoty rovnou doplnit.
- Porovnává se vyplněnost, ne shoda hodnot: třída betonu se u dvou mostů lišit smí. Hodnoty použité v každém souboru jsou v popisku buňky, aby byl vidět různý zápis téhož.
- Export CSV je seznam pro projektanta: soubor, skupina, vlastnost, kolika prvkům chybí, hodnoty z ostatních souborů a GUID, když chybí jen části skupiny. Řídí se volbou „Jen rozdíly“. V češtině se odděluje středníkem kvůli Excelu.

Změřeno na D214_SO112201 a D214_SO112402: `IfcCZElement` je vyplněný u všech prvků, oba soubory mají 8 společných druhů a u nich 35 vlastností, které vyplňuje jen jeden ze souborů. Příklad: výztuž a beton nosné konstrukce 100 % proti 0 %.

### Úpravy
- Samostatný editační režim odpadá: dvojklik, Enter nebo psaní otevře buňku, Escape úpravu zruší.
- **Panel** ukazuje vlastnosti vybraných prvků po sadách. Různé hodnoty hlásí jako „různé: 3“ a po rozbalení je vypíše s počty. Zápis platí pro všechny vybrané.
- Volba „jen kde není vyplněno“ chrání hodnoty, které už někdo zadal.
- Vlastnost nebo celou sadu jde u vybraných prvků smazat. Zápis do IFC se o to rozšíří: sdílená sada se u ostatních prvků nezmění a prázdná sada i její vazba se odstraní. Smazání je vidět v přehledu změn a jde vrátit.
- „Přidat vlastnost“ nabízí názvy z načtených souborů. Oficiální šablony buildingSMART (28. 12. 2026) počkají na prověření licence, v projektu zatím nejsou. Přejmenování sady a vlastnosti je v nabídce u názvu.
- Klávesy: šipky, Shift + šipky, Ctrl+C, Ctrl+V bloku z Excelu, Ctrl+D vyplnit dolů, Ctrl+Z a Ctrl+Y.
- Vložení větší než vybraná oblast nebo mimo upravitelné sloupce se před zápisem ukáže k potvrzení.
- Text zapsaný do čísla nebo hodnota mimo výčet se označí hned v buňce. Zápis do IFC ji totiž neodmítne, ale změní typ vlastnosti; dnes se to děje bez upozornění. Zapsat ji jde i tak, přehled změn na ni upozorní.

### Uložení
- „Změny“ otevře přehled: prvek, vlastnost, původní a nová hodnota; stejné změny jsou sloučené do jednoho řádku s počtem. Každou jde vrátit.
- Uložení zapíše všechny změněné soubory, ne po jednom. Ukáže, co se zapsat nepodařilo a proč, a kde se změnil typ vlastnosti.
- Rozdělané úpravy se průběžně ukládají v prohlížeči. Při dalším otevření stejného souboru se nabídne pokračování. Když se obsah souboru mezitím změnil, úpravy se nepoužijí samy a stránka to řekne.

## Stavba

Moduly v `assets/js/ifc/table/`, každý jde testovat samostatně:

| Modul | Úkol | Závisí na |
|---|---|---|
| `edit-store.js` | jediné místo pro změny; krok zpět a vpřed; seznam změn | – |
| `editing.js` | spojuje úpravy se stránkou: panel, krok zpět, přehled změn, uložení | všechny ostatní |
| `cell-editor.js` | pole pro psaní v buňce | – |
| `save.js` | zápis změn do IFC, stažení nebo uložení do složky | `IfcExport` |
| `edit-drafts.js` | rozdělaná práce v IndexedDB podle souboru a otisku obsahu | `edit-store` |
| `columns.js` | vyplněnost, společné hodnoty, zástupná slova, uložená rozložení | – |
| `rows.js` | druh řádků, hledání, filtry, řazení, skupiny | `columns`, `values` |
| `grid.js` | kreslení viditelné části, klávesy, výběr, schránka | jen vstupní data a události |
| `property-panel.js` | společné vlastnosti výběru a hromadný zápis | `edit-store`, `columns` |

- **Zápis do IFC zůstává** a rozšířil se o mazání (hodnota `null`). `edit-store` vydává přímo tvar, který čte `IfcExport.applyChanges`; prvek určuje číslem záznamu, protože GUID může být v souboru dvakrát. Přidaná vlastnost dostane stejný typ, jaký má u ostatních prvků.
- Parser navíc předá typ hodnoty, jinak se nemění.
- `ViewerState` zůstane jako most pro předání do 3D vieweru, strom a nastavení AI, dokud se nepřepojí.
- Zobrazení nikdy nemění data prvků přímo; hodnotu buňky skládá z původní hodnoty a změny. Díky tomu jde krok zpět i přehled „původní → nová“.

## Etapy

Po každé etapě je stránka použitelná a jde vyzkoušet.

1. **Mřížka:** zobrazení, sloupce, filtry, skupiny. Úpravy dočasně dnešními okny.
2. **Úpravy:** `edit-store`, panel, mazání vlastností a sad, přehled změn, rozdělaná práce. Stará okna se odstraní.
3. **Práce jako v Excelu:** výběr oblasti, schránka, vyplnění dolů.
4. **Dokončení:** čeština a angličtina, průvodce, nápověda, přístupnost, úklid starého kódu.

## Ověření

- Jednotkové testy modulů; úprava → uložení → nové načtení vrátí zadané hodnoty a nic jiného se nezmění.
- Skutečné soubory D214_SO112201, D214_SO112402 a dva soubory najednou, snímky obrazovky a konzole.
- Cíle: rolování 3 539 řádků na skutečné grafice aspoň 50 snímků/s; filtr a řazení do 100 ms; nejvýš 3 000 buněk na stránce; 50 000 řádků jde otevřít a rolovat.
- Klávesnice a čtečky: role `grid`, kontrola přístupnosti bez závažných chyb.

## Mimo rozsah

- Načtení upraveného Excelu zpět, kontrola proti IDS přímo v tabulce: vhodné další kroky.
- Úprava geometrie, vztahů a atributů prvku (Name, Tag).
