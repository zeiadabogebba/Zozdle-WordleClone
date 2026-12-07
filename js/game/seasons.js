// Seasons come from the server as { number, name, starts_on }, oldest first.
export const seasonList = () => (window.ZOZDLE_ONLINE && window.ZOZDLE_ONLINE.seasons) || [];

export function seasonOn(iso) {
  let found = null;
  for (const s of seasonList()) if (s.starts_on <= iso) found = s;
  return found;
}
