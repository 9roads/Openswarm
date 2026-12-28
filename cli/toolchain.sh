#!/bin/sh
# Optional development-only toolchain for cross-compiling the Go SDK's C bridge.
# Keep downloads in this checkout, off the participant's PATH.
set -eu
cd "$(dirname "$0")/.."
dest=$PWD/node_modules/.cache/openswarm
mkdir -p "$dest"
work=$(mktemp -d "$dest/.tools-XXXXXX")
trap 'rm -rf "$work"' EXIT
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    go=darwin-arm64
    zig=aarch64-macos
    go_sum=fc3e42ad253316ca380b8c79650e5949a2070035240bcba14020400eef19d2b0
    zig_sum=b23d70deaa879b5c2d486ed3316f7eaa53e84acf6fc9cc747de152450d401489 ;;
  Linux-aarch64|Linux-arm64)
    go=linux-arm64
    zig=aarch64-linux
    go_sum=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
    zig_sum=ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17 ;;
  Linux-x86_64)
    go=linux-amd64
    zig=x86_64-linux
    go_sum=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
    zig_sum=70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00 ;;
  *) echo 'Use a Linux x64, Linux arm64 or Apple silicon builder.' >&2; exit 1 ;;
esac
fetch() {
  name=$1
  if [ -d "$dest/$name" ]; then return; fi
  curl -fsSL --retry 3 --max-time 300 --proto '=https' "$2" -o "$work/archive"
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum <"$work/archive")
  else
    actual=$(shasum -a 256 <"$work/archive")
  fi
  if [ "${actual%% *}" != "$3" ]; then echo "Invalid $name download" >&2; exit 1; fi
  mkdir "$work/$name"
  tar xf "$work/archive" -C "$work/$name" --strip-components=1
  mv "$work/$name" "$dest/"
}
fetch go-1.27.5 "https://go.dev/dl/go1.27.5.$go.tar.gz" "$go_sum"
fetch zig-0.16.0 "https://ziglang.org/download/0.16.0/zig-$zig-0.16.0.tar.xz" "$zig_sum"
sh cli/go.sh mod download
