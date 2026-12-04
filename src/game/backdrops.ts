// What actually surrounds each real circuit, turned into a small set of backdrop ingredients the
// world builder can draw cheaply: the right vegetation, the water that is really there, the city
// on the horizon, and one landmark that makes the place recognisable from the car.
//
// Every entry is chosen from the real venue:
//   albert      Albert Park Lake, Melbourne skyline, palms along the lake
//   shanghai    flat Yangtze delta, the Pudong towers and the Oriental Pearl spire
//   suzuka      Suzuka hills, cedar forest, the shrine gate by the fairground
//   miami       Biscayne Bay, Miami Beach towers, palms everywhere
//   canada      the St Lawrence, Montreal skyline and the Biosphere dome
//   monaco      the harbour, yachts, the hillside town stacked above the sea
//   barcelona   pine-covered Catalan hills behind the circuit
//   austria     the Styrian Alps, snow on the ridges, dark conifers
//   silverstone Northamptonshire fields and the old airfield hangars
//   spa         the Ardennes: deep pine forest and long wooded ridges
//   hungary     the flat Hungarian plain with Budapest far away
//   zandvoort   North Sea dunes, beach grass and the lighthouse
//   monza       the royal park of broadleaf trees and cypresses, a Lombard villa
//   madrid      the Madrid towers on the horizon
//   baku        the Caspian, the old city and the Flame Towers
//   sepang      oil palms and Malaysian jungle ridges
//   singapore   Marina Bay: Marina Bay Sands, the wheel, the harbour
//   cota        Texas hill country and the red observation tower
//   mexico      Mexico City, the Popocatépetl volcano on the skyline
//   interlagos  the reservoirs between the lakes, São Paulo's towers
//   vegas       the Strip, the Sphere, the desert around it
//   lusail      Qatari dunes and the Doha skyline far off
//   yas         Yas Marina, the red Ferrari World dome, the Gulf
//   bahrain     Sakhir desert and its dunes
//   jeddah      the Red Sea corniche, palms and the Jeddah Tower
//   korea       the Yeongam coast, paddy fields and low Korean hills
export type TreeStyle = "broadleaf" | "pine" | "cypress" | "palm" | "mixed";

export type LandmarkKind =
  | "tower" | "torii" | "yachts" | "biosphere" | "hangars" | "lighthouse" | "villa"
  | "flame" | "mbs" | "cota" | "volcano" | "sphere" | "spire" | "dome" | "dunes";

export type Backdrop = {
  // vegetation
  veg?: TreeStyle;
  leaf?: number; // override the scenery's foliage colour
  trees?: number; // override how many trees are planted
  palms?: number; // palms are drawn on top of the trees, for tropical venues
  // water: a lake beside the circuit, or the open sea beyond it
  water?: { color: number; kind: "sea" | "lake" };
  // a real city on the horizon
  skyline?: { color: number; height: number; count?: number };
  // long ridges or mountains
  ridge?: { color: number; height: number; snow?: boolean };
  dunes?: boolean;
  landmark?: LandmarkKind;
};

const SEA = 0x2f6376;

export const BACKDROPS: Record<string, Backdrop> = {
  albert: { veg: "broadleaf", trees: 1100, palms: 24, water: { color: 0x2f6b62, kind: "lake" }, skyline: { color: 0x9aa4b2, height: 220, count: 26 } },
  shanghai: { veg: "broadleaf", trees: 620, palms: 30, skyline: { color: 0xa4aebc, height: 300, count: 34 }, landmark: "tower" },
  suzuka: { veg: "mixed", trees: 2400, ridge: { color: 0x415f44, height: 240 }, landmark: "torii" },
  miami: { veg: "palm", trees: 60, palms: 130, water: { color: 0x2f8290, kind: "sea" }, skyline: { color: 0xaeb8c2, height: 250, count: 30 } },
  canada: { veg: "broadleaf", trees: 1200, water: { color: 0x355e6b, kind: "lake" }, skyline: { color: 0x8f97a4, height: 190, count: 22 }, landmark: "biosphere" },
  monaco: { veg: "cypress", trees: 280, water: { color: 0x2b6f86, kind: "sea" }, skyline: { color: 0xc9b79c, height: 130, count: 44 }, landmark: "yachts" },
  barcelona: { veg: "pine", trees: 1400, ridge: { color: 0x566f59, height: 320 } },
  austria: { veg: "pine", trees: 3100, ridge: { color: 0x4a654c, height: 920, snow: true } },
  silverstone: { veg: "broadleaf", trees: 760, landmark: "hangars" },
  spa: { veg: "pine", trees: 3600, ridge: { color: 0x3e5642, height: 430 } },
  hungary: { veg: "broadleaf", trees: 640, skyline: { color: 0x9fa49f, height: 140, count: 18 } },
  zandvoort: { veg: "broadleaf", trees: 130, water: { color: 0x35586a, kind: "sea" }, dunes: true, landmark: "lighthouse" },
  monza: { veg: "mixed", trees: 2600, landmark: "villa" },
  madrid: { veg: "broadleaf", trees: 240, skyline: { color: 0x9aa3b0, height: 270, count: 30 } },
  baku: { veg: "broadleaf", trees: 220, water: { color: 0x2e5f70, kind: "sea" }, skyline: { color: 0xbab5a9, height: 180, count: 24 }, landmark: "flame" },
  sepang: { veg: "palm", trees: 2200, palms: 100, ridge: { color: 0x3e5f38, height: 230 } },
  singapore: { veg: "palm", trees: 240, palms: 80, water: { color: 0x27596b, kind: "sea" }, skyline: { color: 0xa3adba, height: 280, count: 34 }, landmark: "mbs" },
  cota: { veg: "broadleaf", trees: 300, landmark: "cota" },
  mexico: { veg: "broadleaf", trees: 240, skyline: { color: 0xa19b95, height: 210, count: 26 }, ridge: { color: 0x6d7265, height: 820, snow: true }, landmark: "volcano" },
  interlagos: { veg: "broadleaf", trees: 860, water: { color: 0x2f5f60, kind: "lake" }, skyline: { color: 0x949daa, height: 230, count: 30 } },
  vegas: { veg: "broadleaf", trees: 60, skyline: { color: 0x938f8b, height: 270, count: 24 }, landmark: "sphere" },
  lusail: { veg: "palm", trees: 110, palms: 40, dunes: true, skyline: { color: 0xaeb6be, height: 270, count: 20 } },
  yas: { veg: "palm", trees: 150, palms: 60, water: { color: SEA, kind: "sea" }, dunes: true, landmark: "dome" },
  bahrain: { veg: "palm", trees: 80, palms: 26, dunes: true },
  jeddah: { veg: "palm", trees: 60, palms: 90, water: { color: 0x2d6f84, kind: "sea" }, skyline: { color: 0xb6bac0, height: 240, count: 26 }, landmark: "spire" },
  korea: { veg: "broadleaf", trees: 760, water: { color: 0x2f5f70, kind: "sea" }, ridge: { color: 0x4f6852, height: 260 } },
};
