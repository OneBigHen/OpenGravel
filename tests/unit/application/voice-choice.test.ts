import { describe, expect, it } from "vitest";

import { offeredVoices, voiceToUse, type DeviceVoice } from "@/application/ride-session/voice-choice";
import { distanceWords, roadWords } from "@/application/ride-session/spoken-words";
import { spokenManeuver } from "@/application/ride-session/ride-focus-view-model";
import { asSessionInstructionId } from "@/domain/ride-session/ids";

const phone = (...voices: readonly (readonly [id: string, name: string, lang?: string])[]): readonly DeviceVoice[] => voices.map(([id, name, lang = "en-US"], index) => ({ id, name, lang, index }));
const SAMANTHA = ["com.apple.voice.compact.en-US.Samantha", "Samantha"] as const;

describe("the voice that reads the turns", () => {
  it("uses the best downloaded voice without being asked, by its own place in the phone's list", () => {
    const voices = offeredVoices(phone(["com.apple.eloquence.en-US.Flo", "Flo"], SAMANTHA, ["com.apple.voice.enhanced.en-US.Evan", "Evan (Enhanced)"], ["com.apple.voice.compact.de-DE.Anna", "Anna", "de-DE"], ["com.apple.voice.premium.en-US.Zoe", "Zoe (Premium)"], ["com.apple.speech.synthesis.voice.Zarvox", "Zarvox"]));
    expect(voices.map(({ label, grade, index }) => [label, grade, index])).toEqual([["Zoe", 3, 4], ["Evan", 2, 2], ["Samantha", 1, 1]]);
    expect(voiceToUse(voices, null)?.label).toBe("Zoe");
    expect(voiceToUse(voices, SAMANTHA[0])?.label).toBe("Samantha");
    expect(voiceToUse(voices, "gone")?.label).toBe("Zoe");
  });

  it("leaves a phone with nothing better to its own voice, and never picks an accent by itself", () => {
    expect(voiceToUse(offeredVoices(phone(SAMANTHA, ["com.apple.voice.premium.en-GB.Serena", "Serena (Premium)", "en-GB"])), null)).toBeNull();
  });

  it("names browser voices like people", () => {
    expect(offeredVoices(phone(["Microsoft Ava Online (Natural) - English (United States)", "Microsoft Ava Online (Natural) - English (United States)"]))[0]).toMatchObject({ label: "Ava", grade: 3 });
  });
});

describe("words a person would use", () => {
  it("says distances", () => {
    expect([30, 91, 300, 420, 805, 1207, 1609, 2414, 3219, 4100, 19_300].map(distanceWords)).toEqual(["100 feet", "300 feet", "1000 feet", "a quarter mile", "half a mile", "three quarters of a mile", "a mile", "a mile and a half", "2 miles", "2 and a half miles", "12 miles"]);
  });

  it("says road numbers, and leaves names alone", () => {
    expect(["PA 23", "PA-23", "US 322", "I-476 N", "SR 1012", "CR 12", "Ridge Road", "Pa Drive", "I Street", "PA 23; US 202", "T 345"].map(roadWords)).toEqual(["Route 23", "Route 23", "Route 322", "Interstate 476 north", "Route 1012", "County Road 12", "Ridge Road", "Pa Drive", "I Street", "Route 23, Route 202", "Township Road 345"]);
  });

  it("tells the turn straight after with the one before it", () => {
    const turn = { instructionId: asSessionInstructionId("one"), kind: "turn", maneuver: "left", roadName: "PA 23", distanceMeters: 805, targetStopId: null } as const;
    const next = { kind: "turn", maneuver: "right", roadName: "Hill Road", targetStopId: null } as const;
    expect(spokenManeuver({ ...turn, next, lanes: "Use the left lane" })).toBe("In half a mile, turn left onto Route 23, then turn right onto Hill Road. Use the left lane.");
    expect(spokenManeuver({ ...turn, next }, 10)).toBe("Turn left onto Route 23, then turn right onto Hill Road.");
    expect(spokenManeuver(turn, 10)).toBe("Turn left onto Route 23 now.");
  });
});
