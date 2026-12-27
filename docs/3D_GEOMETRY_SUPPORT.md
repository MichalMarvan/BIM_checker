# Podpora IFC geometrie ve 3D vieweru

Tento dokument popisuje stav vlastní JavaScriptové geometrické pipeline. Nejde
o prohlášení, že viewer podporuje každou reprezentaci povolenou IFC schématem.
Po načtení konkrétního modelu jsou skutečně použité fallbacky a nepodporované
typy vidět v panelu **Modely → Další akce → Informace** a v
`IfcEngine.getStats(modelId).geometry`.

## Matice podpory

| IFC reprezentace | Stav | Poznámka |
|---|---|---|
| `IfcTriangulatedFaceSet` | Přesná | Trojúhelníková síť včetně indexovaných barev. |
| `IfcPolygonalFaceSet` | Přesná | Polygonální plochy jsou triangulovány. |
| `IfcFacetedBrep` | Přesná | Facetovaný BRep je převeden na trojúhelníky. |
| `IfcAdvancedBrep` (i s dutinami) | Přesná s tesselační tolerancí | Rovinné, válcové, kuželové, kulové, anuloidové, vysunuté, rotační i spline plochy včetně racionálních. Hranice plochy se bere z jejích hran. |
| `IfcShellBasedSurfaceModel` | Přesná | Skořepinový povrch je převeden na trojúhelníky. |
| `IfcExtrudedAreaSolid` | Přesná pro podporované profily | Profil a směr vysunutí se vyhodnotí přímo. |
| `IfcExtrudedAreaSolidTapered` / `IfcRevolvedAreaSolidTapered` | Přesná pro podporované profily | Přechod mezi dvěma profily. |
| `IfcRevolvedAreaSolid` | Přesná pro podporované profily | Rotační těleso je vzorkováno do sítě, i se složeným profilem a otvory. |
| `IfcSweptDiskSolid` | Přesná s tesselační tolerancí | Trasa a kruhový průřez jsou vzorkovány. |
| `IfcMappedItem` | Přesná | Sdílená geometrie a transformační matice se skládají rekurzivně. |
| `IfcBooleanResult` / `IfcBooleanClippingResult` | Přesná s tesselační tolerancí | Sjednocení, průnik a rozdíl včetně vnořených stromů. Když výpočet selže, vykreslí se první operand a zvýší se `fallbackGeometryCount`. |
| Otvory (`IfcRelVoidsElement`) | Přesná s tesselační tolerancí | Odečtou se od prvku. Otvor s reprezentací `Reference` je podle normy v tělese už vyříznutý, znovu se neodečítá. |
| `IfcSite` a další prostorové celky s vlastním tvarem | Přesná | Terén a výkopy se kreslí. `IfcSpace`, `IfcSpatialZone` a `IfcExternalSpatialElement` zůstávají skryté. |
| Křivky, text, anotace a ostatní neuvedené položky | Nevykresleno | Typ se objeví v `unsupportedRepresentationTypes`, pokud je součástí tělové reprezentace produktu. |
| `Axis`, `FootPrint`, `BoundingBox`, `Curve2D`, anotace | Záměrně vynecháno | Pomocné reprezentace nejsou součástí objemového 3D zobrazení. |
| `IfcOpeningElement`, `IfcSpace` | Záměrně skryto | Nevykreslují se jako plná tělesa, aby nezakrývala stavební prvky. |

## Známá omezení

- Zakřivené plochy a kruhy jsou nahrazené trojúhelníky, objem se proto od
  přesné hodnoty mírně liší (u tenké výztuže s 16 stranami asi o 1,5 %).
- Sklon přírub u profilů I, U, L a T se měří od míst, která udávají normy
  válcovaných profilů. Schéma IFC toto místo nestanoví.
- Skořepina, která není v souboru uzavřená, se vykreslí jako plocha a nemá
  spolehlivý objem.

## Diagnostické údaje

- `productCount` – počet viditelných produktů nalezených v IFC.
- `renderedElementCount` – počet unikátních produktů s přijatou geometrií.
- `elementsWithoutGeometry` – produkty bez tělové geometrie nebo jen s
  nepodporovanými položkami.
- `unsupportedRepresentationTypes` – unikátní typy položek, které pipeline
  neuměla převést.
- `fallbackGeometryCount` – počet obecných CSG výsledků zobrazených pouze
  pomocí prvního operandu.
- `exactBooleanDifferenceCount` – počet přesně vyhodnocených 2D rozdílů.
- `outlierItemCount` – části vynechané ochranou proti extrémním chybným
  souřadnicím.
- `recursionLimitCount` a `invalidReferenceCount` – poškozené či nadměrně
  vnořené reprezentační stromy.
- `geometryWarningCount` – souhrnný počet výše uvedených varování.

Diagnostika měří schopnosti vykreslení, nikoli shodu IFC se schématem. Kontrola
IFC × IDS je oddělená a nadále pracuje s datovými entitami a vlastnostmi i u
produktů, jejichž geometrie se ve vieweru nevykreslí.
