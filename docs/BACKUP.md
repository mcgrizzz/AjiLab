# Backup & restore

All data lives in a single Postgres database — recipes, versions, cook logs, images. One `pg_dump` covers everything.

---

## Automatic nightly backups

The `backup` service in `docker-compose.yml` runs automatically alongside the app. It:

- Dumps the database at **02:00 local time** every night
- Writes to `./backups/ajilab-<timestamp>.dump` (compressed Postgres custom format)
- Keeps a `./backups/latest.dump` symlink pointing at the newest file
- Takes a snapshot immediately on container start, so a fresh install has a backup within minutes
- Prunes dumps older than `BACKUP_RETENTION_DAYS` (default 30 days)

Override retention in `.env`:
```env
BACKUP_RETENTION_DAYS=90
```

---

## Cloud / off-site backup

The `ajilab-cloud-backup` service copies the dumps somewhere else with [rclone](https://rclone.org/) (Google Drive, S3, Cloudflare R2, Backblaze B2, SFTP, …). It idles until it's set up. Once it is, every hour it:

- mirrors the last 30 days to `<remote>/daily` (a dump deleted here is deleted there too; on Google Drive it goes to the trash first)
- keeps the first dump of each month in `<remote>/monthly`, which is never pruned

### Google Drive

Sign in once on any machine with a browser and rclone installed. The `drive.file` scope lets rclone see only the files it creates, not the rest of the Drive:

```bash
rclone authorize drive eyJzY29wZSI6ImRyaXZlLmZpbGUifQ > drive-token.json   # base64 of {"scope":"drive.file"}
```

Then build the config from the token, next to `docker-compose.yml` on the server:

```bash
mkdir -p rclone
RCLONE_CONFIG=rclone/rclone.conf rclone config create gdrive drive scope=drive.file token="$(cat drive-token.json)" --non-interactive
echo 'RCLONE_REMOTE=gdrive:AjiLab backups' >> .env
docker compose up -d ajilab-cloud-backup
docker compose logs -f ajilab-cloud-backup
```

`rclone/` is a folder, not a single file, so rclone can save refreshed tokens; it's ignored by git and Docker. Delete `drive-token.json` afterwards.

### Other providers

Run `rclone config` to make a remote, put the config at `./rclone/rclone.conf`, set `RCLONE_REMOTE` in `.env` (for example `r2:my-bucket/ajilab`), and run `docker compose up -d ajilab-cloud-backup`.

---

## Manual backup

```bash
docker compose exec -T ajilab-db pg_dump -U ajilab -Fc ajilab > my-backup.dump
```

---

## Restore

**Via the restore script (recommended):**

```bash
# Stop the app first so no writes happen mid-restore
docker compose stop ajilab

npm run restore -- ./backups/latest.dump

docker compose start ajilab
```

`scripts/restore.ts` verifies the file is a valid Postgres dump, wipes the schema, and streams it into the running `db` container.

**Manual restore:**

```bash
docker compose exec -T ajilab-db pg_restore \
  -U ajilab -d ajilab \
  --clean --if-exists --no-owner --no-acl \
  < backup.dump
docker compose restart ajilab
```

**Sanity check after restore:**

```bash
docker compose exec ajilab-db psql -U ajilab -d ajilab -c "
  SELECT 'recipes'   AS t, COUNT(*) FROM recipes
  UNION ALL
  SELECT 'entries',  COUNT(*) FROM entries
  UNION ALL
  SELECT 'images',   COUNT(*) FROM images
  UNION ALL
  SELECT 'cook_logs', COUNT(*) FROM cook_logs;
"
```

---

## Disaster recovery (volume lost)

```bash
# Start just the DB
docker compose up -d ajilab-db

# Wait for it to be ready
docker compose exec ajilab-db pg_isready -U ajilab

# Restore from your most recent backup
npm run restore -- ./backups/latest.dump

# Start the app
docker compose up -d ajilab
```

---

## Point-in-time recovery

The nightly dump model gives you at most 24h data loss. For continuous recovery, replace the `backup` sidecar with [`pgBackRest`](https://pgbackrest.org/) or [`wal-g`](https://github.com/wal-g/wal-g), which archive WAL segments to object storage and enable replay to any point in time.
