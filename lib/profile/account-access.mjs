// TYAI assigns one role per module. Keep supervision independent of the base role.
export const profileRoles = ["user", "admin", "academic_supervisor", "admin_academic_supervisor"];

/** @param {{role: string, isAcademicSupervisor?: boolean} | null | undefined} account */
export function managesAcademics(account) {
  return account?.role === "admin" || account?.isAcademicSupervisor === true;
}

/** @param {unknown} storedRole */
export function profileAccess(storedRole) {
  const admin = storedRole === "admin" || storedRole === "admin_academic_supervisor";
  const supervisor = storedRole === "academic_supervisor" || storedRole === "admin_academic_supervisor";
  return {
    role: admin ? "admin" : "user",
    isAcademicSupervisor: supervisor,
    canConfirmPerformance: admin || supervisor,
    canDeleteStudents: admin || supervisor,
  };
}

/** @param {string} baseRole @param {boolean} supervisor */
export function storedProfileRole(baseRole, supervisor) {
  if (baseRole === "admin") return supervisor ? "admin_academic_supervisor" : "admin";
  return supervisor ? "academic_supervisor" : "user";
}

/** @param {{role: string, isAcademicSupervisor?: boolean}} account */
export function profileRoleLabel(account) {
  if (account.role === "admin") return "管理员";
  return account.isAcademicSupervisor === true ? "教务主管" : "成员";
}
