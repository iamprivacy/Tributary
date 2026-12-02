import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { Typography } from '../ui';
import { PlatformIcon } from '../shared/PlatformBadge';

interface CreatorEntry {
  id: number;
  name: string;
  channels: Array<{ channel_id: string; uploader: string; platform: string }>;
}

interface CreatorChannelsProps {
  creatorId: number;
  // The id of the channel whose page this is
  channelId: string;
  token: string | null;
}

// The channel's creator, with links to their channels on other platforms
export default function CreatorChannels({ creatorId, channelId, token }: CreatorChannelsProps) {
  const [creator, setCreator] = useState<CreatorEntry | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCreator(null);
    axios
      .get<CreatorEntry[]>('/api/creators', { headers: { 'x-access-token': token ?? '' } })
      .then((response) => {
        if (!cancelled && Array.isArray(response.data)) {
          setCreator(response.data.find((entry) => entry.id === creatorId) ?? null);
        }
      })
      .catch(() => {
        // Without the list there is nothing to show
      });
    return () => {
      cancelled = true;
    };
  }, [creatorId, token]);

  // The name is not on the channel response, so nothing shows until it loads
  if (!creator) return null;

  const others = creator.channels.filter((channel) => channel.channel_id !== channelId);

  return (
    <Typography variant="body2" color="text.secondary" component="div" className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span>
        Creator: <span className="text-foreground font-medium">{creator.name}</span>
      </span>
      {others.length > 0 && <span aria-hidden="true">·</span>}
      {others.length > 0 && <span>Also on</span>}
      {others.map((channel) => (
        <Link
          key={channel.channel_id}
          to={`/channel/${channel.channel_id}`}
          className="inline-flex items-center gap-1 text-foreground hover:underline"
        >
          <PlatformIcon platform={channel.platform} size={18} />
          {channel.uploader}
        </Link>
      ))}
    </Typography>
  );
}
