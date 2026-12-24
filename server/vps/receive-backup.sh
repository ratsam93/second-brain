#!/bin/sh
# Stores the encrypted backups that the PC sends. It is the only thing the PC's backup key can start,
# so that key cannot read, replace or delete a backup. In ~/.ssh/authorized_keys, on one line:
#   command="/opt/second-brain/vps/receive-backup.sh /opt/second-brain-backups",restrict ssh-ed25519 AAAA... backup
# Keeps the last 14 days (at most 3 uploads each) and the first upload of the last 6 months.
set -eu
umask 077
LIMIT=2147483648 # 2 GB
HEADER=143       # length of the first line, see brain/backup.py

fail() { echo "$1" >&2; exit 1; }
[ "${SSH_ORIGINAL_COMMAND:-}" = put ] || fail "This key can only send a backup."
dir=${1:-$HOME/second-brain-backups}
mkdir -p "$dir"
cd "$dir" # every name below is a plain file name in this folder

part=new-upload.$$
trap 'rm -f ./new-upload.$$' EXIT
trap 'exit 1' HUP INT TERM
head -c $((LIMIT + 1)) > "$part"
[ "$(wc -c < "$part")" -le "$LIMIT" ] || fail "The backup is over 2 GB."

# The first line holds the SHA-256 of the rest, so an upload that was cut short is noticed.
said=$(head -c $HEADER "$part" | tr -d '\000' | sed -n '1s/^SECONDBRAIN1 [0-9a-f]\{64\} \([0-9a-f]\{64\}\)$/\1/p')
real=$(tail -c +$((HEADER + 1)) "$part" | sha256sum | cut -d' ' -f1)
[ -n "$said" ] && [ "$said" = "$real" ] || fail "The backup did not arrive whole."

day=$(date -u +%Y-%m-%d)
n=1
while [ -e "daily-$day.$n.sbk" ]; do n=$((n + 1)); done
[ "$n" -le 3 ] || fail "There are enough backups for today."
sum=$(sha256sum < "$part" | cut -d' ' -f1)
mv "$part" "daily-$day.$n.sbk"
month=monthly-$(date -u +%Y-%m).sbk
[ -e "$month" ] || ln "daily-$day.$n.sbk" "$month" 2>/dev/null || cp "daily-$day.$n.sbk" "$month"

# Counts days and months, not files, so many uploads cannot push older backups out.
ls -1 | sed -n 's/^daily-\([0-9-]\{10\}\)\.[1-3]\.sbk$/\1/p' | sort -ru | tail -n +15 |
  while read -r old; do rm -f "./daily-$old.1.sbk" "./daily-$old.2.sbk" "./daily-$old.3.sbk"; done
ls -1 | sed -n 's/^monthly-\([0-9-]\{7\}\)\.sbk$/\1/p' | sort -ru | tail -n +7 |
  while read -r old; do rm -f "./monthly-$old.sbk"; done
echo "$sum"
