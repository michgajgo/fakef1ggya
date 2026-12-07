// Scenery around the track; the time of day is chosen per race (see sky.ts).
export type Scenery = "city" | "park" | "grass" | "forest" | "desert";

export type CircuitMeta = {
  id: string;
  name: string;
  fullName: string;
  country: string;
  km: number;
  turns: number;
  direction: "시계 방향" | "반시계 방향" | "8자형";
  scenery: Scenery;
  width: number;
  street: boolean;
  blurb: string;
  since: string;
  // 2026 calendar round, 0 = not raced in 2026
  round: number;
  // a circuit drawn from its own 3D model instead of the generated scenery (world.ts)
  model?: boolean;
  // a special entry that shares another circuit's centre line (the film opening, for example)
  trackId?: string;
  // fixed conditions for a special event, instead of the random time/weather
  preset?: { tod: number; weather: "clear" | "drizzle" | "rain" };
  // label in place of the calendar-round line on the home screen
  special?: string;
};

const CW = "시계 방향", ACW = "반시계 방향";

// 길이·코너 수·방향 출처: 위키백과 "List of Formula One circuits", 각 서킷 문서, koreacircuit.com
// 2026 라운드 순서: 위키백과 "2026 Formula One World Championship"
export const CIRCUITS: CircuitMeta[] = [
  { id: "albert", name: "앨버트 파크", fullName: "Albert Park Circuit · 멜버른", country: "호주", km: 5.278, turns: 16, direction: CW, scenery: "park", width: 13, street: false, round: 1,
    blurb: "호수를 끼고 공원 도로를 달리는 개막전 서킷. 빠른 시케인과 가까운 벽.", since: "1996년부터 호주 GP" },
  { id: "shanghai", name: "상하이", fullName: "Shanghai International Circuit", country: "중국", km: 5.451, turns: 16, direction: CW, scenery: "grass", width: 15, street: false, round: 2,
    blurb: "달팽이처럼 계속 조여드는 1번 코너와 1km가 넘는 뒷직선.", since: "2004년부터 중국 GP" },
  { id: "suzuka", name: "스즈카", fullName: "Suzuka International Racing Course", country: "일본", km: 5.807, turns: 18, direction: "8자형", scenery: "forest", width: 14, street: false, round: 3,
    blurb: "S자 연속 코너와 130R, 그리고 다리 위아래로 교차하는 8자 레이아웃.", since: "1987년부터 일본 GP" },
  { id: "miami", name: "마이애미", fullName: "Miami International Autodrome", country: "미국", km: 5.412, turns: 19, direction: ACW, scenery: "city", width: 13, street: true, round: 4,
    blurb: "미식축구 경기장 주변에 만든 임시 서킷. 빠른 직선 끝에 좁은 시케인.", since: "2022년부터 마이애미 GP" },
  { id: "canada", name: "질 빌뇌브", fullName: "Circuit Gilles Villeneuve · 몬트리올", country: "캐나다", km: 4.361, turns: 14, direction: CW, scenery: "park", width: 12, street: true, round: 5,
    blurb: "섬 위의 직선과 시케인. 마지막 시케인 바깥 벽은 '챔피언의 벽'.", since: "1978년부터 캐나다 GP" },
  { id: "monaco", name: "모나코", fullName: "Circuit de Monaco · 몬테카를로", country: "모나코", km: 3.337, turns: 19, direction: CW, scenery: "city", width: 10, street: true, round: 6,
    blurb: "가장 좁고 느린 시가지 서킷. 헤어핀, 터널, 항구 옆 시케인까지 벽 사이로만 달려요.", since: "1950년부터 모나코 GP" },
  { id: "barcelona", name: "바르셀로나-카탈루냐", fullName: "Circuit de Barcelona-Catalunya", country: "스페인", km: 4.657, turns: 14, direction: CW, scenery: "grass", width: 14, street: false, round: 7,
    blurb: "긴 오른쪽 3번 코너와 고속·저속 코너가 고르게 섞인 테스트 서킷.", since: "1991년부터 F1" },
  { id: "austria", name: "레드불 링", fullName: "Red Bull Ring · 슈필베르크", country: "오스트리아", km: 4.318, turns: 10, direction: CW, scenery: "forest", width: 14, street: false, round: 8,
    blurb: "산비탈을 오르내리는 짧은 서킷. 코너가 10개뿐이라 랩이 아주 빨라요.", since: "1970년부터 오스트리아 GP" },
  { id: "silverstone", name: "실버스톤", fullName: "Silverstone Circuit", country: "영국", km: 5.891, turns: 18, direction: CW, scenery: "grass", width: 15, street: false, round: 9,
    blurb: "매곳·베켓츠의 초고속 S자. 첫 월드 챔피언십 레이스가 열린 곳.", since: "1950년부터 영국 GP" },
  { id: "silverstone-2024", name: "실버스톤 2024 · 3D", fullName: "Silverstone Circuit 2024", country: "영국", km: 5.891, turns: 18, direction: CW, scenery: "grass", width: 15, street: false, round: 0, model: true, special: "3D 모델 · 실험", blurb: "원본 2024 모델 기반의 실험용 레이스.", since: "2024 레이아웃" },
  { id: "silverstone-movie", name: "실버스톤 · F1 더 무비 3D", fullName: "Silverstone Circuit · F1 The Movie (2025)", country: "영국", km: 5.891, turns: 18, direction: CW, scenery: "grass", width: 15, street: false, round: 0, model: true,
    trackId: "silverstone-2024", preset: { tod: 18.35, weather: "clear" }, special: "F1 더 무비 · 3D",
    blurb: "2023–24년 촬영 당시 실제 서킷을 바탕으로 한 3D 영화 테마. APXGP 피트 장식과 늦은 오후 조명.", since: "2025년 개봉 영화 · 2024 모델 기반" },
  { id: "spa", name: "스파-프랑코샹", fullName: "Circuit de Spa-Francorchamps", country: "벨기에", km: 7.004, turns: 20, direction: CW, scenery: "forest", width: 14, street: false, round: 10,
    blurb: "가장 긴 서킷. 오 루즈와 라디옹을 지나 숲속 고속 구간으로.", since: "1950년부터 벨기에 GP" },
  { id: "hungary", name: "헝가로링", fullName: "Hungaroring · 부다페스트 근교", country: "헝가리", km: 4.381, turns: 14, direction: CW, scenery: "grass", width: 13, street: false, round: 11,
    blurb: "쉴 틈 없이 이어지는 중저속 코너. 추월이 어려운 '벽 없는 모나코'.", since: "1986년부터 헝가리 GP" },
  { id: "zandvoort", name: "잔드보르트", fullName: "Circuit Zandvoort", country: "네덜란드", km: 4.259, turns: 14, direction: CW, scenery: "grass", width: 12, street: false, round: 12,
    blurb: "바닷가 모래 언덕 사이 좁은 서킷. 기울어진 뱅크 코너가 두 개.", since: "1952년부터 네덜란드 GP" },
  { id: "monza", name: "몬차", fullName: "Autodromo Nazionale Monza", country: "이탈리아", km: 5.793, turns: 11, direction: CW, scenery: "forest", width: 14, street: false, round: 13,
    blurb: "숲속의 초고속 서킷. 긴 직선과 시케인, 마지막 파라볼리카.", since: "1950년부터 이탈리아 GP" },
  { id: "madrid", name: "마드링", fullName: "Madring · 마드리드", country: "스페인", km: 5.414, turns: 22, direction: CW, scenery: "city", width: 13, street: true, round: 14,
    blurb: "2026년에 새로 생긴 마드리드 시가지·전시장 혼합 서킷.", since: "2026년부터 스페인 GP" },
  { id: "baku", name: "바쿠", fullName: "Baku City Circuit", country: "아제르바이잔", km: 6.003, turns: 20, direction: ACW, scenery: "city", width: 12, street: true, round: 15,
    blurb: "구시가지 성벽 옆 좁은 골목과 2km 넘게 이어지는 전속력 구간.", since: "2016년부터 F1" },
  { id: "sepang", name: "세팡", fullName: "Sepang International Circuit", country: "말레이시아", km: 5.543, turns: 15, direction: CW, scenery: "forest", width: 16, street: false, round: 16,
    blurb: "열대 숲 속 넓은 서킷. 2026년 바레인 GP가 이곳에서 열렸어요.", since: "1999년부터 F1" },
  { id: "singapore", name: "마리나 베이", fullName: "Marina Bay Street Circuit", country: "싱가포르", km: 4.927, turns: 19, direction: ACW, scenery: "city", width: 12, street: true, round: 17,
    blurb: "조명 아래 벽 사이를 달리는 시가지 서킷. 실수 한 번이면 벽이에요.", since: "2008년부터 싱가포르 GP" },
  { id: "cota", name: "서킷 오브 디 아메리카스", fullName: "Circuit of the Americas · 오스틴", country: "미국", km: 5.513, turns: 20, direction: ACW, scenery: "grass", width: 15, street: false, round: 18,
    blurb: "언덕 위로 치고 올라가는 1번 코너와 실버스톤을 닮은 S자 구간.", since: "2012년부터 미국 GP" },
  { id: "mexico", name: "에르마노스 로드리게스", fullName: "Autódromo Hermanos Rodríguez · 멕시코시티", country: "멕시코", km: 4.304, turns: 17, direction: CW, scenery: "park", width: 14, street: false, round: 19,
    blurb: "공기가 옅은 고지대 서킷. 야구장 관중석 사이를 지나는 마지막 구간.", since: "1963년부터 멕시코 GP" },
  { id: "interlagos", name: "인터라고스", fullName: "Autódromo José Carlos Pace · 상파울루", country: "브라질", km: 4.309, turns: 15, direction: ACW, scenery: "park", width: 14, street: false, round: 20,
    blurb: "내리막 S자로 시작해 오르막 직선으로 끝나는 짧고 굴곡 많은 서킷.", since: "1973년부터 브라질 GP" },
  { id: "vegas", name: "라스베이거스", fullName: "Las Vegas Strip Circuit", country: "미국", km: 6.201, turns: 17, direction: ACW, scenery: "city", width: 13, street: true, round: 21,
    blurb: "네온 거리 스트립 위의 초고속 직선. 밤에 열리는 레이스.", since: "2023년부터 라스베이거스 GP" },
  { id: "lusail", name: "루사일", fullName: "Lusail International Circuit", country: "카타르", km: 5.419, turns: 16, direction: CW, scenery: "desert", width: 14, street: false, round: 22,
    blurb: "사막 위 빠르게 흐르는 중고속 코너. 조명 아래 야간 레이스.", since: "2021년부터 F1" },
  { id: "yas", name: "야스 마리나", fullName: "Yas Marina Circuit · 아부다비", country: "아랍에미리트", km: 5.281, turns: 16, direction: ACW, scenery: "desert", width: 14, street: false, round: 23,
    blurb: "해 질 녘에 출발해 밤에 끝나는 시즌 마지막 레이스.", since: "2009년부터 아부다비 GP" },
  { id: "bahrain", name: "바레인", fullName: "Bahrain International Circuit · 사키르", country: "바레인", km: 5.412, turns: 15, direction: CW, scenery: "desert", width: 15, street: false, round: 0,
    blurb: "사막 한가운데 강한 브레이킹 지점이 많은 서킷. 2026년엔 열리지 않았어요.", since: "2004년부터 바레인 GP" },
  { id: "jeddah", name: "제다", fullName: "Jeddah Corniche Circuit", country: "사우디아라비아", km: 6.174, turns: 27, direction: ACW, scenery: "city", width: 12, street: true, round: 0,
    blurb: "홍해 해변을 따라 벽 사이로 달리는 가장 빠른 시가지 서킷. 2026년엔 열리지 않았어요.", since: "2021년부터 사우디 GP" },
  { id: "korea", name: "코리아 인터내셔널", fullName: "Korea International Circuit · 영암", country: "대한민국", km: 5.615, turns: 18, direction: ACW, scenery: "grass", width: 14, street: false, round: 0,
    blurb: "1.2km 직선 끝 급브레이크, 바닷가 시가지 구간으로 이어지는 영암 서킷.", since: "2010–2013 코리아 GP" },
];

export const findCircuit = (id?: string) => CIRCUITS.find((c) => c.id === id) ?? CIRCUITS[0];

// 2026 시즌 개막 라인업 (출처: 위키백과 "2026 Formula One World Championship" 참가 명단).
// 차 색은 각 팀 리버리를 단순화한 것.
export type Team = {
  id: string; name: string; car: string; engine: string;
  primary: string; secondary: string; accent: string; helmet: string;
  // the words painted on the car (defaults to the team name)
  livery?: string;
};

export const TEAMS: Team[] = [
  // F1 The Movie's fictional team: black and gold, "APX GP" painted on the body
  { id: "apex", name: "에이펙스 GP", car: "APX-01", engine: "에이펙스", primary: "#15161a", secondary: "#d2a34c", accent: "#f0d98c", helmet: "#c9a227", livery: "APX GP" },
  { id: "mclaren", name: "맥라렌", car: "MCL40", engine: "메르세데스", primary: "#ff8000", secondary: "#1c1e22", accent: "#47c7fc", helmet: "#ffd400" },
  { id: "ferrari", name: "페라리", car: "SF-26", engine: "페라리", primary: "#dc0000", secondary: "#ffffff", accent: "#ffe500", helmet: "#ffe500" },
  { id: "mercedes", name: "메르세데스", car: "F1 W17", engine: "메르세데스", primary: "#c3c8cc", secondary: "#101214", accent: "#00d7b6", helmet: "#f2f2f2" },
  { id: "redbull", name: "레드불 레이싱", car: "RB22", engine: "레드불 포드", primary: "#1b2a5e", secondary: "#e2183f", accent: "#ffcc00", helmet: "#ffcc00" },
  { id: "aston", name: "애스턴 마틴", car: "AMR26", engine: "혼다", primary: "#00594f", secondary: "#cedc00", accent: "#ffffff", helmet: "#cedc00" },
  { id: "alpine", name: "알핀", car: "A526", engine: "메르세데스", primary: "#1d5bc9", secondary: "#ff7eb9", accent: "#ffffff", helmet: "#ffffff" },
  { id: "williams", name: "윌리엄스", car: "FW48", engine: "메르세데스", primary: "#0b2a6f", secondary: "#2f8cff", accent: "#ffffff", helmet: "#2f8cff" },
  { id: "rb", name: "레이싱 불스", car: "VCARB 03", engine: "레드불 포드", primary: "#f2f4f7", secondary: "#1a3cd6", accent: "#e2183f", helmet: "#1a3cd6" },
  { id: "haas", name: "하스", car: "VF-26", engine: "페라리", primary: "#eceef0", secondary: "#18191b", accent: "#e10600", helmet: "#e10600" },
  { id: "audi", name: "아우디", car: "R26", engine: "아우디", primary: "#9aa0a6", secondary: "#141516", accent: "#ff2b1c", helmet: "#ff2b1c" },
  { id: "cadillac", name: "캐딜락", car: "MAC-26", engine: "페라리", primary: "#111214", secondary: "#e8e8e8", accent: "#c8a85a", helmet: "#e8e8e8" },
];

export type Driver = { code: string; name: string; num: number; team: string; country: string };

export const DRIVERS: Driver[] = [
  // Apex GP (F1 The Movie)
  { code: "HAY", name: "소니 헤이스", num: 7, team: "apex", country: "미국" },
  { code: "PEA", name: "조슈아 피어스", num: 12, team: "apex", country: "영국" },
  { code: "NOR", name: "랜도 노리스", num: 1, team: "mclaren", country: "영국" },
  { code: "PIA", name: "오스카 피아스트리", num: 81, team: "mclaren", country: "호주" },
  { code: "LEC", name: "샤를 르클레르", num: 16, team: "ferrari", country: "모나코" },
  { code: "HAM", name: "루이스 해밀턴", num: 44, team: "ferrari", country: "영국" },
  { code: "RUS", name: "조지 러셀", num: 63, team: "mercedes", country: "영국" },
  { code: "ANT", name: "키미 안토넬리", num: 12, team: "mercedes", country: "이탈리아" },
  { code: "VER", name: "막스 페르스타펜", num: 3, team: "redbull", country: "네덜란드" },
  { code: "HAD", name: "아이작 하자르", num: 6, team: "redbull", country: "프랑스" },
  { code: "ALO", name: "페르난도 알론소", num: 14, team: "aston", country: "스페인" },
  { code: "STR", name: "랜스 스트롤", num: 18, team: "aston", country: "캐나다" },
  { code: "GAS", name: "피에르 가슬리", num: 10, team: "alpine", country: "프랑스" },
  { code: "COL", name: "프랑코 콜라핀토", num: 43, team: "alpine", country: "아르헨티나" },
  { code: "ALB", name: "알렉산더 알본", num: 23, team: "williams", country: "태국" },
  { code: "SAI", name: "카를로스 사인츠", num: 55, team: "williams", country: "스페인" },
  { code: "LAW", name: "리암 로슨", num: 30, team: "rb", country: "뉴질랜드" },
  { code: "LIN", name: "아르비드 린드블라드", num: 41, team: "rb", country: "영국" },
  { code: "OCO", name: "에스테반 오콘", num: 31, team: "haas", country: "프랑스" },
  { code: "BEA", name: "올리버 베어먼", num: 87, team: "haas", country: "영국" },
  { code: "HUL", name: "니코 휠켄베르크", num: 27, team: "audi", country: "독일" },
  { code: "BOR", name: "가브리엘 보르톨레토", num: 5, team: "audi", country: "브라질" },
  { code: "PER", name: "세르히오 페레스", num: 11, team: "cadillac", country: "멕시코" },
  { code: "BOT", name: "발테리 보타스", num: 77, team: "cadillac", country: "핀란드" },
];

export const teamIndex = (id: string) => Math.max(0, TEAMS.findIndex((t) => t.id === id));
// 에이펙스 GP는 비밀번호 없이 누구나 고를 수 있다(사용자 요청).
export function canDriveApex() {
  return true;
}

const defaultDriver = DRIVERS.find((d) => d.code === "NOR")!;
export const findDriver = (code?: string | null) =>
  DRIVERS.find((d) => d.code === code && (d.team !== "apex" || canDriveApex())) ?? defaultDriver;
// 0 for a team's first-listed driver, 1 for the teammate: the teammate's car wears the team's
// accent colour on the nose, engine cover and wings, and a yellow T-camera, as on real grids
export const seatOf = (d: Driver) => Math.max(0, DRIVERS.filter((x) => x.team === d.team).indexOf(d));
export const GRID_SIZE = DRIVERS.length;
