import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Check, ChevronDown, LayoutGrid, List } from 'lucide-react';
import { Job } from '../../types/Job';
import { jobTypeLabel } from '../../utils/jobTypeLabel';
import { platformFor } from '../../platforms';
import { useVideoActivity } from '../../providers/VideoActivityProvider';
import { useSessionState } from '../../hooks/useSessionState';
import NebulaProgress from './NebulaProgress';
import { QueueChannel, QueueJob, QueueSnapshot, QueueVideo } from './types';
import './DownloadQueue.css';

const PEEK_COUNT = 6;
const REFETCH_DELAY_MS = 300;
// Titles the server looks up in the background show up on a later read.
const REREAD_EVERY_MS = 15000;

/**
 * The queue the Downloads page shows, read again whenever a video changes
 * state, the job list changes, or the live download moves to another video.
 */
export function useDownloadQueue(token: string | null, jobs: Job[], currentKey: string): QueueSnapshot | null {
  const [queue, setQueue] = useState<QueueSnapshot | null>(null);
  const [tick, setTick] = useState(0);
  const { snapshot } = useVideoActivity();
  const hasWork = jobs.some((job) => job.status === 'In Progress' || job.status === 'Pending');
  const jobsKey = jobs.filter((job) => job.status === 'In Progress' || job.status === 'Pending')
    .map((job) => `${job.id}:${job.status}`).join(',');

  useEffect(() => {
    if (!hasWork) return undefined;
    const timer = setInterval(() => setTick((n) => n + 1), REREAD_EVERY_MS);
    return () => clearInterval(timer);
  }, [hasWork]);

  useEffect(() => {
    if (!token || !hasWork) {
      setQueue(null);
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      axios.get<QueueSnapshot>('/api/jobs/queue', { headers: { 'x-access-token': token }, signal: controller.signal })
        .then((response) => setQueue(response.data))
        .catch(() => {
          // The next activity change or job poll reads it again.
        });
    }, REFETCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, hasWork, jobsKey, snapshot.revision, currentKey, tick]);

  return queue;
}

const initials = (name: string) =>
  name.split(/[\s&_-]+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join('').toUpperCase() || '?';

const formatDuration = (seconds: number | null) => {
  if (!seconds || seconds <= 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

export const ChannelAvatar: React.FC<{ channelId: string | null; name: string; size?: number }> = ({ channelId, name, size = 28 }) => {
  const [failed, setFailed] = useState(false);
  return (
    <span className="dq-avatar" style={{ width: size, height: size, fontSize: size * 0.4 }} aria-hidden>
      {channelId && !failed
        ? <img src={`/images/channelthumb-${channelId}.jpg`} alt="" loading="lazy" onError={() => setFailed(true)} />
        : initials(name)}
    </span>
  );
};

// bare: the picture alone, for the small peek in the header
export const QueueThumbnail: React.FC<{ video: QueueVideo; bare?: boolean; children?: React.ReactNode }> = ({ video, bare = false, children }) => {
  const [failed, setFailed] = useState(false);
  const platform = platformFor(video.platform);
  const showImage = video.thumbnail && !failed;
  return (
    <div className={`dq-thumb${showImage ? '' : ' dq-thumb-empty'}`}>
      {showImage
        ? <img src={video.thumbnail as string} alt="" loading="lazy" onError={() => setFailed(true)} />
        : !bare && <span className="dq-thumb-url">{video.url || 'No details yet'}</span>}
      {!bare && video.platform !== 'youtube' && (
        <span className="dq-platform"><platform.Icon size={11} color={platform.color} />{platform.label}</span>
      )}
      {!bare && video.duration ? <span className="dq-duration">{formatDuration(video.duration)}</span> : null}
      {!bare && video.state === 'done' && <span className="dq-tick" aria-hidden><Check size={12} strokeWidth={3} /></span>}
      {children}
    </div>
  );
};

const STATE_WORDS: Record<QueueVideo['state'], string> = {
  downloading: 'Downloading',
  queued: 'Waiting',
  done: 'Done',
  skipped: 'Skipped',
};

const VideoTile: React.FC<{ video: QueueVideo; percent: number | null; showChannel?: boolean }> = ({ video, percent, showChannel = false }) => (
  <li className={`dq-tile dq-${video.state}`} data-testid="queue-video">
    <QueueThumbnail video={video}>
      {video.state === 'downloading' && percent !== null && (
        <NebulaProgress variant="filling" value={percent} thin className="dq-tile-bar" aria-label="Download progress" />
      )}
    </QueueThumbnail>
    <div className="dq-tile-title">{video.title || 'Details not found yet'}</div>
    <div className="dq-tile-sub">
      {showChannel && video.channelName ? `${video.channelName} · ` : ''}
      {STATE_WORDS[video.state]}
      {video.state === 'downloading' && percent !== null ? ` · ${Math.round(percent)}%` : ''}
    </div>
  </li>
);

const channelKey = (video: QueueVideo) => video.channelId || video.channelName || '';

// Runs of the same channel, in order: a channel whose videos are split by
// another channel's gets a heading each time, so the order is never broken.
function channelRuns(videos: QueueVideo[]) {
  const runs: QueueVideo[][] = [];
  for (const video of videos) {
    const last = runs[runs.length - 1];
    if (last && channelKey(last[0]) === channelKey(video)) last.push(video);
    else runs.push([video]);
  }
  return runs;
}

const isAhead = (video: QueueVideo) => video.state === 'queued' || video.state === 'downloading';

// The one downloading first, then the rest in the order they will download.
function inLine(videos: QueueVideo[]) {
  return [...videos.filter((video) => video.state === 'downloading'), ...videos.filter((video) => video.state === 'queued')];
}

export type QueueView = 'list' | 'grid';

const VideoRow: React.FC<{ video: QueueVideo; pos: number | undefined; percent: number | null; showChannel?: boolean }> = ({ video, pos, percent, showChannel = false }) => {
  const platform = platformFor(video.platform);
  return (
  <li className={`dq-row dq-${video.state}`} data-testid="queue-video">
    <span className="dq-pos">{video.state === 'done' ? <Check size={14} strokeWidth={3} aria-label="Done" /> : pos ?? '–'}</span>
    <QueueThumbnail video={video} bare />
    <span className="dq-row-title">
      {video.platform !== 'youtube' && (
        <span className="dq-row-pf"><platform.Icon size={12} color={platform.color} />{platform.label}</span>
      )}
      {video.title || video.url || 'Details not found yet'}
      {showChannel && video.channelName ? <span className="dq-muted"> · {video.channelName}</span> : null}
    </span>
    <span className="dq-row-dur">{formatDuration(video.duration)}</span>
    <span className="dq-row-state">
      {video.state === 'downloading' && percent !== null ? `${Math.round(percent)}%` : STATE_WORDS[video.state]}
    </span>
  </li>
  );
};

// Videos in a box of fixed height that scrolls down, as a list or a grid.
const VideoBox: React.FC<{ videos: QueueVideo[]; view: QueueView; positions: Map<QueueVideo, number>; percent: number | null; showChannel?: boolean }> = ({
  videos, view, positions, percent, showChannel = false,
}) => {
  const widest = String(Math.max(0, ...videos.map((video) => positions.get(video) ?? 0))).length;
  return view === 'grid' ? (
    <ul className="dq-box dq-grid">
      {videos.map((video, index) => (
        <VideoTile key={`${video.id || video.url}-${index}`} video={video} percent={percent} showChannel={showChannel} />
      ))}
    </ul>
  ) : (
    <ul className="dq-box dq-rows" style={{ '--dq-pos-w': `${Math.max(widest, 1)}ch` } as React.CSSProperties}>
      {videos.map((video, index) => (
        <VideoRow key={`${video.id || video.url}-${index}`} video={video} pos={positions.get(video)} percent={percent} showChannel={showChannel} />
      ))}
    </ul>
  );
};

const ChannelRow: React.FC<{ videos: QueueVideo[]; view: QueueView; positions: Map<QueueVideo, number>; percent: number | null }> = ({ videos, view, positions, percent }) => {
  const first = videos[0];
  const name = first.channelName || (first.channelId ? first.channelId : 'Channel not known yet');
  return (
    <section className="dq-channel" aria-label={name}>
      <div className="dq-channel-head">
        <ChannelAvatar channelId={first.channelId} name={first.channelName || ''} />
        <span className="dq-channel-name">{name}</span>
        <span className="dq-muted">{videos.length} to go</span>
      </div>
      <VideoBox videos={videos} view={view} positions={positions} percent={percent} />
    </section>
  );
};

const ChannelCheck: React.FC<{ channels: QueueChannel[] }> = ({ channels }) => (
  <ul className="dq-avatars">
    {channels.map((channel) => (
      <li key={channel.channelId} className={`dq-av dq-av-${channel.state}`}>
        <ChannelAvatar channelId={channel.channelId} name={channel.name} size={44} />
        <span>{channel.name}</span>
      </li>
    ))}
  </ul>
);

const QueueJobSection: React.FC<{ job: QueueJob; view: QueueView; percent: number | null }> = ({ job, view, percent }) => {
  // Place in line: only videos still to come get a number.
  const ahead = inLine(job.videos);
  // The job downloads in list order, so the newest finish is the last one: show it first.
  const finished = job.videos.filter((video) => !isAhead(video)).reverse();
  const positions = new Map<QueueVideo, number>();
  ahead.forEach((video, index) => positions.set(video, index + 1));
  const offset = job.offset ?? 0;
  const done = offset + job.videos.filter((video) => video.state === 'done').length;
  const notShown = job.total - offset - job.videos.length;
  const isCheck = job.channels.length > 0;
  return (
    <section className="dq-job" data-testid="queue-job">
      <div className="dq-job-head">
        <span className="dq-job-name">{jobTypeLabel(job.jobType) || job.jobType}</span>
        <span className={`dq-chip ${job.status === 'In Progress' ? 'dq-chip-run' : ''}`}>
          {job.status === 'In Progress' ? 'Running' : 'Queued'}
        </span>
        <span className="dq-muted dq-job-count">
          {isCheck ? `${job.channels.length} channel${job.channels.length === 1 ? '' : 's'}` : `${done} of ${job.total} done`}
        </span>
      </div>
      {isCheck && <ChannelCheck channels={job.channels} />}
      {isCheck && job.videos.length > 0 && (
        // The channels are shown above, so found videos share one row.
        <section className="dq-channel" aria-label="New videos found so far">
          <div className="dq-found">New videos found so far</div>
          <VideoBox videos={[...ahead, ...finished]} view={view} positions={positions} percent={percent} showChannel />
        </section>
      )}
      {!isCheck && channelRuns(ahead).map((videos) => (
        <ChannelRow key={`${channelKey(videos[0])}-${positions.get(videos[0])}`} videos={videos} view={view} positions={positions} percent={percent} />
      ))}
      {!isCheck && finished.length > 0 && (
        <section className="dq-channel" aria-label="Finished">
          <div className="dq-found">Finished <span className="dq-muted">{finished.length}</span></div>
          <VideoBox videos={finished} view={view} positions={positions} percent={percent} showChannel />
        </section>
      )}
      {notShown > 0 && <div className="dq-muted dq-not-shown">+{notShown} more videos in this job</div>}
    </section>
  );
};

interface DownloadQueueProps {
  queue: QueueSnapshot | null;
  /** Jobs from the page's own poll, for the header before the queue has loaded. */
  jobCount: number;
  /** Percent of the video downloading now, when known. */
  percent: number | null;
}

// The Downloads page queue: a one-line summary with a peek of thumbnails, and
// when open, each job's videos in rows by channel.
const DownloadQueue: React.FC<DownloadQueueProps> = ({ queue, jobCount, percent }) => {
  const [open, setOpen] = useSessionState('downloads.queueOpen', true);
  const [view, setView] = useSessionState<QueueView>('downloads.queueView', 'list');
  const jobs = queue?.jobs ?? [];
  const counts = useMemo(() => {
    const videos = jobs.flatMap((job) => job.videos);
    const unseen = jobs.reduce((sum, job) => sum + Math.max(0, job.total - (job.offset ?? 0) - job.videos.length), 0);
    return {
      downloading: videos.filter((video) => video.state === 'downloading').length,
      waiting: videos.filter((video) => video.state === 'queued').length + unseen,
      done: videos.filter((video) => video.state === 'done').length + jobs.reduce((sum, job) => sum + (job.offset ?? 0), 0),
      checks: jobs.filter((job) => job.channels.length > 0).length,
      peek: videos.filter((video) => video.state === 'queued' || video.state === 'downloading'),
    };
  }, [jobs]);
  const total = queue ? jobs.length : jobCount;
  if (total === 0) return null;

  const parts = [`${total} job${total === 1 ? '' : 's'}`];
  if (counts.downloading) parts.push(`downloading ${counts.downloading}`);
  if (counts.waiting) parts.push(`${counts.waiting} waiting`);
  if (counts.done) parts.push(`${counts.done} done`);
  if (counts.checks) parts.push(`${counts.checks} channel check${counts.checks === 1 ? '' : 's'}`);
  const peek = counts.peek.slice(0, PEEK_COUNT);
  const rest = counts.downloading + counts.waiting - peek.length;

  return (
    <div className={`dq-panel${open ? ' dq-open' : ''}`} data-testid="download-queue">
      <div className="dq-headbar">
      <button type="button" className="dq-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="dq-head-text">
          <span className="dq-title">Queue</span>
          <span className="dq-summary">{parts.join(' · ')}</span>
        </span>
        {peek.length > 0 && (
          <span className="dq-peek" aria-hidden>
            {peek.map((video, index) => <QueueThumbnail key={`${video.id || video.url}-${index}`} video={video} bare />)}
            {rest > 0 && <span className="dq-muted">+{rest}</span>}
          </span>
        )}
        <ChevronDown className="dq-chevron" size={20} aria-hidden />
      </button>
      {open && (
        <div className="dq-view" role="group" aria-label="Show the queue as">
          <button type="button" aria-label="List" aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={16} /></button>
          <button type="button" aria-label="Grid" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><LayoutGrid size={16} /></button>
        </div>
      )}
      </div>
      {open && (
        <div className="dq-body">
          {queue
            ? jobs.map((job) => <QueueJobSection key={job.jobId} job={job} view={view} percent={percent} />)
            : <div className="dq-muted dq-loading">Reading the queue…</div>}
        </div>
      )}
    </div>
  );
};

export default DownloadQueue;
