import { FormatLogo } from '../FormatLogo';
import { FORMAT_BADGES } from './shared';

const badges = Object.values(FORMAT_BADGES);

export function FormatBadges() {
  return <span className="fp-formats" role="img" aria-label={`Hỗ trợ ${badges.map((badge) => badge.text).join(', ')}`}>
    {badges.map((badge) => <FormatLogo key={badge.text} badge={badge} size={36} />)}
  </span>;
}
