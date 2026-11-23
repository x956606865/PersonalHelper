// SHA-256 values from the upstream release assets. Linux musl binaries also run on glibc hosts.
export const astReleaseVersion='0.51.3';
const digests={
  'app-aarch64-unknown-linux-musl':'9398d5c057aa9638a67f9fbe75ebe2c68ebce7bce90e65db288e9b11ba6a7b59',
  'app-x86_64-unknown-linux-musl':'eb8eb81d91cc7a90284068bc69ed0c2427174ba6d3ac60139cf4018d7641e6c6',
  'app-aarch64-apple-darwin':'7954eab1e2803d1485f263377be7f359db6d3915312b5d773cd575eb009330b1',
  'app-x86_64-apple-darwin':'af04ed50179e51316a0139b8bb39502a3841d6c8e9fd9a4bac40987a8c7c3acd',
} as const;

export function astRelease(platform:string) {
  switch (platform) {
    case 'Linux aarch64': case 'Linux arm64': return 'app-aarch64-unknown-linux-musl';
    case 'Linux x86_64': return 'app-x86_64-unknown-linux-musl';
    case 'Darwin arm64': return 'app-aarch64-apple-darwin';
    case 'Darwin x86_64': return 'app-x86_64-apple-darwin';
  }
}

// Runs in the destination user's shell and receives only the verified executable on stdin.
export const receiveAstBinary=`set -eu
dir="$HOME/.local/bin"
mkdir -p "$dir"
file=$(mktemp "$dir/.ast-grep.XXXXXXXX")
trap 'rm -f "$file"' EXIT
cat > "$file"
chmod 755 "$file"
[ "$("$file" --version)" = 'ast-grep ${astReleaseVersion}' ]
mv -f "$file" "$dir/ast-grep"
printf '已安装 %s\\n' "$dir/ast-grep"`;

export function astReleaseArgs(asset:string,receiver:string[]) {
  if (!Object.hasOwn(digests,asset)) throw new Error('没有匹配此主机的官方版本。');
  const url='https://github.com/ast-grep/ast-grep/releases/download/'+astReleaseVersion+'/'+asset+'.zip';
  const download=`set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cd "$dir"
printf '下载 %s\\n' "$1"
/usr/bin/curl -q -fLsS --proto '=https' --proto-redir '=https' --retry 2 -o release.zip "$1"
printf '%s  release.zip\\n' "$2" | /usr/bin/shasum -a 256 -c -
/usr/bin/unzip -p release.zip ast-grep > ast-grep
shift 2
"$@" < ast-grep`;
  return ['-c',download,'--',url,digests[asset as keyof typeof digests],...receiver];
}
