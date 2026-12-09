// TYAI assigns one role per module. Keep supervision independent of the base role.
export const profileRoles = ["user", "admin", "academic_supervisor", "admin_academic_supervisor"];

/** @param {unknown} storedRole */
export function profileAccess(storedRole) {
  return {
    role: storedRole === "admin" || storedRole === "admin_academic_supervisor" ? "admin" : "user",
    canConfirmPerformance: storedRole === "academic_supervisor" || storedRole === "admin_academic_supervisor",
  };
}

/** @param {string} baseRole @param {boolean} supervisor */
export function storedProfileRole(baseRole, supervisor) {
  if (baseRole === "admin") return supervisor ? "admin_academic_supervisor" : "admin";
  return supervisor ? "academic_supervisor" : "user";
}

/** @param {{role: string, canConfirmPerformance?: boolean}} account */
export function profileRoleLabel(account) {
  if (account.canConfirmPerformance === true) return account.role === "admin" ? "管理员 · 教务主管" : "教务主管";
  return account.role === "admin" ? "管理员" : "普通成员";
}
