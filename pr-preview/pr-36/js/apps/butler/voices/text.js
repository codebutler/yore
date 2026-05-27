// Shared text prep for the voice engines. Butler wraps stage directions
// in asterisks (*poke*); strip the markers so no engine speaks a literal
// "*", and collapse whitespace. Engines may clean further (SAM's reciter
// is the fussiest — see voices/sam.js).

export function stripMarkup(text) {
  return String(text)
    .replace(/\*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
