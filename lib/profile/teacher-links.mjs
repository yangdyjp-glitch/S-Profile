// Private server configuration maps immutable S-Profile account IDs to catalog IDs.
// Invalid or competing bindings must never fall back to a display name.
/** @param {string | undefined} value @returns {Map<string, string>} */
export function teacherLinks(value) {
  if (!value?.trim()) return new Map();
  let data;
  try { data = JSON.parse(value); } catch { throw Error("Invalid APP_TEACHER_LINKS JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("Invalid APP_TEACHER_LINKS mapping");
  const links = new Map();
  const reserved = new Set();
  for (const [user, teacher] of Object.entries(data)) {
    if (!user.trim() || user !== user.trim() || typeof teacher !== "string" ||
        !teacher.trim() || teacher !== teacher.trim() || reserved.has(teacher))
      throw Error("Invalid or duplicate APP_TEACHER_LINKS assignment");
    links.set(user, teacher);
    reserved.add(teacher);
  }
  return links;
}

/**
 * @param {Map<string,string>} links
 * @param {{id:string,name:string}} actor
 * @param {{id:string}[]} users Active accounts with the same display name
 * @param {{id:string,name:string,active?:boolean,deleted?:boolean}[]} catalog
 * @param {boolean} [allowLegacy] Older mail records can lack the active flag.
 */
export function responsibleTeacher(links, actor, users, catalog, allowLegacy = false) {
  const fixed = links.get(actor.id);
  if (fixed) return catalog.some(t => t.id === fixed && !t.deleted && t.active === true) ? fixed : "";
  if (!actor.name.trim() || users.length !== 1 || users[0].id !== actor.id) return "";
  const same = catalog.filter(t => !t.deleted && (allowLegacy || t.active) && t.name === actor.name);
  if (same.length !== 1 || [...links.values()].includes(same[0].id)) return "";
  return same[0].id;
}
