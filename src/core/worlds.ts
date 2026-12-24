/**
 * Worlds for the Chronicle (#85, design note 0006): the words the story is told in. The engine
 * (chronicle.ts) is the same for every world; a world only brings its lines. To add one, fill a
 * `World` and add it to WORLDS: the tests check every companion has a place and a voice, and that
 * no line blames the reader.
 *
 * Blanks: {quests} ("3 quests"), {times} ("twice"), {names}, {deeds}, {badge}, {loot}, {place}.
 * Quest names never go into a line: a deed is told by its kind and its companion's place.
 * Rules for every line: the foe is the struggle, never the reader; a foe line ends with the reader
 * still standing; nothing counts what didn't get done.
 */
import type { CompanionId } from "./party";

/** Kinds of deed, read from a quest's name (chronicle.ts `deedKind`). */
export const DEED_KINDS = [
  "fix",
  "send",
  "move",
  "call",
  "make",
  "clean",
  "ship",
  "learn",
  "money",
  "gather",
  "care",
  "other",
] as const;
export type DeedKind = (typeof DEED_KINDS)[number];

export const WORLD_IDS = ["high-fantasy"] as const;
export type WorldId = (typeof WORLD_IDS)[number];
export const DEFAULT_WORLD: WorldId = "high-fantasy";

export interface Foe {
  name: string;
  /** For a stretch with nothing done. */
  alone: readonly string[];
  /** For a stretch with quests done too. */
  moving: readonly string[];
}

export interface World {
  id: WorldId;
  /** Shown in the picker. */
  name: string;
  /** Who tells the story. */
  narrator: string;
  /** "{place}": where the busiest companion lives. */
  titles: readonly string[];
  openings: readonly string[];
  /** Each companion's home and how they speak of a stretch of quests ("{quests}"). */
  companions: Record<CompanionId, { place: string; lines: readonly string[] }>;
  /** The rest of the companions, "{names}". */
  together: readonly string[];
  foes: { frost: Foe; fog: Foe; storm: Foe };
  /** A quiet stretch: rest, never a loss. */
  camp: readonly string[];
  /** "{deeds}": the deeds below, listed, each following "you". */
  deeds: readonly string[];
  /** How each kind of deed is told, after "you", in past tense, at "{place}" (its companion's home). */
  deedLines: Record<DeedKind, readonly string[]>;
  badge: readonly string[];
  loot: readonly string[];
  closings: readonly string[];
}

const highFantasy: World = {
  id: "high-fantasy",
  name: "High fantasy",
  narrator: "The Loremaster",
  titles: ["Days at {place}", "The Road to {place}", "Banners over {place}"],
  openings: [
    "Hear now the tale of this stretch of the road.",
    "Gather close, and hear what the road brought.",
    "The Loremaster turns a fresh page and begins.",
  ],
  companions: {
    guide: {
      place: "the Crossroads Stone",
      lines: [
        "At the Crossroads Stone, the Guide pointed the way, and you took it: {quests}.",
        "The Guide walked the first mile with you, through {quests}.",
      ],
    },
    healer: {
      place: "the Greenwood Sanctum",
      lines: [
        "In the Greenwood Sanctum, the Healer tended your strength through {quests}.",
        "The Healer's herbs kept you on your feet for {quests}.",
      ],
    },
    quartermaster: {
      place: "the Iron Keep",
      lines: [
        "From the Iron Keep, the Quartermaster armed you for {quests}.",
        "The Quartermaster checked your pack and sent you out on {quests}.",
      ],
    },
    artificer: {
      place: "the Brass Forge",
      lines: [
        "At the Brass Forge, the Artificer hammered beside you through {quests}.",
        "Sparks flew in the Brass Forge: {quests}, built and tempered.",
      ],
    },
    hearthkeeper: {
      place: "the Hollow Hall",
      lines: [
        "In the Hollow Hall, the Hearthkeeper kept the fire lit through {quests}.",
        "The Hearthkeeper swept the hall and set it right: {quests}.",
      ],
    },
    ranger: {
      place: "the Wildwood",
      lines: [
        "The Ranger ran the Wildwood trails with you for {quests}.",
        "Out in the Wildwood, the Ranger and your faithful beast stood guard through {quests}.",
      ],
    },
    bard: {
      place: "the Hall of the Silver Harp",
      lines: [
        "In the Hall of the Silver Harp, the Bard set {quests} to music.",
        "The Bard sang you through {quests}, and the song was yours.",
      ],
    },
    merchant: {
      place: "the Lantern Market",
      lines: [
        "At the Lantern Market, the Merchant counted coin with you over {quests}.",
        "The Merchant's scales tipped your way: {quests} settled.",
      ],
    },
    envoy: {
      place: "the Hall of Banners",
      lines: [
        "The Envoy carried your word to the Hall of Banners: {quests} for the people you care about.",
        "Beneath the Hall of Banners, the Envoy stood with you for {quests}.",
      ],
    },
    scholar: {
      place: "the Tower Library",
      lines: [
        "In the Tower Library, the Scholar opened the old books with you: {quests}.",
        "The Scholar lit a candle in the Tower Library for {quests}.",
      ],
    },
  },
  together: ["{names} joined the march as well.", "The banners of {names} flew beside yours too."],
  foes: {
    frost: {
      name: "the Frost Wyrm",
      alone: [
        "The Frost Wyrm breathed its cold on you {times}. You pressed against the ice and looked for one small step. That is how a thaw begins.",
        "The Frost Wyrm tried {times} to freeze you where you stood. You didn't give it the last word.",
      ],
      moving: [
        "The Frost Wyrm came for you {times}. You found one small step, cracked the ice and kept marching.",
        "The Frost Wyrm's breath caught you {times}, and you broke free and took the next step.",
      ],
    },
    fog: {
      name: "the Grey Fog",
      alone: [
        "The Grey Fog swallowed the road for days. You found its edge, and the trail was still there, waiting for you.",
        "For a while the Grey Fog hid everything. You came back through it anyway, and that is the hardest road of all.",
      ],
      moving: [
        "The Grey Fog had hidden the road for days, but you walked out of it and took up the quest again.",
        "You came back out of the Grey Fog. Returning is the bravest march there is, and you made it.",
      ],
    },
    storm: {
      name: "the Shadow Storm",
      alone: [
        "The Shadow Storm broke over the camp. You held the tent poles and rode it out, and you are still here.",
        "When the Shadow Storm came, you took shelter and endured. Weathering a storm is its own kind of victory.",
      ],
      moving: [
        "The Shadow Storm raged over the road, and you kept walking through it.",
        "Even under the Shadow Storm, you moved the quest forward. The storm did not stop you.",
      ],
    },
  },
  camp: [
    "The party made camp. Fires were lit, boots were dried, and the road waited for you. Rest is part of every quest.",
    "The company rested by the fire. Even heroes need quiet nights, and the road will keep.",
  ],
  deeds: ["Deeds worth singing: you {deeds}.", "The Loremaster writes it down: you {deeds}."],
  deedLines: {
    fix: ["mended what was broken at {place}", "repaired a cracked ward at {place}"],
    send: ["sent a sealed petition from {place}", "dispatched a herald from {place}"],
    move: ["walked the patrol routes of {place}", "ran the trails around {place}"],
    call: ["sent a raven from {place}", "parleyed with allies at {place}"],
    make: ["crafted something new at {place}", "inscribed a fresh scroll at {place}"],
    clean: ["cleared the halls of {place}", "swept the dust from {place}"],
    ship: ["launched a great work from {place}", "raised a finished banner over {place}"],
    learn: ["studied the old texts at {place}", "learned a new rune at {place}"],
    money: ["settled the accounts of {place}", "counted the coffers at {place}"],
    gather: ["gathered supplies at {place}", "stocked the stores of {place}"],
    care: ["tended the hearth-fire at {place}", "restored your strength at {place}"],
    other: ["answered a call at {place}", "carried out a quest at {place}"],
  },
  badge: ["The heralds proclaimed a new title: {badge}.", "The realm now knows you by a new name: {badge}."],
  loot: ["From the hoard you carried home the {loot}.", "Among the spoils: the {loot}."],
  closings: [
    "The road goes on, and so do you.",
    "The map grows longer. Your story isn't finished.",
    "Rest well, hero. Tomorrow the road continues.",
  ],
};

export const WORLDS: Record<WorldId, World> = { "high-fantasy": highFantasy };

export const worldById = (id: string | undefined): World =>
  (WORLD_IDS as readonly string[]).includes(id ?? "") ? WORLDS[id as WorldId] : WORLDS[DEFAULT_WORLD];
