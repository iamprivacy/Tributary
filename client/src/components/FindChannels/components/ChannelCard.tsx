import React from 'react';
import { Avatar, Box, Button, Card, CardActionArea, CircularProgress, Typography } from '../../ui';
import { ChannelSearchResult } from '../types';
import OpenInYouTubeLink from '../../shared/OpenInYouTubeLink';
import { PlatformAvatarBadge } from '../../shared/PlatformBadge';
import { followWords, platformFor } from '../../../platforms';
import { formatCompactCount as formatCount } from '../../../utils/formatters';

interface ChannelCardProps {
  result: ChannelSearchResult;
  // Opens the channel's page
  onClick: () => void;
  onSubscribe: () => void;
  // True while the channel's page is being prepared
  opening?: boolean;
}

export default function ChannelCard({ result, onClick, onSubscribe, opening = false }: ChannelCardProps) {
  const platform = result.platform || 'youtube';
  const words = followWords(platform);
  const followerWord = words.action === 'Follow' ? 'followers' : 'subscribers';
  return (
    <Card className="overflow-hidden hover:shadow-md transition-shadow flex flex-col">
      <CardActionArea
        className="flex-1"
        onClick={onClick}
        disabled={opening}
        aria-label={`View ${result.name} on ${platformFor(platform).label}`}
      >
        <Box className="p-3 flex flex-col items-center gap-1.5 text-center">
          <PlatformAvatarBadge platform={platform} size={24}>
            <Avatar
              src={result.thumbnailUrl || undefined}
              alt={result.name}
              className="h-20 w-20"
              imgProps={{ loading: 'lazy' }}
            />
          </PlatformAvatarBadge>
          <Typography variant="body2" className="font-semibold line-clamp-1">
            {result.name}
          </Typography>
          {result.handle && (
            <Typography variant="caption" className="text-muted-foreground line-clamp-1">
              {result.handle}
            </Typography>
          )}
          <Box className="flex items-center gap-2 flex-wrap justify-center">
            {result.subscriberCount !== null && (
              <Typography variant="caption" className="text-muted-foreground">
                {formatCount(result.subscriberCount)} {followerWord}
              </Typography>
            )}
            {result.videoCount !== null && (
              <Typography variant="caption" className="text-muted-foreground">
                {formatCount(result.videoCount)} videos
              </Typography>
            )}
          </Box>
          {opening && <CircularProgress size={16} aria-label={`Opening ${result.name}`} />}
        </Box>
      </CardActionArea>
      <Box className="flex flex-wrap items-center justify-center gap-2 px-3 pb-3">
        <Button
          size="small"
          variant={result.subscribed ? 'outlined' : 'contained'}
          disabled={result.subscribed}
          onClick={onSubscribe}
          aria-label={result.subscribed ? `${words.done} to ${result.name}` : `${words.action} ${result.name}`}
        >
          {result.subscribed ? words.done : words.action}
        </Button>
        <OpenInYouTubeLink href={result.url} platform={platform} ariaLabel={`Open ${result.name} in YouTube`} />
      </Box>
    </Card>
  );
}
