import { createContext, type Dispatch, type SetStateAction } from "react";
import type { CircuitMeta, TEAMS, findDriver } from "../game/circuits";
import type { Hud } from "../game/engine";
import type { Weather } from "../game/sky";
import type { Compound } from "../game/tires";
import type { VisionState } from "../game/vision";
import type { RadioMode, VoiceStatus } from "../game/voice";
import type { LEVELS, Level } from "../game/settings";
import type { RoomPlayer, RoomStatus } from "../lib/multiplayer";

// The race screen's values, handed to its two view modules. Race.tsx builds the object every
// render; the views only read it, so the overlay code can live beside the page rather than in it.
export type RaceViewState = {
  hud: Hud | null;
  meta: CircuitMeta;
  me: ReturnType<typeof findDriver>;
  myTeam: (typeof TEAMS)[number];
  weather: Weather;
  tire: Compound;
  diff: Level;
  radioStatus: VoiceStatus;
  radioMode: RadioMode;
  vis: Pick<VisionState, "hands" | "source" | "gesture" | "drs" | "fps" | "lostFor" | "turn" | "quality">;
  roomPlayers: RoomPlayer[];
  roomStatus: RoomStatus;
  pit: Hud["pit"] | undefined;
  phase: Hud["phase"];
  LEVELS: typeof LEVELS;
  setMuted: Dispatch<SetStateAction<boolean>>;
  // everything else is a plain value or a callback: the views never ask more of it than that
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
};

export const RaceCtx = createContext<RaceViewState>(null as unknown as RaceViewState);
