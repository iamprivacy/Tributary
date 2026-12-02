// The "Plex TV show" file naming mode. An absent key means Youtarr's own
// naming; config.example.json carries the Tributary default.
function isPlexShowMode(config) {
  return Boolean(config) && config.fileNamingMode === 'plexShow';
}

/** fileName with oldStem (or the "._" copy of it) swapped for newStem; any other name unchanged. */
function renameWithStem(fileName, oldStem, newStem) {
  if (fileName.startsWith(oldStem)) return newStem + fileName.slice(oldStem.length);
  if (fileName.startsWith(`._${oldStem}`)) return `._${newStem}${fileName.slice(oldStem.length + 2)}`;
  return fileName;
}

module.exports = { isPlexShowMode, renameWithStem };
