# node-gyp archive compatibility

Both locked node-gyp releases use the tar 7 extraction interface.
This build dependency forwards their extraction calls to upstream tar 8. The
`tar` dev dependency supplies the npm alias used by the version-scoped override
and lets npm regenerate the lockfile from the manifests. The adapter's
`tar-upstream` alias keeps its own registry dependency outside the override.
Both it and cacache resolve the official tar package from the registry.

Remove this directory, its packaging test, the dev dependency and the
node-gyp override when both dependency paths use a patched archive reader
directly. Remove the separate cacache override when its dependency path can
resolve a patched release without it.
