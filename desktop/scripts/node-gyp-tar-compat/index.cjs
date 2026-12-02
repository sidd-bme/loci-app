const { extract: extractArchive } = require("tar-upstream");

function extract(options) {
  if (options.file !== undefined) return extractArchive(options);

  return async (source) => {
    const chunks = source[Symbol.asyncIterator]();
    let pendingChunk;
    // tar can finish parsing before the stream ends. Leave the iterator open
    // and read to EOF so node-gyp hashes the entire download.
    const input = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            pendingChunk = chunks.next();
            return pendingChunk;
          },
        };
      },
    };
    await extractArchive({ ...options, input });
    await pendingChunk;
    while (!(await chunks.next()).done) {
      // Remaining padding has already passed through node-gyp's hash stream.
    }
  };
}

module.exports = { extract };
