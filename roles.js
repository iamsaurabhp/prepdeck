// The Worker validates and expands these defaults before returning a session.
// Keep labels out of the stored permissions object.
export const rolePresets = Object.freeze({
  user:   Object.freeze({ manageUsers:false, editCourses:false, viewResults:false }),
  editor: Object.freeze({ manageUsers:false, editCourses:true,  viewResults:false }),
  admin:  Object.freeze({ manageUsers:true,  editCourses:true,  viewResults:true })
})
export const roleLabels = Object.freeze({ user:'User', editor:'Editor', admin:'Admin' })
export const knownRole = role => typeof role === 'string' && Object.hasOwn(rolePresets, role)

// An invited admin still has a personal profile. A role label alone never
// enables a control, and a local profile has no online account directory.
export function capabilities(session) {
  const user = session?.user
  const identified = !!user?.id
  const personal = identified && user.role == null && user.access == null
  const local = personal && session.local === true
  const owner = personal && !session.local
  const invited = identified && !session.local && user.role === 'student'
  const access = invited && knownRole(user.access?.role) ? user.access : null
  const grants = access?.permissions
  const manageUsers = owner || grants?.manageUsers === true
  const viewResults = owner || grants?.viewResults === true
  return {
    id:user?.id, owner, local, invited,
    label:owner ? 'Owner' : local ? 'Local profile' : roleLabels[access?.role ?? 'user'],
    editCourses:owner || local || grants?.editCourses === true,
    manageUsers, viewResults, directory:manageUsers || viewResults,
    backup:owner || local
  }
}
