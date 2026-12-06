import { FailedVideo, DownloadDiagnosis } from '../../types/Job';

// Shapes of the downloadProgress WebSocket payloads and the
// GET /api/jobs/current-activity REST snapshot. The server-side source of
// truth is DownloadProgressMonitor.buildPayload() and the downloadJobFinalizer
// final payload; keep these in sync with those emitters.

export interface ParsedProgress {
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSecond: number;
  etaSeconds: number;
}

export interface VideoInfo {
  channel: string;
  title: string;
  displayTitle: string;
}

export interface VideoCount {
  current: number;
  total: number;
  completed: number;
  skipped: number;
  skippedThisChannel: number;
}

export interface StructuredProgress {
  jobId: string;
  progress: ParsedProgress;
  stalled: boolean;
  state?: string;
  videoInfo?: VideoInfo;
  downloadType?: string;
  currentChannelName?: string;
  // Page of the channel's video list being read (state 'listing'), 0 when unknown.
  listingPage?: number;
  videoCount?: VideoCount;
  // The video downloading now (any platform's id), null between videos
  youtubeId?: string | null;
}

export interface TerminatedChannelSummary {
  channelId: string;
  uploader?: string | null;
  url?: string | null;
  terminatedAt?: string | null;
}

// A download job that ended in an error or was terminated, from a run summary.
export interface DownloadJobIssue {
  status: string;
  reason?: string | null;
  byUser?: boolean;
}

export interface FinalSummary {
  totalDownloaded: number;
  totalSkipped: number;
  totalFailed?: number;
  totalAutoRetried?: number;
  totalMembersOnly?: number;
  totalAlreadyDownloaded?: number;
  totalNotAvailable?: number;
  totalTerminatedChannels?: number;
  totalTerminationFailures?: number;
  failedVideos?: FailedVideo[];
  diagnoses?: DownloadDiagnosis[];
  terminatedChannels?: TerminatedChannelSummary[];
  terminationFailures?: string[];
  jobIssues?: DownloadJobIssue[];
  jobType: string;
  completedAt?: string;
  // Set when a later check found nothing new and this is the last real result.
  lastCheckedAt?: string;
}

// One downloadProgress message payload (live broadcast or REST replay)
export interface DownloadProgressPayload {
  dateTimeStamp?: number;
  clearPreviousSummary?: boolean;
  warning?: boolean;
  terminationReason?: string;
  error?: boolean;
  errorCode?: string;
  text?: string;
  progress?: StructuredProgress;
  finalSummary?: FinalSummary;
}

// GET /api/jobs/queue (server: modules/download/queueDetails.js; keep in sync).
export interface QueueVideo {
  id: string | null;
  url: string | null;
  state: 'downloading' | 'queued' | 'done' | 'skipped';
  title: string | null;
  channelId: string | null;
  channelName: string | null;
  platform: string;
  thumbnail: string | null;
  duration: number | null;
}

export interface QueueChannel {
  channelId: string;
  name: string;
  platform: string;
  state: 'checked' | 'checking' | 'waiting';
}

export interface QueueJob {
  jobId: string;
  jobType: string;
  status: 'In Progress' | 'Pending';
  // Every video the job holds; videos lists at most 200 of them, from offset on
  total: number;
  // Links before the listed ones, all finished; 0 when absent
  offset?: number;
  channels: QueueChannel[];
  videos: QueueVideo[];
}

export interface QueueSnapshot {
  jobs: QueueJob[];
}
