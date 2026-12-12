# Desktop packaging glob compatibility

Electron's ASAR packager and the legacy rimraf dependency expect glob's callback API.
This adapter passes those calls to the maintained glob package and preserves the synchronous matcher used by rimraf.
The npm alias keeps the glob 7 override scoped to its original consumers.

Regenerate the archive from the repository root with `npm pack ./vendor/glob-compat --pack-destination vendor`, then update the lockfile.
