// Turns: who has the floor, as data. A sound only pauses the voice; quiet, or a nod, plays it on
// from the same spot; only words go to Monad, who judges what they meant (go back, or answer).
// It decides time, never words: nothing here reads what was said.

export const RESUME = 600;      // ms of quiet, with no words, before a paused voice plays on

/** What happens on each thing the ears or Monad report, by state: speaking, paused or listening. */
export const RULES = [
  { on: "sound", when: "speaking", then: "pause" },   // any voice under it: stop at once, keep the rest
  { on: "floor", when: "speaking", then: "pause" },
  { on: "nod", when: "paused", then: "resume" },      // it came to nothing, or a nod
  { on: "quiet", when: "paused", then: "resume" },    // RESUME ms and still no words
  { on: "words", when: "any", then: "ask" },          // Monad judges; the paused sound waits
  { on: "back", when: "paused", then: "resume" },     // Monad: it was only a nod, go on
];

/** The rule's action for `on` in `state`, or null. */
export const decide = (on, state) => RULES.find((r) => r.on === on && (r.when === state || r.when === "any"))?.then ?? null;
