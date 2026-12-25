#!/usr/bin/env bash
# Installs Estate Manager and Open Factory Runtime for this user, or updates them.
#
#   ./install.sh [--without-ofr] [--yes]
#
# It builds both, runs them as systemd user services and puts the commands
# estate-manager and ofrd-service into ~/.local/bin. It never uses sudo. It asks
# before it replaces a factory runtime that is already there; --yes answers yes.
set -euo pipefail
cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"

with_ofr=1 yes=0
for a in "$@"; do
  case "$a" in
    --without-ofr) with_ofr=0 ;;
    --yes) yes=1 ;;
    *) sed -n '2,8s/^# \{0,1\}//p' "$0"; exit 1 ;;
  esac
done

data="${XDG_DATA_HOME:-$HOME/.local/share}/estate-manager"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
bin="$HOME/.local/bin"
ofr="${OFR_SOURCE:-$data/open-factory-runtime}"

say() { printf '\n%s\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }
ask() {
  [ "$yes" = 1 ] && return 0
  [ -t 0 ] || die "$1 Run this again with --yes to agree."
  local answer
  read -r -p "$1 [y/N] " answer
  [[ "$answer" =~ ^[Yy] ]]
}

has_systemd() { command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; }
keep() {
  say "The factory runtime stays as it is. What needs a newer one will not work in the app."
  with_ofr=0
}

# Look first, so that nothing is half done when something is missing.
command -v git >/dev/null || die "Git is missing. Install it first."
command -v node >/dev/null || die "Node.js is missing. Install version 22.18 or later from https://nodejs.org."
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' ||
  die "Node.js $(node -v) is too old. Estate Manager needs 22.18 or later."
if [ "$with_ofr" = 1 ]; then
  command -v cargo >/dev/null ||
    die "Rust is missing, which builds the factory runtime. Get it from https://rustup.rs, or use --without-ofr to install only the app."
fi

say "Building Estate Manager"
pnpm() { npx --yes pnpm@10.28.0 "$@"; }
pnpm install --frozen-lockfile
pnpm build

if [ "$with_ofr" = 1 ]; then
  if [ -f "$units/ofrd.service" ] && ! grep -qF "$ofr/" "$units/ofrd.service"; then
    ask "A factory runtime is already installed from another folder. Replace it? Its factories, tasks and secrets stay." || keep
  fi
fi
by_hand=""
if [ "$with_ofr" = 1 ] && has_systemd && ! systemctl --user is-active --quiet ofrd.service; then
  by_hand="$(pgrep -u "$(id -u)" -x ofrd || true)"
  [ -z "$by_hand" ] || ask "A factory runtime is running that was started by hand. Stop it once the new one is built, and run that as a service?" || keep
fi
if [ "$with_ofr" = 1 ]; then
  say "Building the factory runtime. The first time takes some minutes."
  mkdir -p "$data" && chmod 700 "$data"
  if [ -d "$ofr/.git" ]; then git -C "$ofr" pull --ff-only
  else git clone https://github.com/vishnumg/open-factory-runtime.git "$ofr"; fi
  (cd "$ofr" && cargo build --release)
fi

mkdir -p "$bin"
ln -sf "$PWD/bin/estate-manager" "$bin/estate-manager"

if ! has_systemd; then
  say "Built. This computer has no systemd for users, so start them by hand, each in a terminal of its own:"
  [ "$with_ofr" = 1 ] && echo "  $ofr/scripts/ofrd-service run"
  echo "  $bin/estate-manager run"
  exit 0
fi

if [ "$with_ofr" = 1 ]; then
  built="$ofr/target/release/ofrd"
  for pid in $by_hand; do
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 60); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  done
  "$ofr/scripts/ofrd-service" install --ofrd "$built"
  # That starts the service, but one that runs already goes on with the old program.
  pid="$(systemctl --user show ofrd.service -p MainPID --value)"
  if ! cmp -s "/proc/$pid/exe" "$built"; then
    say "Restarting the factory runtime, so that the new version runs. Work that this cuts off asks whether to try again."
    "$ofr/scripts/ofrd-service" restart
  fi
fi

# PATH is kept as it is now, so that the app finds claude, git and gh as this shell does.
mkdir -p "$units"
cat > "$units/estate-manager.service" <<UNIT
[Unit]
Description=Estate Manager
After=ofrd.service

[Service]
ExecStart="$(command -v node)" "$PWD/server/main.ts"
WorkingDirectory=$PWD
Environment="PATH=$PATH"
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable estate-manager.service
"$bin/estate-manager" restart

case ":$PATH:" in
  *":$bin:"*) ;;
  *) say "Add $bin to your PATH to use the command estate-manager." ;;
esac
say "Ready. Open it with: estate-manager"
