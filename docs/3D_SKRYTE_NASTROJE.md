# Skryté nástroje 3D vieweru – stav a poznámky

Nástroje jsou v liště schválně skryté a zapínají se postupně, až bude jasné, jak
mají fungovat. Tento seznam zachycuje průchod 26. 12. 2026 na dvou malých modelech
(116 a 44 prvků) v prohlížeči se softwarovým WebGL. V kódu těchto nástrojů se při
tom nic neměnilo. Texty všech skrytých panelů jsou zatím jen česky.

| Nástroj | Funguje | Nefunguje nebo chybí | Poznámky |
|---|---|---|---|
| Orbit | Přepne na běžné ovládání a zavře panel | V konzoli varování, že nemá panel | |
| Procházka | Spuštění, pohyb klávesou W | Kolize, skok a myš neověřeny | |
| Hledat | Hledání podle typu, zvýraznění nálezů | Hledání podle vlastnosti v panelu není | |
| Obarvit | Obarvení podle vlastnosti a legenda | Do „bez hodnoty“ se počítají i stavba a podlaží | |
| Sady výběru | Uložení, izolace, skrytí | Ukládá jen zvýrazněné prvky. Vybrané kliknutím ne, i když to nápověda slibuje | |
| Tabulka prvků | Výpis prvků, filtr podle typu | Obsah CSV a JSON neověřen | |
| Piny | Pin na prvek vznikne | Pin na bod se uloží bez platných souřadnic, linie a kvádr selžou stejně. Klik míří vedle o výšku hlavičky a šířku levé lišty. Zaměření pinu chybí | |
| Issues | Založení, seznam, stažení BCF | Do zvýraznění se neuloží prvky vybrané kliknutím, do BCF ano. V BCF není snímek | |
| Snímek | PNG 2× se stáhl s náhledem | JPG, 4× a vodoznak neověřeny | |
| PDF report | Panel hlásí vytvoření a stažení | Obsah PDF neověřen | |
| Sdílet pohled | Odkaz vznikne | Návrat kamery z odkazu neprokázán. Příjemce musí mít stejný model | |
| Kolize | Rychlá metoda: 363 kolizí ze 6 670 dvojic | Hlásí i běžné dotyky sousedních prvků, chybí pravidla a tolerance. Přesná metoda neověřena | |
| Porovnání verzí | Najde odebraný prvek (ověřen výpočet, ne panel) | Přejmenovaný prvek nehlásí, porovnává jen vlastnosti, geometrii a umístění | |
| Zeptej se | Spustí indexaci | Průběh ukazuje „NaN %“. Výsledek hledání se v testu nestihl | |
| Časová osa | Čtení CSV s úkoly (ověřen výpočet, ne panel) | CSV vyžaduje interní ID modelu, které se při každém načtení mění, takže prvky nejde připojit. Měl by stačit GUID. MS Project, P6 a IfcWorkSchedule neověřeny | |
| 3D Tiles | Bez georeference srozumitelně odmítne | Panel neumí zadat polohu ručně, i když to hláška radí. Export neověřen | |
| Strom modelu | Strom a zvýraznění celé větve | Prvek bez jména má jen číslo | |
| Zobrazení | Plné, X-ray, drátový model | „Skryté hrany“ nechají vidět jen vybraný prvek, zbytek modelu zmizí | |
| Georeference | Souřadnice modelů, přepnutí na skutečné | Přepnutí neověřeno na modelu s `IfcMapConversion` | |

## Návrh pořadí

1. Hledat, Strom modelu, Obarvit: fungují, chybí hlavně překlad.
2. Zobrazení, Sady výběru, Piny: užitečné, ale mají výše popsané chyby.
3. Tabulka, Snímek, PDF, Sdílet, Issues: ověřit výstupy.
4. Kolize, Porovnání, Časová osa, 3D Tiles, Zeptej se: nejdřív rozhodnout, jak mají fungovat.
