/**
 * Display label for the staff member who performed an action.
 *
 * A course TA can have a global account role of STUDENT because they are
 * enrolled students with extra TA powers in one room. Their stored role must
 * never be changed (the registration and roll system depends on it), so only
 * the human-readable label is mapped here: anyone acting through the staff
 * routes with role STUDENT or TA is shown as "TA".
 */
const actorRoleLabel = (user) => {
  const role = String(user?.role || '').trim().toUpperCase();
  if (role === 'STUDENT' || role === 'TA') return 'TA';
  if (!role) return 'Staff';
  return role;
};

const formatActor = (user) => {
  const name = String(user?.name || 'Staff').trim();
  return `${name} (${actorRoleLabel(user)})`;
};

module.exports = { actorRoleLabel, formatActor };
