const logger = require('../../logger');

// A purge must not rewrite complete.list while yt-dlp is using it or while
// finalization still relies on the archive's starting line count.
class ArchiveAccess {
  constructor() {
    this.downloads = 0;
    this.purgeFinished = null;
  }

  // Tributary: prepare (optional) may rewrite the archive; it runs under the
  // purge lock, only when no other download is using the file.
  async withDownload(run, prepare = null) {
    while (this.purgeFinished) await this.purgeFinished;
    if (prepare && this.downloads === 0) {
      const release = this.acquirePurge();
      try {
        await prepare();
      } catch (err) {
        logger.error({ err }, 'Archive preparation before a download failed');
      } finally {
        release();
      }
    }
    this.downloads += 1;
    try {
      return await run();
    } finally {
      this.downloads -= 1;
    }
  }

  // Whether a purge that removes archive entries would be refused right now.
  isDownloading() {
    return this.downloads > 0;
  }

  // Claim synchronously, before the purge's first await. New downloads wait
  // for release; a purge requested during a download is refused immediately.
  acquirePurge() {
    if (this.downloads > 0 || this.purgeFinished) {
      const error = new Error('Wait for active downloads to finish before emptying trash with archive removal.');
      error.code = 'ARCHIVE_BUSY';
      throw error;
    }
    let finish;
    this.purgeFinished = new Promise((resolve) => { finish = resolve; });
    return () => {
      this.purgeFinished = null;
      finish();
    };
  }
}

module.exports = new ArchiveAccess();
module.exports.ArchiveAccess = ArchiveAccess;
