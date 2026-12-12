const modern = require("glob-modern");

const defaults = { windowsPathsNoEscape: process.platform === "win32" };

function sorted(matches, options) {
  return options.nosort ? matches : matches.sort((a, b) => a.localeCompare(b, "en"));
}

// ASAR uses promisify(glob.glob). Rimraf uses glob(), glob.sync and glob.hasMagic.
function glob(pattern, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  modern.glob(pattern, { ...defaults, ...options }).then(
    (matches) => callback(null, sorted(matches, options)),
    callback,
  );
}

module.exports = Object.assign(glob, {
  glob,
  sync: (pattern, options = {}) => sorted(modern.globSync(pattern, { ...defaults, ...options }), options),
  hasMagic: (pattern, options) => modern.hasMagic(pattern, { ...defaults, ...options }),
});
