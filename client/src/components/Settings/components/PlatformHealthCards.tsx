import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Alert, Button, CircularProgress, Typography } from '../../ui';
import { ConfigurationCard } from '../../Configuration/common/ConfigurationCard';
import { PlatformIcon } from '../../shared/PlatformBadge';
import { platformFor } from '../../../platforms';

interface Tool {
  name: string;
  version: string | null;
  purpose: string;
  problem: string | null;
}

interface HealthPlatform {
  name: string;
  channels: number;
  recordsLive: boolean;
  listsClips: boolean;
  lastCheck: string | null;
  lastCheckChannel: string | null;
}

interface PlatformTest {
  ok: boolean;
  channel: { channelId: string; uploader: string } | null;
  videos: number;
  seconds: number;
  message: string;
}

type Status = 'ok' | 'unused' | 'unknown';

const STATUS_STYLE: Record<Status, { label: string; color: string }> = {
  ok: { label: 'Working', color: 'var(--success, #16a34a)' },
  unused: { label: 'No channels', color: 'var(--muted-foreground)' },
  unknown: { label: 'Not checked yet', color: 'var(--muted-foreground)' },
};

const failure = (err: unknown, fallback: string): string => {
  const e = err as { response?: { data?: { error?: string } }; message?: string };
  return e?.response?.data?.error ?? e?.message ?? fallback;
};

function PlatformRow({ platform, token }: { platform: HealthPlatform; token: string | null }) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<PlatformTest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const status: Status = platform.channels === 0 ? 'unused' : platform.lastCheck ? 'ok' : 'unknown';

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    setError(null);
    try {
      const response = await axios.post<PlatformTest>(
        `/api/platform-health/${platform.name}/test`,
        {},
        { headers: { 'x-access-token': token ?? '' } }
      );
      setResult(response.data);
    } catch (err: unknown) {
      setError(failure(err, 'The test could not run'));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-1 py-3" style={{ borderTop: '1px solid var(--border)' }} data-testid={`health-${platform.name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <PlatformIcon platform={platform.name} size={22} />
        <Typography variant="subtitle1" style={{ fontWeight: 600 }}>
          {platformFor(platform.name).label}
        </Typography>
        <span className="text-xs font-semibold" style={{ color: STATUS_STYLE[status].color }}>
          {STATUS_STYLE[status].label}
        </span>
        <Typography variant="body2" color="text.secondary">
          {platform.channels} channel{platform.channels === 1 ? '' : 's'}
          {platform.recordsLive ? ' · records live' : ''}
          {platform.listsClips ? ' · clips' : ''}
        </Typography>
        <Button
          size="small"
          variant="outlined"
          onClick={runTest}
          disabled={testing || platform.channels === 0}
          style={{ marginLeft: 'auto' }}
        >
          {testing ? <CircularProgress size={14} /> : 'Test'}
        </Button>
      </div>
      {platform.lastCheck && (
        <Typography variant="body2" color="text.secondary">
          Last check: {new Date(platform.lastCheck).toLocaleString()}
          {platform.lastCheckChannel ? ` (${platform.lastCheckChannel})` : ''}
        </Typography>
      )}
      {result && (
        <Alert severity={result.ok ? 'success' : 'error'}>
          {result.channel ? `${result.channel.uploader}: ` : ''}
          {result.message}
        </Alert>
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </div>
  );
}

// Tributary: the platform and tool health cards of Settings > Maintenance & Rescan
export default function PlatformHealthCards({ token }: { token: string | null }) {
  const [health, setHealth] = useState<{ tools: Tool[]; platforms: HealthPlatform[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await axios.get('/api/platform-health', { headers: { 'x-access-token': token ?? '' } });
      setHealth(response.data);
    } catch (err: unknown) {
      setError(failure(err, 'Failed to load the health report'));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !health) {
    return (
      <div className="flex justify-center py-8">
        <CircularProgress />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {error && <Alert severity="error">{error}</Alert>}
      {health && (
        <>
          <ConfigurationCard
            title="Platforms"
            subtitle="Each platform's latest channel check. Test lists a few videos of one of its channels now."
          >
            <div className="flex justify-end">
              <Button size="small" onClick={() => void load()} disabled={loading}>
                Refresh
              </Button>
            </div>
            {health.platforms.map((platform) => (
              <PlatformRow key={platform.name} platform={platform} token={token} />
            ))}
          </ConfigurationCard>

          <ConfigurationCard title="Tools" subtitle="The programs Tributary runs, and the version of each.">
            <div className="flex flex-col">
              {health.tools.map((tool) => (
                <div
                  key={tool.name}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2"
                  style={{ borderTop: '1px solid var(--border)' }}
                >
                  <Typography variant="body1" style={{ fontWeight: 600, minWidth: 110 }}>
                    {tool.name}
                  </Typography>
                  <Typography variant="body2" style={{ fontFamily: 'var(--font-mono, monospace)', minWidth: 110 }}>
                    {tool.version ?? 'missing'}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" style={{ flex: '1 1 240px' }}>
                    {tool.purpose}
                  </Typography>
                  {tool.problem && (
                    <Typography variant="body2" color="error" style={{ flexBasis: '100%' }}>
                      {tool.problem}
                    </Typography>
                  )}
                </div>
              ))}
            </div>
          </ConfigurationCard>
        </>
      )}
    </div>
  );
}
