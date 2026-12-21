# Private benchmark archives

SpecMark can archive redacted benchmark records to a private S3-compatible object store. Archiving is disabled unless `SPECMARK_ARCHIVE_ENABLED` is `1` or `true`.

Set these server-only variables when enabled.

- `SPECMARK_ARCHIVE_BUCKET`
- `SPECMARK_ARCHIVE_ENDPOINT`
- `SPECMARK_ARCHIVE_ACCESS_KEY_ID`
- `SPECMARK_ARCHIVE_SECRET_ACCESS_KEY`
- `SPECMARK_ARCHIVE_REGION` is optional and defaults to `us-east-1`
- `SPECMARK_ARCHIVE_FORCE_PATH_STYLE=1` is optional for compatible stores that require path-style requests

Production requires `SPECMARK_ARCHIVE_ENDPOINT` to use HTTPS. SpecMark rejects endpoint credentials, query strings and fragments, and does not follow region redirects. Local development and offline fixtures may use an HTTP endpoint with a custom `ARCHIVE_TRANSPORT`.

Use a private bucket and grant the service permission to put objects and read their metadata. Each object uses a conditional write. If the key already exists, SpecMark checks the stored checksum and size before it accepts the object.

After the database records a terminal run, SpecMark publishes `<runId>/events.ndjson.gz` and `<runId>/metadata.json`. It publishes `<runId>/manifest.json` once both objects are durable. The manifest records their keys, byte counts and SHA-256 checksums. The database remains authoritative for run outcomes and subsequent reviews.

The archive uses the journal redactor and removes additional sensitive fields. It checks output and reasoning text per lane across interleaved events. If redaction changes a stream, the first event holds its cleaned text and the later events keep their positions with empty text.

Run details report `archive.status` as `pending`, `failed` or `published`. Upload failures leave the benchmark result available and record a generic failure in the database. From trusted server code, call `await app.runner.retryArchive(runId)` to publish a pending or failed archive. The retry reads the saved run and reuses the same keys. It does not call the model gateway.
