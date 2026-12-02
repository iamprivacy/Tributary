import React from 'react';
import { Youtube as YoutubeIcon } from 'lucide-react';
import { Button, Tooltip } from '../ui';
import { platformFor } from '../../platforms'; // Tributary

interface OpenInYouTubeLinkProps {
  href: string;
  ariaLabel?: string;
  // Tributary: the platform the link opens; YouTube when not given
  platform?: string | null;
}

const OpenInYouTubeLink: React.FC<OpenInYouTubeLinkProps> = ({ href, ariaLabel = 'Open in YouTube', platform }) => {
  // Tributary: another platform's link names and marks that platform
  if (platform && platform !== 'youtube') {
    const info = platformFor(platform);
    const { Icon } = info;
    const label = `Open in ${info.label}`;
    return (
      <Tooltip title={label}>
        <Button asChild size="small" variant="outlined" color="inherit" style={{ textTransform: 'none', flexShrink: 0 }}>
          <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
            Open in
            <Icon size={18} color={info.color} />
          </a>
        </Button>
      </Tooltip>
    );
  }
  return (
  <Tooltip title="Open in YouTube">
    <Button
      asChild
      size="small"
      variant="outlined"
      color="inherit"
      style={{ textTransform: 'none', flexShrink: 0 }}
    >
      <a href={href} target="_blank" rel="noopener noreferrer" aria-label={ariaLabel}>
        Open in
        <YoutubeIcon size={18} />
      </a>
    </Button>
  </Tooltip>
  );
};

export default OpenInYouTubeLink;
