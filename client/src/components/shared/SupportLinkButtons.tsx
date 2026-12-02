import React from 'react';
import { Button } from '../ui';
import { Heart as HeartIcon } from '../../lib/icons';

export const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/iamprivacy';
export const GITHUB_SPONSORS_URL = 'https://github.com/sponsors/DialmasterOrg';
export const PATREON_URL = 'https://www.patreon.com/cw/ChrisDial';
export const ABOUT_PAGE_PATH = '/settings/about';

interface SupportLinkButtonsProps {
  onLinkClick?: () => void;
}

export const SupportLinkButtons: React.FC<SupportLinkButtonsProps> = ({ onLinkClick }) => (
  <div className="flex flex-wrap gap-2">
    <Button asChild variant="contained">
      <a href={BUY_ME_A_COFFEE_URL} target="_blank" rel="noopener noreferrer" onClick={onLinkClick}>
        <HeartIcon className="h-4 w-4" aria-hidden="true" />
        Buy Me a Coffee
      </a>
    </Button>
  </div>
);

// Tributary is built on Youtarr; its author's links stay in Settings > About only.
export const YoutarrCredit: React.FC = () => (
  <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
    <span>Tributary is built on Youtarr. Support its author:</span>
    <Button asChild variant="outlined" size="small">
      <a href={GITHUB_SPONSORS_URL} target="_blank" rel="noopener noreferrer">
        GitHub Sponsors
      </a>
    </Button>
    <Button asChild variant="outlined" size="small">
      <a href={PATREON_URL} target="_blank" rel="noopener noreferrer">
        Patreon
      </a>
    </Button>
  </div>
);

export default SupportLinkButtons;
