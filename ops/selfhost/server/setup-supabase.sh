#!/usr/bin/env bash
#
# Stand up self-hosted Supabase for crawlproof.com on dev2.
# Run as root ON THE APP SERVER. Idempotent: a second run keeps the generated
# secrets, certificate and data, and only rewrites the crawlproof overlay
# (tuning, pg_hba, compose override) before restarting the stack.
#
# Adapted from profullstack/niche-db ops/selfhost-supabase. Two deliberate
# differences, both because crawlproof is a Supabase *application* and nichedb
# was only ever a Postgres box:
#
#   1. No lock_down_public. crawlproof talks to PostgREST with the anon and
#      authenticated roles and guards its rows with RLS, so revoking those
#      grants would take the whole app offline.
#   2. No Caddy. dev2 already terminates TLS with nginx + certbot for every
#      other vhost, so the gateway is published on loopback and nginx proxies
#      to it. Running Caddy here would fight nginx for :80 and :443.
#
# What it does:
#   1. System: base packages, Docker log rotation, ufw (ssh + 80/443 + Postgres),
#      and a cron disk alarm — every database here shares one Postgres, so a
#      full disk stops writes for all of them
#   2. Supabase: official setup.sh at a pinned self-hosted release tag
#   3. .env: public URLs, SMTP, compose overrides
#   4. Postgres: self-signed TLS cert, pg_hba that only lets `postgres` in from
#      outside and only over TLS, tuning sized from this box's RAM and CPUs
#   5. Start the stack and create the extensions crawlproof's schema needs
#   6. Write crawlproof-connection.env (0600) with the app's keys
#
# Knobs (environment variables):
#   SUPABASE_REF   self-hosted/v0.8.2   pinned release of supabase/docker
#   INSTALL_ROOT   /home/anthony/www/crawlproof.com
#   PROJECT        supabase             project directory name
#   DB_DOMAIN      db.crawlproof.com    Postgres host name (cert SAN)
#   STUDIO_DOMAIN  supabase.crawlproof.com
#   SITE_URL       https://crawlproof.com
#   DB_PORT        5432                 public Postgres port on the host
#   KONG_HTTP_PORT 8000                 published on loopback only
#   SMTP_*                              GoTrue outbound mail (Resend)
#   SKIP_SYSTEM    0                    1 = no apt/ufw/docker
#   PG_SHARED_BUFFERS_CAP_MB 8192       ceiling on shared_buffers (box is shared)
#   TENANTS_CONF   ./tenants.conf       per-tenant limits, next to this script
#   TENANTS_FORCE  0                    1 = apply a connection limit even when a
#                                       tenant is already near it
#
# Usage:
#   setup-supabase.sh                 full, idempotent setup
#   setup-supabase.sh --tuning-only   rewrite crawlproof.conf; restart the db
#                                     only if it changed
#   setup-supabase.sh --tenants-only  apply tenants.conf (connection limits and
#                                     timeouts); no restart, new sessions only
#   setup-supabase.sh --print-tenants-sql DB...
#                                     print the SQL --tenants-only would run for
#                                     these databases; needs no root, no docker
#
set -euo pipefail

SUPABASE_REF=${SUPABASE_REF:-self-hosted/v0.8.2}
INSTALL_ROOT=${INSTALL_ROOT:-/home/anthony/www/crawlproof.com}
PROJECT=${PROJECT:-supabase}
DB_DOMAIN=${DB_DOMAIN:-db.crawlproof.com}
STUDIO_DOMAIN=${STUDIO_DOMAIN:-supabase.crawlproof.com}
SITE_URL=${SITE_URL:-https://crawlproof.com}
DB_PORT=${DB_PORT:-5432}
KONG_HTTP_PORT=${KONG_HTTP_PORT:-8000}
SMTP_HOST=${SMTP_HOST:-smtp.resend.com}
SMTP_PORT=${SMTP_PORT:-465}
SMTP_USER=${SMTP_USER:-resend}
SMTP_PASS=${SMTP_PASS:-}
SMTP_SENDER_NAME=${SMTP_SENDER_NAME:-CrawlProof}
SMTP_ADMIN_EMAIL=${SMTP_ADMIN_EMAIL:-support@crawlproof.com}
# Fixed subnet for the compose network, so pg_hba can tell the gateway (where
# Docker's userland proxy makes outside clients appear) from real services.
DOCKER_SUBNET=${DOCKER_SUBNET:-172.31.251.0/24}
DOCKER_GATEWAY=${DOCKER_GATEWAY:-172.31.251.1}
SKIP_SYSTEM=${SKIP_SYSTEM:-0}
TENANTS_CONF=${TENANTS_CONF:-$(dirname "${BASH_SOURCE[0]}")/tenants.conf}
TENANTS_FORCE=${TENANTS_FORCE:-0}

DIR="$INSTALL_ROOT/$PROJECT"
PG_UID=100 # postgres inside supabase/postgres:17.6.1.x
PG_GID=101

log() { printf '\n===> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[ "${1:-}" = --print-tenants-sql ] || [ "$SKIP_SYSTEM" = 1 ] || [ "$(id -u)" = 0 ] ||
  die "run as root (or SKIP_SYSTEM=1 for a rehearsal)"

backup() { # never overwrite without a numbered copy beside the original
  local f=$1 n=1 dir name base ext
  [ -e "$f" ] || return 0
  dir=$(dirname "$f")
  name=$(basename "$f")
  if [[ "${name#.}" == *.* ]]; then base=${name%.*} ext=".${name##*.}"; else base=$name ext=""; fi
  while [ -e "$dir/$base.bak-$(printf %03d $n)$ext" ]; do n=$((n + 1)); done
  cp -a "$f" "$dir/$base.bak-$(printf %03d $n)$ext"
}

ssh_ports() {
  ss -ltnpH 2>/dev/null | awk '/"sshd"/ {n=split($4,a,":"); print a[n]}' | sort -u
}

# ---------------------------------------------------------------- 1. system
system_setup() {
  log "Base packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -qq -y curl ca-certificates openssl jq ufw >/dev/null

  log "Docker log rotation"
  mkdir -p /etc/docker
  if [ ! -s /etc/docker/daemon.json ]; then
    printf '{\n  "log-driver": "json-file",\n  "log-opts": { "max-size": "50m", "max-file": "3" }\n}\n' > /etc/docker/daemon.json
    systemctl reload docker 2>/dev/null || true
  elif ! grep -q max-size /etc/docker/daemon.json; then
    warn "/etc/docker/daemon.json exists without log rotation; left untouched"
  fi

  log "Firewall"
  local p ports
  ports=$(ssh_ports)
  [ -n "$ports" ] || ports=22
  for p in $ports; do ufw allow "$p/tcp" >/dev/null; done
  ufw allow "$DB_PORT/tcp" >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
  # Docker publishes ports through its own iptables chains, ahead of ufw, so
  # the rules above document intent; the real gate for 5432 is pg_hba + TLS.
  ufw status | sed 's/^/    /'

  install_disk_alarm
}

# A box running more than one property on one Postgres has disk as a SHARED
# failure mode: a full filesystem stops writes for every database on it, so
# one property's import takes the other's site down too.
#
# Installed as a cron job the box runs itself. The first version of this lived
# inside an agent session's monitor, died with that session, and ~100 GB of
# overnight growth went unnoticed. Monitoring that is not on the box is not
# monitoring.
#
# The rate check is the part that earns its keep. During nichedb's catalogue
# import dev2 grew 149 -> 247 GB in four hours (~22 GB/h); a percentage
# threshold would not have moved in time. Anything that would fill the disk
# within 48h is critical regardless of how full it currently is.
#
# Cautionary note baked in below: nichedb's "6 GB/day" was measured on Railway
# with a throttled disk. On NVMe the same importers ran ~40x faster. Growth
# figures do not transfer between hosts.
install_disk_alarm() {
  log "Disk alarm (cron, every 15 min)"
  local dest=/usr/local/bin/dev2-disk-alarm.sh
  backup "$dest"
  cat > "$dest" <<'ALARM'
#!/usr/bin/env bash
# Disk alarm. Warns early, and keeps a growth record in the log that is the
# right place to read a real steady-state rate off, rather than sampling by
# hand. Writes to syslog; mails root if a mailer exists.
set -uo pipefail

WARN=${WARN:-70}
CRIT=${CRIT:-85}
LOG=/var/log/dev2-disk.log
STATE=/var/lib/dev2-disk-alarm.state

pct=$(df --output=pcent / | tail -1 | tr -dc 0-9)
used_kb=$(df --output=used / | tail -1 | tr -dc 0-9)
now=$(date -u +%s)
stamp=$(date -u '+%F %T')

# A rate is only meaningful over a reasonable interval. Two samples seconds
# apart — a manual run right after a cron run, say — produce numbers like
# "166 GB/h" from ordinary write jitter, which pollutes the growth record and
# can fire a spurious CRITICAL. Ignore anything under MIN_INTERVAL, and do not
# overwrite the baseline either, so the next cron sample still measures from a
# sensible point.
MIN_INTERVAL=${MIN_INTERVAL:-300}
rate=""
fresh_baseline=1
if [ -f "$STATE" ]; then
  read -r prev_ts prev_kb < "$STATE" 2>/dev/null || true
  if [ -n "${prev_ts:-}" ]; then
    elapsed=$((now - prev_ts))
    if [ "$elapsed" -ge "$MIN_INTERVAL" ]; then
      rate=$(( (used_kb - prev_kb) * 3600 / elapsed / 1048576 ))
    else
      fresh_baseline=0
    fi
  fi
fi
[ "$fresh_baseline" = 1 ] && echo "$now $used_kb" > "$STATE"

echo "$stamp used=${pct}% ($(df -h --output=used / | tail -1 | tr -d ' ')) rate=${rate:-?}GB/h" >> "$LOG"
tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"

# What is eating the disk? The first alarm this fired was a 57 GB/h spike that
# turned out to be 38 GB of docker build cache from an image build, not the
# databases at all — and working that out cost a round trip. So the alarm
# attributes its own finding: reclaimable docker space and the biggest
# databases, inline.
whodunnit() {
  local out=""
  if command -v docker >/dev/null 2>&1; then
    # --format, not positional awk: "Build Cache" is two whitespace-separated
    # fields in the default table, which shifts every column and silently
    # reports counts where you expected sizes.
    while IFS='|' read -r type size recl; do
      [ -n "$type" ] && out+="docker: ${type} ${size} (${recl} reclaimable)
"
    done < <(docker system df --format '{{.Type}}|{{.Size}}|{{.Reclaimable}}' 2>/dev/null)
  fi
  # Sizes straight from the running cluster, largest first.
  if docker exec -i supabase-db psql -U postgres -h localhost -d postgres -X -At \
       -c "select string_agg(datname || ' ' || pg_size_pretty(pg_database_size(datname)), ', ' order by pg_database_size(datname) desc) from pg_database where not datistemplate" >/tmp/.dbsz 2>/dev/null; then
    out+="databases: $(cat /tmp/.dbsz)
"
    rm -f /tmp/.dbsz
  fi
  printf '%s' "$out"
}

notify() {
  logger -t dev2-disk -p daemon.warning "$1: $2"
  command -v mail >/dev/null 2>&1 && printf '%s\n\nWhat is using it:\n%s\nRecent history:\n%s\n' \
    "$2" "$(whodunnit)" "$(tail -12 "$LOG")" | mail -s "dev2 disk $1: ${pct}% used" root 2>/dev/null || true
  # Attribution also goes to syslog, so it is there even with no mailer.
  whodunnit | while IFS= read -r l; do [ -n "$l" ] && logger -t dev2-disk -p daemon.warning "  $l"; done
}

if [ "$pct" -ge "$CRIT" ]; then
  notify CRITICAL "root is ${pct}% full (${rate:-?} GB/h). One Postgres serves every database here — a full disk stops writes for all of them."
elif [ "$pct" -ge "$WARN" ]; then
  notify WARNING "root is ${pct}% full (${rate:-?} GB/h). Check whether the VG still has free extents; if not, growing means adding a disk."
fi

# Independent of thresholds: a burst fills a disk long before a percentage
# threshold reacts to it.
if [ -n "$rate" ] && [ "$rate" -gt 0 ]; then
  avail_gb=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
  hours=$(( avail_gb / rate ))
  [ "$hours" -lt 48 ] && notify CRITICAL "will fill in ~${hours}h at ${rate} GB/h (${avail_gb} GB free)."
fi
ALARM
  chmod 755 "$dest"

  cat > /etc/cron.d/dev2-disk-alarm <<CRON
# Disk alarm — every database on this box shares one Postgres, so a full disk
# stops writes for all of them. Warns at 70%, critical at 85%, and separately
# whenever the observed rate would fill the disk inside 48 hours.
*/15 * * * * root $dest
CRON
  chmod 644 /etc/cron.d/dev2-disk-alarm

  # Seed the baseline so the first cron run already reports a rate.
  "$dest" || true
  echo "    installed $dest (every 15 min); growth record: /var/log/dev2-disk.log"

  install_builder_prune
  install_pg_backup
}

# Backups for every database in the cluster.
#
# There were none until 2026-09-25, and by then crawlproof's Supabase cloud
# project had been deleted — so the live database was the only copy of its
# data anywhere.
#
# Two modes, because "every database every four hours" is the right instinct
# but not literally affordable. nichedb is 169 GB (15 GB compressed, ~17 min)
# and rssamplifier is comparable; six full dumps a day of those would outgrow
# the disk. The frequent job therefore excludes the bulk catalogue tables,
# which are re-importable from public sources, and the daily job takes the
# complete copies. Both roll on 7 days.
#
# The exclusions were agreed with the session that owns those databases. Note
# `sources` in nichedb is deliberately NOT excluded: it carries the adapter
# config and the import cursors, which is what makes re-running an importer
# cheap rather than a restart from zero.
install_pg_backup() {
  log "Database backups (frequent every 4h, full daily, 7-day retention)"
  local dest=/usr/local/bin/dev2-pg-backup.sh
  backup "$dest"
  {
    echo '#!/usr/bin/env bash'
    cat <<'PGBACKUP'
#
# Backups for the self-hosted cluster on dev2.
#
#   dev2-pg-backup.sh frequent   every 4 hours (cron)
#   dev2-pg-backup.sh full       once a day (cron)
#
# WHY TWO MODES. "Back up every database every four hours" is the right
# instinct but not literally affordable: nichedb is ~165 GB and rssamplifier
# will be ~40-50 GB, and six full dumps a day of those would outgrow the disk
# in days. The split keeps the 4-hour recovery point for everything that
# cannot be re-derived, and takes the bulk catalogues once a day.
#
# The excluded tables are all re-importable from public sources. Critically,
# `sources` in nichedb is NOT excluded: it holds the adapter config and the
# import cursors, which is what makes re-running an importer cheap rather than
# a restart from zero. Scoping agreed with the session that owns those
# databases; do not widen the exclusions without asking it.
#
# RETENTION is 7 days for both classes. That is cheap for the frequent dumps
# (~700 MB a run) and expensive for the daily fulls, because seven copies of
# the bulk databases is hundreds of GB. The script therefore warns when the
# backup directory passes BACKUP_WARN_GB, rather than letting backups cause
# the disk outage they exist to protect against.
#
# Every dump is checked with `pg_restore --list` before it counts as good. A
# pg_dump can exit 0 and still be truncated if the disk fills, and a backup
# that cannot be read is worse than none because it buys false confidence.
set -uo pipefail

MODE=${1:-frequent}
OUT=${OUT:-/var/backups/postgres}
LOG=${LOG:-/var/log/dev2-pg-backup.log}
# Both classes roll on age, not count: "7 days of history" should mean the
# same thing whichever dump you reach for.
KEEP_FREQUENT_DAYS=${KEEP_FREQUENT_DAYS:-7}
KEEP_FULL_DAYS=${KEEP_FULL_DAYS:-7}
# Backups that quietly eat the disk would cause the outage they exist to
# prevent. Flag it well before the disk alarm would.
BACKUP_WARN_GB=${BACKUP_WARN_GB:-450}
# A database with no policy that is bigger than this gets flagged rather than
# silently dumped in full every four hours.
UNPOLICIED_WARN_GB=${UNPOLICIED_WARN_GB:-5}

mkdir -p "$OUT"
stamp=$(date -u +%Y%m%d-%H%M%S)
say() { echo "$(date -u '+%F %T') [$MODE] $*" >> "$LOG"; }
alert() { logger -t dev2-pg-backup -p daemon.err "$*"; say "ALERT $*"; }

psql_q() { docker exec -i supabase-db psql -U postgres -h localhost -d postgres -X -At -c "$1" 2>/dev/null; }

# Tables excluded from the FREQUENT dump of each database. Everything here is
# re-derivable from public dumps or re-crawlable; everything not here is not.
exclusions_for() {
  case "$1" in
    nichedb)      echo "public.items" ;;
    rssamplifier) echo "public.feed_items public.item_extracts public.feed_keywords" ;;
    *)            echo "" ;;
  esac
}

# Databases big enough that a full copy belongs in the daily job, not the
# 4-hourly one.
is_bulk() { [ -n "$(exclusions_for "$1")" ]; }

dbs=$(psql_q "select datname from pg_database where not datistemplate and datallowconn order by datname")
[ -n "$dbs" ] || { alert "cannot list databases — postgres unreachable"; exit 1; }

rc=0
for db in $dbs; do
  size_gb=$(psql_q "select (pg_database_size('$db')/1024/1024/1024)::int")
  excl=$(exclusions_for "$db")

  if [ "$MODE" = full ]; then
    # The daily job only exists to capture the bulk tables the frequent job
    # skips. Databases with no exclusions are already complete every 4 hours.
    is_bulk "$db" || continue
    f="$OUT/${db}-full-${stamp}.dump"
    args=()
  else
    f="$OUT/${db}-${stamp}.dump"
    args=()
    for t in $excl; do args+=(--exclude-table="$t"); done
    # An unknown database that is large would quietly cost a full dump six
    # times a day. Back it up, but say so.
    if [ -z "$excl" ] && [ "${size_gb:-0}" -ge "$UNPOLICIED_WARN_GB" ]; then
      alert "$db is ${size_gb}GB with no exclusion policy — it is being dumped in full every 4h; add a policy to exclusions_for()"
    fi
  fi

  if docker exec -i supabase-db pg_dump -U postgres -h localhost -Fc "${args[@]}" -d "$db" > "$f" 2>>"$LOG"; then
    sz=$(du -h "$f" | cut -f1)
    if docker exec -i supabase-db pg_restore --list < "$f" >/dev/null 2>&1; then
      say "ok   $db $sz${excl:+ (excluding:$excl)}"
    else
      alert "$db dump is unreadable by pg_restore"
      rc=1
    fi
  else
    alert "pg_dump failed for $db"
    rm -f "$f"
    rc=1
  fi
done

# Retention: both classes roll on age, 7 days each by default.
find "$OUT" -name '*-[0-9]*.dump' ! -name '*-full-*' -mtime +"$KEEP_FREQUENT_DAYS" -delete 2>/dev/null

# Fulls also roll on age, but never delete the newest one for a database. If
# the daily job were broken for a fortnight, pure age-based expiry would
# cheerfully leave that database with no complete backup at all — exactly when
# you most need one.
for db in $dbs; do
  newest=$(ls -1t "$OUT/${db}-full-"*.dump 2>/dev/null | head -1)
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    [ "$old" = "$newest" ] && continue
    rm -f "$old"
  done < <(find "$OUT" -name "${db}-full-*.dump" -mtime +"$KEEP_FULL_DAYS" 2>/dev/null)
done

total=$(du -sh "$OUT" 2>/dev/null | cut -f1)
total_gb=$(du -s --block-size=1G "$OUT" 2>/dev/null | cut -f1)
avail=$(df -h --output=avail / | tail -1 | tr -d ' ')
say "retained $(ls -1 "$OUT"/*.dump 2>/dev/null | wc -l) dumps, $total total, $avail free on /"
if [ "${total_gb:-0}" -ge "$BACKUP_WARN_GB" ]; then
  alert "backups are using ${total_gb}GB (warn at ${BACKUP_WARN_GB}GB). Seven days of full dumps of the bulk databases is the likely cause — shorten KEEP_FULL_DAYS or move them off-box."
fi

# Backups are useless if they are all on the machine that fails. Say so every
# run so it is never quietly forgotten.
say "NOTE same-box only — does not survive losing dev2; off-box copy still missing"
exit $rc
PGBACKUP
  } > "$dest"
  chmod 755 "$dest"

  cat > /etc/cron.d/dev2-pg-backup <<'CRON'
# frequent: everything that cannot be re-derived, ~800 MB and under a minute.
# full: the complete copies including the bulk tables, kept 7 days.
# 05:20 sits after the 04:17 build-cache prune so they never overlap.
0 */4 * * * root /usr/local/bin/dev2-pg-backup.sh frequent
20 5 * * *  root /usr/local/bin/dev2-pg-backup.sh full
CRON
  chmod 644 /etc/cron.d/dev2-pg-backup
  echo "    installed $dest; log: /var/log/dev2-pg-backup.log"
  echo "    NOTE these live on this box; ops/selfhost/server/pull-backups.sh copies them off it"
}

# Docker build cache is the biggest non-database consumer on a box that builds
# its own images, and this one does: deploy-app.sh builds here so NEXT_PUBLIC_*
# never leave the box, and other properties build here too. In one day that
# cache went 0 -> 38 GB, was pruned, and was back to 11.5 GB within hours,
# twice firing a disk alarm that had nothing to do with the databases.
#
# `until=168h` is the conservative part: only cache older than a week is
# discarded, so nothing a current or recent build would reuse is touched.
# Rebuild speed is preserved; only genuinely stale layers go. A bare
# `prune -f` would slow the next build of every property on the box.
install_builder_prune() {
  log "Nightly docker build cache prune (older than 7 days)"
  cat > /etc/cron.d/docker-builder-prune <<'CRON'
# Discard docker build cache older than a week. Age-filtered on purpose: the
# problem is accumulation over time, not the working set.
17 4 * * * root docker builder prune -f --filter until=168h >>/var/log/docker-prune.log 2>&1
CRON
  chmod 644 /etc/cron.d/docker-builder-prune
  echo "    installed /etc/cron.d/docker-builder-prune (04:17 daily)"
}

# ------------------------------------------------------------- 2. supabase
supabase_setup() {
  mkdir -p "$INSTALL_ROOT"
  if [ -f "$DIR/.env" ] && [ -f "$DIR/docker-compose.yml" ]; then
    log "Supabase project already at $DIR; keeping its secrets"
    return
  fi
  log "Supabase $SUPABASE_REF into $DIR"
  local tmp
  tmp=$(mktemp -d)
  curl -fsSL "https://raw.githubusercontent.com/supabase/supabase/$SUPABASE_REF/docker/setup.sh" -o "$tmp/setup.sh"
  local flags=(--ref "$SUPABASE_REF" -p "$PROJECT" -y)
  [ "$SKIP_SYSTEM" = 1 ] && flags+=(--skip-deps)
  # setup.sh prints every generated secret; keep that off the terminal (and
  # out of whatever ssh session is watching) in a root-only log instead.
  local slog="$INSTALL_ROOT/$PROJECT-setup.log"
  (umask 077 && : > "$slog")
  if ! (cd "$INSTALL_ROOT" && bash "$tmp/setup.sh" "${flags[@]}") >> "$slog" 2>&1; then
    grep -E '^(===>|ERROR|WARNING)' "$slog" | tail -n 20 >&2
    die "Supabase setup.sh failed; full log (contains secrets): $slog"
  fi
  grep -E '^===>' "$slog" | grep -v -i 'key\|secret' | sed 's/^/    /' || true
  rm -rf "$tmp"
}

set_env() { # set_env KEY VALUE  -> replace or append in $DIR/.env
  local k=$1 v=$2
  if grep -q "^$k=" "$DIR/.env"; then
    # Rewrite with awk, not sed: these values carry /, |, & and + freely and
    # every sed delimiter would eventually collide with one of them.
    awk -v k="$k" -v v="$v" 'BEGIN{FS="="} $1==k {print k "=" v; next} {print}' "$DIR/.env" > "$DIR/.env.tmp"
    mv "$DIR/.env.tmp" "$DIR/.env"
  else
    printf '%s=%s\n' "$k" "$v" >> "$DIR/.env"
  fi
}
get_env() { grep "^$1=" "$DIR/.env" | head -n1 | cut -d= -f2-; }

configure_env() {
  log "Configuring .env"
  backup "$DIR/.env"
  set_env SUPABASE_PUBLIC_URL "https://$STUDIO_DOMAIN"
  set_env API_EXTERNAL_URL "https://$STUDIO_DOMAIN"
  set_env SITE_URL "$SITE_URL"
  set_env ADDITIONAL_REDIRECT_URLS "${SITE_URL}/**,https://www.crawlproof.com/**"
  set_env POOLER_TENANT_ID crawlproof
  set_env STUDIO_DEFAULT_ORGANIZATION "Profullstack"
  set_env STUDIO_DEFAULT_PROJECT "crawlproof"
  set_env API_GW_HTTP_PORT "$KONG_HTTP_PORT"
  set_env KONG_HTTP_PORT "$KONG_HTTP_PORT"
  # crawlproof signs its own users up through GoTrue; keep signup on and keep
  # confirmation required (the cloud project confirmed 94 of 113).
  set_env DISABLE_SIGNUP false
  set_env ENABLE_ANONYMOUS_USERS false
  set_env ENABLE_EMAIL_SIGNUP true
  set_env ENABLE_EMAIL_AUTOCONFIRM false
  if [ -n "$SMTP_PASS" ]; then
    set_env SMTP_HOST "$SMTP_HOST"
    set_env SMTP_PORT "$SMTP_PORT"
    set_env SMTP_USER "$SMTP_USER"
    set_env SMTP_PASS "$SMTP_PASS"
    set_env SMTP_SENDER_NAME "$SMTP_SENDER_NAME"
    set_env SMTP_ADMIN_EMAIL "$SMTP_ADMIN_EMAIL"
  else
    warn "SMTP_PASS not set; GoTrue cannot send magic links until it is"
  fi
  set_env COMPOSE_FILE "docker-compose.yml:docker-compose.crawlproof.yml"
  chmod 600 "$DIR/.env"
}

# --------------------------------------------------------------- 4. postgres
detect_resources() {
  MEM_MB=${MEM_MB:-$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)}
  CPUS=${CPUS:-$(nproc)}
}

write_tls() {
  local tls="$DIR/volumes/crawlproof/tls"
  mkdir -p "$tls"
  if [ ! -s "$tls/server.key" ]; then
    log "Self-signed TLS certificate for $DB_DOMAIN (10 years)"
    openssl req -x509 -nodes -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
      -days 3650 -subj "/CN=$DB_DOMAIN" -addext "subjectAltName=DNS:$DB_DOMAIN" \
      -keyout "$tls/server.key" -out "$tls/server.crt" 2>/dev/null
  fi
  chmod 600 "$tls/server.key"
  chmod 644 "$tls/server.crt"
  chown "$PG_UID:$PG_GID" "$tls/server.key" "$tls/server.crt"
}

write_pg_hba() {
  cat > "$DIR/volumes/crawlproof/pg_hba.conf" <<EOF
# crawlproof: managed by ops/selfhost/server/setup-supabase.sh
# Inside the container.
local   all  supabase_admin                          trust
local   all  all                                     peer map=supabase_map
host    all  all            127.0.0.1/32             trust
host    all  all            ::1/128                  trust
# The compose network's gateway is where outside clients show up whenever
# Docker proxies a published port (localhost, IPv6). Treat it as the internet.
hostssl all  postgres       ${DOCKER_GATEWAY}/32     scram-sha-256
host    all  all            ${DOCKER_GATEWAY}/32     reject
# The Supabase services on the compose network.
host    all  all            ${DOCKER_SUBNET}         scram-sha-256
# The internet: only the app's role, only over TLS.
hostssl all  postgres       0.0.0.0/0                scram-sha-256
hostssl all  postgres       ::/0                     scram-sha-256
host    all  all            0.0.0.0/0                reject
host    all  all            ::/0                     reject
EOF
}

# The textbook "shared_buffers = 25% of RAM" assumes Postgres owns the box.
# On dev2 it does not: ~20 apps and ~170 Node processes share this one
# Postgres and the 91 GB, and 25% (23 GB of shared memory that never pages
# back) plus the apps filled RAM and swap until earlyoom started killing
# Postgres. So shared_buffers is capped, and effective_cache_size counts only
# the page cache Postgres can realistically expect to get, not 70% of RAM.
PG_SHARED_BUFFERS_CAP_MB=${PG_SHARED_BUFFERS_CAP_MB:-8192}

write_tuning() { # write_tuning [out]  (defaults to the live conf.d file)
  local out=${1:-$DIR/volumes/crawlproof/crawlproof.conf}
  detect_resources
  local sb=$((MEM_MB / 4)); [ $sb -gt "$PG_SHARED_BUFFERS_CAP_MB" ] && sb=$PG_SHARED_BUFFERS_CAP_MB
  local ecs=$((sb + MEM_MB / 4))
  # Each autovacuum worker may take maintenance_work_mem; keep 4 of them to 4 GB.
  local mwm=$((MEM_MB / 16)); [ $mwm -gt 1024 ] && mwm=1024
  local half=$((CPUS / 2)); [ $half -lt 1 ] && half=1; [ $half -gt 4 ] && half=4
  log "Postgres tuning for ${MEM_MB} MB RAM, ${CPUS} CPUs"
  cat > "$out" <<EOF
# crawlproof: managed by ops/selfhost/server/setup-supabase.sh
# Sized for ${MEM_MB} MB RAM / ${CPUS} CPUs, shared with every other app on the
# box (shared_buffers capped at ${PG_SHARED_BUFFERS_CAP_MB} MB). Loaded last from conf.d, so it wins.
hba_file = '/etc/crawlproof/pg_hba.conf'
ssl = on
ssl_cert_file = '/etc/crawlproof/tls/server.crt'
ssl_key_file = '/etc/crawlproof/tls/server.key'

max_connections = 300
shared_buffers = ${sb}MB
effective_cache_size = ${ecs}MB
maintenance_work_mem = ${mwm}MB
autovacuum_work_mem = 512MB
# Per sort/hash node, per backend: 300 connections can in theory multiply it.
work_mem = 32MB
wal_buffers = 64MB
max_wal_size = 8GB
min_wal_size = 1GB
checkpoint_timeout = 15min
checkpoint_completion_target = 0.9
random_page_cost = 1.1
effective_io_concurrency = 200

max_worker_processes = $((CPUS + 8))
max_parallel_workers = ${CPUS}
max_parallel_workers_per_gather = ${half}
max_parallel_maintenance_workers = ${half}

max_replication_slots = 10
max_logical_replication_workers = 8

# The tracker writes constantly and the ad tables are rolled up every 10 min.
autovacuum_max_workers = 4
autovacuum_vacuum_scale_factor = 0.05
autovacuum_analyze_scale_factor = 0.02
autovacuum_vacuum_cost_limit = 2000

# pg_cron runs the 10 crawlproof jobs; it must load in the postmaster.
cron.database_name = 'postgres'
EOF
}

# Postgres runs as uid 100 inside the container. $INSTALL_ROOT lives under
# /home/anthony/www, which is setgid anthony, so everything created here
# inherits group anthony at 0750 and uid 100 cannot even traverse the
# directory — which postgres reports only as "postgresql.conf contains
# errors", with no hint that hba_file was simply unreadable.
fix_perms() {
  local d="$DIR/volumes/crawlproof"
  chmod 755 "$d" "$d/tls"
  [ -f "$d/pg_hba.conf" ] && chmod 644 "$d/pg_hba.conf"
  [ -f "$d/crawlproof.conf" ] && chmod 644 "$d/crawlproof.conf"
  chmod 644 "$d/tls/server.crt"
  chmod 600 "$d/tls/server.key"
  chown "$PG_UID:$PG_GID" "$d/tls/server.key" "$d/tls/server.crt"
}

write_overlay() {
  detect_resources
  local shm=$((MEM_MB / 8)); [ $shm -lt 256 ] && shm=256
  [ $shm -gt 4096 ] && shm=4096
  {
    echo "# crawlproof: managed by ops/selfhost/server/setup-supabase.sh"
    echo "services:"
    echo "  db:"
    echo "    shm_size: ${shm}m"
    echo "    ports:"
    echo "      - \"${DB_PORT}:5432\""
    echo "    volumes:"
    echo "      - ./volumes/crawlproof/crawlproof.conf:/etc/postgresql-custom/conf.d/zz-crawlproof.conf:ro,z"
    echo "      - ./volumes/crawlproof/pg_hba.conf:/etc/crawlproof/pg_hba.conf:ro,z"
    echo "      - ./volumes/crawlproof/tls:/etc/crawlproof/tls:ro,z"
    # The gateway is Envoy and the service is called api-gw as of
    # self-hosted/v0.8.x; `kong` survives only as a network alias, so naming a
    # `kong` service here invents an imageless one and the project won't load.
    echo "  api-gw:"
    echo "    # nginx on the host terminates TLS and proxies here."
    echo "    ports: !override"
    echo "      - \"127.0.0.1:\${API_GW_HTTP_PORT}:8000/tcp\""
    echo "  supavisor:"
    echo "    # The db itself owns the public ${DB_PORT}; the pooler stays on loopback."
    echo "    ports: !override"
    echo "      - \"127.0.0.1:\${POOLER_PROXY_PORT_TRANSACTION}:6543\""
    # PostgREST's image is built with -with-rtsopts "-N -I0 -qg": one GHC
    # capability per host core and a parallel GC that wakes every one of them
    # on each minor collection. On a 32-core shared box that burned 16-18
    # cores at ~530 req/s. Eight capabilities and a 64 MB allocation area
    # (far fewer minor GCs) measured ~400% CPU at ~817 req/s, no errors
    # (2026-12-02). GHCRTS is read at startup and overrides the baked flags.
    echo "  rest:"
    echo "    environment:"
    echo "      GHCRTS: \"-N8 -A64m\""
    echo "networks:"
    echo "  default:"
    echo "    ipam:"
    echo "      config:"
    echo "        - subnet: ${DOCKER_SUBNET}"
    echo "          gateway: ${DOCKER_GATEWAY}"
  } > "$DIR/docker-compose.crawlproof.yml"
}

# ------------------------------------------------------------------ 5. start
compose() { (cd "$DIR" && docker compose "$@"); }

# shared_buffers and max_connections only change on a restart. The db stops on
# SIGINT (fast shutdown), but compose gives it 10 s before SIGKILL, and the
# shutdown checkpoint of a large shared_buffers can take longer than that — a
# SIGKILL there means crash recovery for every app on the box. So checkpoint
# while it is still serving, then allow a generous stop timeout.
restart_db() {
  log "Checkpointing, then restarting supabase-db"
  sql_admin -c checkpoint || warn "checkpoint failed; restarting anyway"
  compose restart -t 300 db >/dev/null

  for _ in $(seq 1 90); do
    docker exec supabase-db pg_isready -U postgres -h localhost >/dev/null 2>&1 && return 0
    sleep 2
  done
  die "supabase-db not ready 180 s after restart"
}

start_stack() {
  log "Starting the stack"
  compose up -d --wait || compose up -d
  # A config change on an already-running db needs a restart to take effect.
  restart_db
}

# --tuning-only: rewrite crawlproof.conf from the current formula and restart
# Postgres only if the file actually changed. Touches nothing else — no apt,
# no .env, no compose up — so it is the safe way to roll a tuning change out.
retune() {
  local conf="$DIR/volumes/crawlproof/crawlproof.conf" next
  [ -f "$DIR/.env" ] || die "no Supabase project at $DIR; run a full setup first"
  next=$(mktemp)
  write_tuning "$next"
  if [ -f "$conf" ] && cmp -s "$next" "$conf"; then
    rm -f "$next"
    log "crawlproof.conf unchanged; no restart"
  else
    [ -f "$conf" ] && diff -u "$conf" "$next" || true
    backup "$conf"
    mv "$next" "$conf"
    fix_perms
    restart_db
  fi
  check_postgres
}

sql_admin() { docker exec -i supabase-db psql -U supabase_admin -h localhost -d postgres -v ON_ERROR_STOP=1 -X -q -At "$@"; }

# Five things self-hosted/v0.8.2 leaves in a state the services cannot start
# from. All five were hit on a clean initdb of this release, and all five are
# idempotent, so this runs on every pass.
#
#   1. The service roles' passwords do not match POSTGRES_PASSWORD, so
#      PostgREST, GoTrue and Storage all crashloop on "password authentication
#      failed for user authenticator / supabase_auth_admin /
#      supabase_storage_admin".
#   2. auth.uid() and friends are created owned by supabase_admin, but GoTrue
#      migrates as supabase_auth_admin and does `create or replace`, which
#      fails with "must be owner of function uid".
#   3. graphql_public does not exist, and PostgREST is configured with
#      db-schemas=public,graphql_public, so it refuses to build a schema cache
#      and answers 403 to everything.
#   4. _realtime does not exist, and Realtime connects with
#      `SET search_path TO _realtime`, then dies with "no schema has been
#      selected to create in".
#   5. The `_supabase` database Supavisor stores its own state in does not
#      exist, so the pooler crashloops on invalid_catalog_name. Nothing else
#      depends on the pooler, so this one hides: it reached 439 restarts here
#      while every other container reported healthy.
repair_bootstrap() {
  log "Repairing the bootstrap gaps in $SUPABASE_REF"
  local pw
  pw=$(get_env POSTGRES_PASSWORD)
  sql_admin <<EOF
do \$\$
declare r text;
begin
  foreach r in array array[
    'postgres','authenticator','supabase_auth_admin','supabase_storage_admin',
    'supabase_admin','supabase_replication_admin','supabase_read_only_user',
    'supabase_etl_admin','pgbouncer'
  ] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('alter role %I with password %L', r, '$pw');
    end if;
  end loop;
end \$\$;
EOF
  # Supavisor keeps its own state in a separate `_supabase` database. Without
  # it the pooler crashloops on `FATAL 3D000 (invalid_catalog_name) database
  # "_supabase" does not exist` — quietly, because nothing else depends on the
  # pooler, so it can rack up hundreds of restarts while the stack looks fine.
  if ! sql_admin -c "select 1 from pg_database where datname='_supabase'" | grep -q 1; then
    sql_admin -c "create database _supabase with owner postgres"
  fi
  docker exec -i supabase-db psql -U supabase_admin -h localhost -d _supabase -v ON_ERROR_STOP=1 -X <<'EOF'
create schema if not exists _supavisor authorization postgres;
create schema if not exists _analytics authorization postgres;
grant all on database _supabase to postgres, supabase_admin;
EOF

  sql_admin <<'EOF'
create schema if not exists graphql_public;
create schema if not exists _realtime;
alter schema _realtime owner to supabase_admin;
grant all on schema _realtime to supabase_admin, postgres;
grant usage on schema graphql_public to anon, authenticated, service_role, authenticator;

do $$
declare r record;
begin
  execute 'alter schema auth owner to supabase_auth_admin';
  for r in select 'alter function '||p.oid::regprocedure||' owner to supabase_auth_admin' as cmd
           from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='auth'
  loop execute r.cmd; end loop;
  for r in select 'alter table auth.'||quote_ident(tablename)||' owner to supabase_auth_admin' as cmd
           from pg_tables where schemaname='auth'
  loop execute r.cmd; end loop;

  execute 'alter schema storage owner to supabase_storage_admin';
  for r in select 'alter function '||p.oid::regprocedure||' owner to supabase_storage_admin' as cmd
           from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='storage'
  loop execute r.cmd; end loop;
  for r in select 'alter table storage.'||quote_ident(tablename)||' owner to supabase_storage_admin' as cmd
           from pg_tables where schemaname='storage'
  loop execute r.cmd; end loop;

  -- PostgREST authenticates as authenticator and SET ROLEs per request;
  -- storage does the same for service_role.
  execute 'grant anon, authenticated, service_role to authenticator';
  execute 'grant anon, authenticated, service_role to postgres';
  execute 'grant service_role to supabase_storage_admin';
end $$;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema storage to anon, authenticated, service_role;
EOF
}

create_extensions() {
  # crawlproof's schema depends on all of these; pg_cron and pg_net drive the
  # 10 scheduled jobs that call back into the app.
  log "Extensions crawlproof needs"
  sql_admin <<'EOF'
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_stat_statements with schema extensions;
create extension if not exists vector with schema public;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
EOF
  sql_admin -c "select string_agg(extname,', ' order by extname) from pg_extension"
}

check_postgres() {
  log "Checks"
  sql_admin -c "select 'ssl='||current_setting('ssl')||' shared_buffers='||current_setting('shared_buffers')||' hba='||current_setting('hba_file')||' version='||current_setting('server_version')"
  # The opposite of nichedb: PostgREST must still be able to reach public.
  local anon
  anon=$(sql_admin -c "select has_schema_privilege('anon','public','usage')")
  [ "$anon" = t ] || die "anon lost USAGE on schema public — PostgREST would 401 every request"
  echo "anon can use schema public (correct for crawlproof)"
  df -h "$DIR/volumes/db/data" 2>/dev/null | tail -1 | awk '{print "data disk: "$4" free of "$2}'
}

write_connection() {
  local pw
  pw=$(get_env POSTGRES_PASSWORD)
  umask 077
  cat > "$DIR/crawlproof-connection.env" <<EOF
# crawlproof app connection (written by setup-supabase.sh). Keep secret.
# Mirrored into the vault as crawlproof--selfhost.
NEXT_PUBLIC_SUPABASE_URL=https://${STUDIO_DOMAIN}
NEXT_PUBLIC_SUPABASE_ANON_KEY=$(get_env ANON_KEY)
SUPABASE_SERVICE_ROLE_KEY=$(get_env SERVICE_ROLE_KEY)
SELFHOST_DATABASE_URL=postgres://postgres:${pw}@${DB_DOMAIN}:${DB_PORT}/postgres?sslmode=require
SELFHOST_DB_INTERNAL_URL=postgres://postgres:${pw}@127.0.0.1:${DB_PORT}/postgres
SELFHOST_DB_DOMAIN=${DB_DOMAIN}
SELFHOST_DB_PORT=${DB_PORT}
SELFHOST_STUDIO_URL=https://${STUDIO_DOMAIN}
SELFHOST_DASHBOARD_USERNAME=$(get_env DASHBOARD_USERNAME)
SELFHOST_DASHBOARD_PASSWORD=$(get_env DASHBOARD_PASSWORD)
SELFHOST_POSTGRES_PASSWORD=${pw}
SELFHOST_JWT_SECRET=$(get_env JWT_SECRET)
SELFHOST_SUPABASE_REF=${SUPABASE_REF}
EOF
  chmod 600 "$DIR/crawlproof-connection.env"
  log "Wrote $DIR/crawlproof-connection.env"
}

# ------------------------------------------------------------- 7. tenants
# supabase-db is one Postgres shared by ~40 app databases, and until this
# existed nothing stopped one of them from taking it over: rssamplifier alone
# held 126 of the 300 connections, and one tenant's runaway query or
# connection storm is everybody's outage. tenants.conf holds the per-tenant
# guardrails, one row per database plus a `*` row for every database not
# listed:
#
#   db  role  conn_limit  statement_timeout  idle_in_tx_timeout  lock_timeout
#
# Applied as ALTER DATABASE ... CONNECTION LIMIT and ALTER ROLE <role> IN
# DATABASE <db> SET <timeout>, which Postgres reads at connect time: no
# restart, existing sessions are untouched, new sessions get the new values.
#
# Two limits of the mechanism, both stated loudly at apply time:
#   - Postgres does not enforce CONNECTION LIMIT against superusers, and every
#     tenant here connects as `postgres`, a superuser. The limits are recorded
#     and start binding the day a tenant gets its own non-superuser role; the
#     hard cap available today is the Supavisor pool (README, "Connection
#     pooling").
#   - The timeouts DO apply to `postgres` in those databases, and that includes
#     migrations an app runs on boot. A migration that legitimately needs
#     longer must `SET statement_timeout = 0` in its own session (pg_dump
#     already does, so the backups are unaffected).
#
# The shared databases (postgres = crawlproof's own + Supabase's services,
# _supabase = Supavisor's state, the templates) are never touched.
TENANT_GUCS=(statement_timeout idle_in_transaction_session_timeout lock_timeout)
RESERVED_DBS=" postgres _supabase template0 template1 "
declare -A T_ROLE=() T_CONN=() T_GUC=()
T_ROLES=""

valid_ident() { [[ ${#1} -le 63 && $1 =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; }
# A unit is required: a bare number means milliseconds to Postgres, and
# "300" meaning 0.3 s is exactly the mistake a config file invites.
valid_duration() { [[ $1 =~ ^(-|0|[1-9][0-9]*(ms|s|min|h|d))$ ]]; }

load_tenants() { # load_tenants FILE
  local conf=$1 n=0 line db role conn stmt idle lock extra
  [ -f "$conf" ] || die "tenants file not found: $conf (scp it next to this script, or set TENANTS_CONF)"
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line=${line%%#*}
    read -r db role conn stmt idle lock extra <<<"$line" || true
    [ -n "${db:-}" ] || continue
    [ -n "${lock:-}" ] && [ -z "${extra:-}" ] ||
      die "$conf:$n: want 6 fields: db role conn_limit statement_timeout idle_in_tx_timeout lock_timeout"
    [ "$db" = '*' ] || valid_ident "$db" || die "$conf:$n: bad database name '$db'"
    valid_ident "$role" || die "$conf:$n: bad role name '$role'"
    [[ $conn =~ ^(-|[0-9]+)$ ]] || die "$conf:$n: conn_limit must be a number or '-', not '$conn'"
    local v
    for v in "$stmt" "$idle" "$lock"; do
      valid_duration "$v" || die "$conf:$n: '$v' is not a duration (use '-', 0, or a number with ms/s/min/h/d)"
    done
    case "$RESERVED_DBS" in *" $db "*) die "$conf:$n: $db is shared infrastructure, not a tenant; it cannot be limited here" ;; esac
    [ -z "${T_ROLE[$db]+set}" ] || die "$conf:$n: $db is listed twice"
    T_ROLE[$db]=$role
    T_CONN[$db]=$conn
    T_GUC[$db,statement_timeout]=$stmt
    T_GUC[$db,idle_in_transaction_session_timeout]=$idle
    T_GUC[$db,lock_timeout]=$lock
    case " $T_ROLES " in *" $role "*) ;; *) T_ROLES="${T_ROLES:+$T_ROLES }$role" ;; esac
  done <"$conf"
  [ -n "${T_ROLE['*']+set}" ] || die "$conf: no '*' row; every database not listed needs a default"
}

# The limits row for a database: its own, or the '*' default.
tenant_key() { if [ -n "${T_ROLE[$1]+set}" ]; then echo "$1"; else echo '*'; fi; }

# render_tenants_sql DB... -> one transaction that brings every given
# database in line with tenants.conf. Pure: no docker, no psql, so it can be
# tested and reviewed (--print-tenants-sql) before anything touches the box.
# Names are validated above and contain no double quotes, so "%s" quoting is
# exact; values are validated durations, so '%s' is too.
render_tenants_sql() {
  local db key role conn g v other
  echo "begin;"
  for db in "$@"; do
    case "$RESERVED_DBS" in *" $db "*) continue ;; esac
    valid_ident "$db" || { warn "skipping database with an unexpected name: $db"; continue; }
    key=$(tenant_key "$db")
    role=${T_ROLE[$key]}
    conn=${T_CONN[$key]}
    [ "$conn" = - ] && conn=-1
    printf -- '-- %s (%s)\n' "$db" "$([ "$key" = '*' ] && echo 'default row' || echo 'own row')"
    printf 'alter database "%s" connection limit %s;\n' "$db" "$conn"
    for g in "${TENANT_GUCS[@]}"; do
      v=${T_GUC[$key,$g]}
      if [ "$v" = - ]; then
        printf 'alter role "%s" in database "%s" reset %s;\n' "$role" "$db" "$g"
      else
        printf "alter role \"%s\" in database \"%s\" set %s = '%s';\n" "$role" "$db" "$g" "$v"
      fi
    done
    # A tenant that moved to its own role must not keep the old role's
    # timeouts in this database.
    for other in $T_ROLES; do
      [ "$other" = "$role" ] && continue
      for g in "${TENANT_GUCS[@]}"; do
        printf 'alter role "%s" in database "%s" reset %s;\n' "$other" "$db" "$g"
      done
    done
  done
  echo "commit;"
}

# Refuse a CONNECTION LIMIT that would immediately turn a live tenant away.
# Only non-superuser sessions count, because only they are subject to it.
check_tenant_headroom() { # check_tenant_headroom DB...
  local db key conn now tight=""
  local -A used=()
  while IFS='|' read -r db now; do
    [ -n "$db" ] && used[$db]=$now
  done < <(sql_admin -c "select a.datname, count(*) from pg_stat_activity a join pg_roles r on r.rolname = a.usename where not r.rolsuper and a.backend_type = 'client backend' group by 1")
  for db in "$@"; do
    case "$RESERVED_DBS" in *" $db "*) continue ;; esac
    key=$(tenant_key "$db")
    conn=${T_CONN[$key]}
    [ "$conn" = - ] && continue
    now=${used[$db]:-0}
    # Under 20% headroom is too tight: a rolling deploy runs old and new
    # containers side by side and briefly doubles a tenant's connections.
    if [ $((now * 5)) -gt $((conn * 4)) ]; then
      tight+="    $db: $now non-superuser connections now, limit would be $conn
"
    fi
  done
  [ -z "$tight" ] && return 0
  printf '%s' "$tight" >&2
  [ "$TENANTS_FORCE" = 1 ] && { warn "TENANTS_FORCE=1: applying anyway"; return 0; }
  die "these limits leave under 20% headroom; raise them in tenants.conf, or TENANTS_FORCE=1"
}

apply_tenants() {
  log "Per-tenant limits from $TENANTS_CONF"
  load_tenants "$TENANTS_CONF"
  local dbs role key
  mapfile -t dbs < <(sql_admin -c "select datname from pg_database where not datistemplate order by 1")
  [ "${#dbs[@]}" -gt 0 ] || die "could not list databases"
  for role in $T_ROLES; do
    [ "$(sql_admin -c "select count(*) from pg_roles where rolname = '$role'")" = 1 ] ||
      die "role $role in $TENANTS_CONF does not exist"
  done
  for key in "${!T_ROLE[@]}"; do
    [ "$key" = '*' ] && continue
    printf '%s\n' "${dbs[@]}" | grep -qxF -- "$key" ||
      warn "$key is in $(basename "$TENANTS_CONF") but not in the cluster yet; skipped until it exists"
  done
  check_tenant_headroom "${dbs[@]}"
  render_tenants_sql "${dbs[@]}" | sql_admin
  sql_admin -c "select format('    %-28s limit=%-5s now=%-4s %s', d.datname, d.datconnlimit,
      (select count(*) from pg_stat_activity a where a.datname = d.datname),
      coalesce((select string_agg(r.rolname || ': ' || array_to_string(s.setconfig, ' '), '; ')
                from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
                where s.setdatabase = d.oid), ''))
    from pg_database d where not d.datistemplate order by d.datname"
  for role in $T_ROLES; do
    if [ "$(sql_admin -c "select rolsuper from pg_roles where rolname = '$role'")" = t ]; then
      warn "role $role is a SUPERUSER: Postgres does not enforce CONNECTION LIMIT against it, so the connection limits for tenants using it are recorded but not binding (the timeouts are). The hard per-database cap today is the Supavisor pool; see README, Connection pooling."
    fi
  done
}

# ------------------------------------------------------------------- main
case "${1:-}" in
  --tuning-only)
    retune
    exit 0
    ;;
  --tenants-only)
    [ -f "$DIR/.env" ] || die "no Supabase project at $DIR; run a full setup first"
    apply_tenants
    exit 0
    ;;
  --print-tenants-sql)
    shift
    load_tenants "$TENANTS_CONF"
    render_tenants_sql "$@"
    exit 0
    ;;
  "") ;;
  *) die "unknown option: $1 (see the usage at the top of this script)" ;;
esac
[ "$SKIP_SYSTEM" = 1 ] || system_setup
supabase_setup
mkdir -p "$DIR/volumes/crawlproof"
configure_env
write_tls
write_pg_hba
write_tuning
write_overlay
fix_perms
start_stack
create_extensions
if [ -f "$TENANTS_CONF" ]; then
  apply_tenants
else
  warn "no $TENANTS_CONF beside this script; per-tenant limits not applied (run --tenants-only once it is there)"
fi
check_postgres
write_connection
log "Done. Supabase for crawlproof is up in $DIR"
