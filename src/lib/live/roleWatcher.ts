import type { TeamMembership, TeamRole } from '../teams';

export function roleWatcher(teamId: string, role: TeamRole) {
  let confirmed = false;
  let changed = false;
  return (memberships: TeamMembership[]) => {
    if (changed) return false;
    const current = memberships.find(({ team }) => team.id === teamId)?.role;
    if (current === role) confirmed = true;
    changed = current === undefined ? confirmed : current !== role;
    return changed;
  };
}
