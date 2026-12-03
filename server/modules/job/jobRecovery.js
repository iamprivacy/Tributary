// Restart recovery: jobs a restart interrupted are marked Terminated, after
// the videos they had already finished are linked back to them. Tributary: what
// they had not finished is queued again, first in line, and queued jobs stay
// queued (jobRegistry.resolveAction finds their code when they start).

const fs = require('fs');
const fsPromises = fs.promises;
const path = require('path');
const Job = require('../../models/job');
const JobVideoDownload = require('../../models/jobvideodownload');
const videoPersistence = require('../videoPersistence');
const configModule = require('../configModule');
const downloadCleanup = require('../download/downloadCleanup');
const { presentColumns } = require('../videoRemovalState');
const logger = require('../../logger');
const jobRegistry = require('./jobRegistry');
const jobPersistence = require('./jobPersistence');
const jobLifecycle = require('./jobLifecycle');
const videoActivity = require('../download/videoActivity');
const { normalizeUrlToVideoId } = require('../youtubeUrlParser');
const {
  CHANNEL_DOWNLOAD_LABEL, EXTERNAL_REQUEST_JOB_LABEL, isArrBridgeJob, isSpecificUrlDownloadJob,
} = require('../download/jobTypes');

const videoIdOf = (url) => {
  try { return normalizeUrlToVideoId(url).id; } catch { return null; }
};

class JobRecovery {
  /**
   * Recover completed videos from JobVideoDownload tracking table
   * Reads .info.json files and ensures videos are properly saved to DB
   * @param {string} jobId - The job ID to recover videos for
   * @returns {Promise<number>} Number of videos successfully recovered
   */
  async recoverCompletedVideos(jobId) {
    let recoveredCount = 0;

    try {
      const completedDownloads = await JobVideoDownload.findAll({
        where: {
          job_id: jobId,
          status: 'completed'
        }
      });

      if (completedDownloads.length === 0) {
        logger.info({ jobId }, 'No completed videos to recover for job');
        return 0;
      }

      logger.info({ jobId, count: completedDownloads.length }, 'Found completed videos to recover for job');

      let jobInstance = await Job.findOne({ where: { id: jobId } });

      for (const download of completedDownloads) {
        try {
          const youtubeId = download.youtube_id;
          const infoJsonPath = path.join(configModule.getJobsPath(), 'info', `${youtubeId}.info.json`);

          let infoExists = false;
          try {
            await fsPromises.access(infoJsonPath);
            infoExists = true;
          } catch (err) {
            logger.warn({ youtubeId }, 'Info file not found for video, skipping recovery');
            continue;
          }

          if (!infoExists) {
            continue;
          }

          const infoContent = await fsPromises.readFile(infoJsonPath, 'utf-8');
          const info = JSON.parse(infoContent);

          const preferredChannelName = info.uploader || info.channel || info.uploader_id || info.channel_id || 'Unknown Channel';

          const videoData = {
            youtubeId: info.id,
            youTubeChannelName: preferredChannelName,
            youTubeVideoName: info.title,
            duration: info.duration,
            description: info.description,
            originalDate: info.upload_date,
            channel_id: info.channel_id,
            media_type: info.media_type || 'video',
            content_rating: info.content_rating || null,
            age_limit: info.age_limit ?? null,
            normalized_rating: info.normalized_rating || null,
            rating_source: info.rating_source || null,
          };

          // Determine candidate file paths, preferring yt-dlp's recorded actual location
          const candidatePaths = [];
          const pushCandidate = (candidatePath) => {
            if (candidatePath && !candidatePaths.includes(candidatePath)) {
              candidatePaths.push(candidatePath);
            }
          };

          const actualFilePath = info._actual_filepath ? path.normalize(info._actual_filepath) : null;
          pushCandidate(actualFilePath);

          // If post-processing updated the tracking record with an exact path, use it
          if (!actualFilePath && download.file_path && path.extname(download.file_path)) {
            pushCandidate(path.normalize(download.file_path));
          }

          const fallbackBasePath = path.join(
            configModule.directoryPath,
            preferredChannelName,
            `${preferredChannelName} - ${info.title} - ${info.id}`,
            `${preferredChannelName} - ${info.title}  [${info.id}]`
          );

          const fallbackExtensions = ['.mp4', '.webm', '.mkv', '.m4v', '.avi'];
          for (const ext of fallbackExtensions) {
            pushCandidate(`${fallbackBasePath}${ext}`);
          }

          let resolvedPath = null;
          let resolvedStats = null;
          for (const candidate of candidatePaths) {
            try {
              const stats = await fsPromises.stat(candidate);
              resolvedPath = candidate;
              resolvedStats = stats;
              break;
            } catch (err) {
              // Try next candidate
            }
          }

          if (resolvedPath) {
            videoData.filePath = resolvedPath;
            videoData.fileSize = resolvedStats?.size !== undefined ? resolvedStats.size.toString() : null;
            Object.assign(videoData, presentColumns());
          } else {
            // File not found: record the expected location but leave the removal
            // columns alone, so a video deleted in-app while its job ran stays
            // deleted and a new row simply awaits the file check.
            const assumedPath = actualFilePath || `${fallbackBasePath}.mp4`;
            videoData.filePath = assumedPath;
            videoData.fileSize = null;
          }

          // Upsert video into Videos table and ensure JobVideo relationship exists
          // Note: Video and ChannelVideo were already created during normal download processing
          // We just need to ensure the JobVideo relationship exists for this terminated job
          await videoPersistence.upsertVideoForJob(videoData, jobInstance, true);

          recoveredCount++;
          logger.info({ youtubeId, title: info.title }, 'Recovered video');
        } catch (err) {
          logger.error({ err, youtubeId: download.youtube_id }, 'Error recovering video');
        }
      }

      logger.info({ jobId, recoveredCount }, 'Successfully recovered videos for job');
      return recoveredCount;
    } catch (err) {
      logger.error({ err, jobId }, 'Error in recoverCompletedVideos for job');
      return recoveredCount;
    }
  }

  async terminateInProgressJobs() {
    // Change the status of "In Progress" jobs to "Terminated" and recover/cleanup videos
    for (let jobId in jobRegistry.jobs) {
      if (jobRegistry.jobs[jobId].status === 'In Progress') {
        logger.info({ jobId }, 'Recovering job after server restart');

        let recoveredCount = 0;
        let outputMessage = 'Job terminated due to server restart';

        try {
          recoveredCount = await this.recoverCompletedVideos(jobId);

          try {
            await downloadCleanup.cleanupInProgressVideos(jobId);
          } catch (cleanupErr) {
            logger.error({ err: cleanupErr, jobId }, 'Error cleaning up in-progress videos for job');
          }

          if (recoveredCount > 0) {
            outputMessage = `${recoveredCount} video${recoveredCount === 1 ? '' : 's'} completed (recovered after server restart)`;
          }

          try {
            const deletedCount = await JobVideoDownload.destroy({
              where: { job_id: jobId }
            });
            if (deletedCount > 0) {
              logger.info({ jobId, deletedCount }, 'Cleaned up JobVideoDownload tracking entries for job');
            }
          } catch (deleteErr) {
            logger.error({ err: deleteErr, jobId }, 'Error deleting JobVideoDownload entries for job');
          }
        } catch (err) {
          logger.error({ err, jobId }, 'Error during recovery for job');
          outputMessage = `Job terminated with errors: ${err.message}`;
        }

        // Reload job videos from database into the in-memory structure, so
        // Download History shows the correct count
        try {
          const videos = await jobPersistence.loadJobVideos(jobId);

          if (!jobRegistry.jobs[jobId].data) {
            jobRegistry.jobs[jobId].data = {};
          }
          jobRegistry.jobs[jobId].data.videos = videos;

          logger.info({ jobId, videoCount: videos.length }, 'Loaded videos into in-memory structure for job');
        } catch (loadErr) {
          logger.error({ err: loadErr, jobId }, 'Error loading videos into memory for job');
        }

        try {
          if (await this.requeueInterrupted(jobRegistry.jobs[jobId])) {
            outputMessage += '; the rest was queued again';
          }
        } catch (err) {
          logger.error({ err, jobId }, 'Could not queue the rest of an interrupted job again');
        }

        jobRegistry.jobs[jobId].status = 'Terminated';
        jobRegistry.jobs[jobId].output = outputMessage;

        try {
          await Job.update(
            {
              status: 'Terminated',
              output: outputMessage
            },
            { where: { id: jobId } }
          );
          logger.info({ jobId, outputMessage }, 'Job marked as Terminated');
        } catch (err) {
          logger.error({ err, jobId }, 'Failed to update job in database');
        }
      }
    }

    // Queued jobs wait again, and their videos show as queued
    for (const job of Object.values(jobRegistry.jobs)) {
      if (job.status === 'Pending' && isSpecificUrlDownloadJob(job.jobType) && Array.isArray(job.data?.urls)) {
        videoActivity.restore(job.id, job.data.urls);
      }
    }
  }

  /**
   * Queue again, first in line, what a restart interrupted: the links a URL-list
   * job had not finished, or the channel sweep. Downloads owned by the
   * Sonarr/Radarr bridge or the External API are left to their own retries,
   * which already follow a job a restart ended.
   * @param {Object} job - the interrupted job, its finished videos in data.videos
   * @returns {Promise<string|null>} the new job's id, or null when nothing was queued
   */
  async requeueInterrupted(job) {
    const type = job.jobType || '';
    const { videos = [], runId, id, ...data } = job.data || {}; // eslint-disable-line no-unused-vars
    if (isArrBridgeJob(type) || type === EXTERNAL_REQUEST_JOB_LABEL || data.externalRequest === true) return null;
    let jobType = type;
    if (isSpecificUrlDownloadJob(type)) {
      // Non-YouTube links have no id the parser can read: match those by their page link
      const done = new Set(videos.flatMap((video) => [video.youtubeId, video.video_url]).filter(Boolean));
      data.urls = (data.urls || []).filter((url) => !done.has(url) && !done.has(videoIdOf(url)));
      if (data.urls.length === 0) return null;
    } else if (type.includes(CHANNEL_DOWNLOAD_LABEL)) {
      // A channel sweep runs whole again; it skips what it already has
      const queued = Object.values(jobRegistry.jobs)
        .some((other) => other.status === 'Pending' && (other.jobType || '').includes(CHANNEL_DOWNLOAD_LABEL));
      if (queued) return null;
      jobType = CHANNEL_DOWNLOAD_LABEL;
    } else {
      return null;
    }
    const newId = await jobLifecycle.addJob({ jobType, status: 'Pending', output: '', data });
    if (newId) {
      jobRegistry.moveToFront(newId);
      logger.info({ jobId: job.id, newJobId: newId }, 'Queued the rest of a job a restart interrupted');
    }
    return newId;
  }
}

module.exports = new JobRecovery();
