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

The `ajilab-cloud-backup` service copies the dumps somewhere else with [rclone](https://rclone.org/) (Google Drive, S3, Cloudflare R2, Backblaze B2, SFTP, …). It's off by default: turn it on with `COMPOSE_PROFILES=offsite` in `.env` (leave it off on a box that copies backups off-site some other way, such as one shared service for every app). Once it's set up, every hour it:

- mirrors the last 30 days to `<remote>/daily` (a dump deleted here is deleted there too; on Google Drive it goes to the trash first)
- keeps the first dump of each month in `<remote>/monthly`, which is never pruned

### Google Drive

rclone's shared Google client is being retired, so make your own (free, once):

1. In [Google Cloud Console](https://console.cloud.google.com), create a project and enable the **Google Drive API**.
2. In **Google Auth Platform**: audience **External**; add the scope `https://www.googleapis.com/auth/drive.file`; on **Branding**, an app name, support email, home page and privacy policy URL on a domain you own (also listed under authorized domains). Then **Audience → Publish app**. Leave it in Testing and Google expires the sign-in after 7 days. With only `drive.file` and no logo, publishing needs no review.
3. **Clients → Create client → Desktop app**, and note the client ID and secret.

Sign in once on any machine with a browser and rclone installed. `drive.file` lets rclone see only the files and folders it created (so let rclone create the folders; one made by hand in Drive is invisible to it, and you'd get a second folder with the same name):

```bash
BLOB=$(printf '{"client_id":"<id>","client_secret":"<secret>","scope":"drive.file"}' | base64 -w0 | tr '+/' '-_' | tr -d '=')
rclone authorize drive "$BLOB" > drive-token.txt
```

The second line of `drive-token.txt` is base64 JSON whose `token` field is the token. On the server, next to `docker-compose.yml` (the `rclone/` folder may be owned by root if the container has already started):

```bash
mkdir -p rclone
RCLONE_CONFIG=rclone/rclone.conf rclone config create gdrive drive scope=drive.file \
  client_id=<id> client_secret=<secret> token='<token JSON>' --non-interactive
printf 'COMPOSE_PROFILES=offsite\nRCLONE_REMOTE=gdrive:home-server-backups/ajilab\n' >> .env
docker compose up -d ajilab-cloud-backup
docker compose logs -f ajilab-cloud-backup
```

Another service backing up to the same Drive can reuse this `rclone.conf` with its own subfolder (`gdrive:home-server-backups/<name>`). `rclone/` is a folder, not a single file, so rclone can save refreshed tokens; it's ignored by git and Docker. Delete `drive-token.txt` afterwards.

### Other providers

Run `rclone config` to make a remote, put the config at `./rclone/rclone.conf`, set `COMPOSE_PROFILES=offsite` and `RCLONE_REMOTE` in `.env` (for example `r2:my-bucket/ajilab`), and run `docker compose up -d ajilab-cloud-backup`.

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
