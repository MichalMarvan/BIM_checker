# Nástroje 3D vieweru: jak fungují a co zkontrolovat

Nástroje, které byly do 26. 12. 2026 v liště skryté, jsou přepracované a zapnuté.
Všechny pracují s jedním výběrem: co vybereš kliknutím, hledáním, ve stromu nebo
v tabulce, to použijí i ostatní nástroje. Texty jsou česky i anglicky.

Do sloupce Poznámky piš, co se má změnit.

| Nástroj | Jak se používá | Dobré vědět | Poznámky |
|---|---|---|---|
| Hledat, Podle textu | Piš název, typ nebo hodnotu vlastnosti | Nezáleží na diakritice | |
| Hledat, Podle významu | Napiš větu, třeba „vstup do budovy“ | Poprvé stáhne asi 135 MB z huggingface.co. Výsledek je odhad, u krátkých slov slabší | |
| Strom modelu | Podlaží a prvky, výběr a skrytí celé větve | | |
| Obarvit | Podle typu, podlaží, modelu nebo vlastnosti | Klik na barvu v legendě vybere prvky | |
| Zobrazení | Plné, průhledné, výkres, drátové | | |
| Připomínky | Klikni do modelu, napiš text, ulož | Dřívější Piny a Issues dohromady. Export a import BCF se snímkem | |
| Procházka | Klikni na podlahu a jdi klávesami W A S D | Zdi zastaví, dveřmi se projde. Jde i létat | |
| Uložené výběry | Vyber prvky, pojmenuj, ulož | Platí i po novém načtení modelu (GUID) | |
| Tabulka prvků | Přidej sloupce, seřaď, stáhni CSV | | |
| Kolize | Zvol co s čím a dej Najít kolize | Počítá se skutečný tvar. Dotyk a překryv do 10 mm se nehlásí. Špendlík udělá z kolize připomínku | |
| Porovnání verzí | Načti obě verze, zvol starší a novější | Zelená přibylo, červená zmizelo, žlutá změněno. U změny je vidět odkud kam | |
| Postup výstavby | Vytvoř harmonogram podle podlaží, nebo načti CSV, MS Project či Primaveru | Prvky přidáš k úkolu tlačítkem ＋. Harmonogram uložený v IFC se nabídne sám | |
| Snímek | Obrázek s popiskem | | |
| PDF report | Snímek, údaje o modelu a připomínky | | |
| Sdílet pohled | Odkaz s kamerou, řezy a skrytými prvky | Příjemce musí mít stejný model | |
| Export pro mapy | Zkontroluj polohu a ulož ZIP | Formát 3D Tiles. Výška je nad elipsoidem, v Česku asi o 45 m větší než nadmořská | |
| Souřadnice | Klikni do modelu, zkopíruj S-JTSK nebo GPS | Pozná i model nakreslený přímo v S-JTSK bez zápisu v IFC | |

Tlačítko Orbit zmizelo, otáčení funguje vždy. „Zeptej se“ je teď v Hledání.

## Co není ověřené

- Plynulost na skutečné grafické kartě. Zkoušelo se jen se softwarovým WebGL.
- Import harmonogramu z MS Projectu a Primavery na skutečných souborech.
- Otevření exportu 3D Tiles v Cesiu. Ověřen je výpočet polohy a obsah ZIPu.
- Přesnost GPS proti zaměřenému bodu. Odchylku převodu ze S-JTSK odhaduji na jednotky metrů.
