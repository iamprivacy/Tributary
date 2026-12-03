import React from 'react';
import { Button, Tooltip } from '../ui';
import { platformFor } from '../../platforms'; // Tributary

interface OpenInYouTubeLinkProps {
  href: string;
  // Tributary: what the link opens, named in the screen reader label ("Open Tim in Twitch")
  name?: string;
  // Tributary: the platform the link opens; YouTube when not given
  platform?: string | null;
}

// Tributary: every site's link is marked with that site's own icon and color
const OpenInYouTubeLink: React.FC<OpenInYouTubeLinkProps> = ({ href, name, platform }) => {
  const info = platformFor(platform || 'youtube');
  const { Icon } = info;
  const title = `Open in ${info.label}`;
  return (
    <Tooltip title={title}>
      <Button asChild size="small" variant="outlined" color="inherit" style={{ textTransform: 'none', flexShrink: 0 }}>
        <a href={href} target="_blank" rel="noopener noreferrer" aria-label={name ? `Open ${name} in ${info.label}` : title}>
          Open in
          <Icon size={18} color={info.color} />
        </a>
      </Button>
    </Tooltip>
  );
};

export default OpenInYouTubeLink;
