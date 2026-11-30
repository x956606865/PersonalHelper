// Run on the pane's host. Only standard HTTP include layouts are managed; the main
// configuration and all site files created outside this panel remain user-owned.
export const nginxShell = String.raw`
set -eu
PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
export PATH LC_ALL=C
fail() { printf '%s\n' "$*" >&2; exit 1; }
mode=$1
domain=$2
port=$3
upstream=$4
expected=$5
elevation=$6
root=$7
spa=$8
certificate=$9
shift 9
key=$1
availability=$2
route_prefix=$3
route_upstream=$4
route_mode=$5
shift 5

marker='# Managed by reiPanel Nginx'
disabled_marker='# Disabled by reiPanel Nginx'
is_disabled() { [ -f "$file" ] && [ "$(sed -n '2p' "$file")" = "$disabled_marker" ]; }
parse_site_file() {
  target_file=$1
  state=enabled
  if [ -f "$target_file" ] && [ "$(sed -n '2p' "$target_file")" = "$disabled_marker" ]; then state=disabled; fi
  (if [ "$state" = disabled ]; then sed -n 's/^#| //p' "$target_file"; else cat "$target_file"; fi) | awk -v state="$state" 'function quoted(line){sub(/^[ \t]*[^ \t]+[ \t]+"/,"",line); sub(/";$/,"",line); return line}
       !port && /^[ \t]*listen [0-9]+/ {port=$2; sub(/;/,"",port)}
       $1=="location" { location=$2; path=$3 }
       $1=="proxy_pass" {
         target=$2; sub(/;$/,"",target)
         if(location=="/") proxy=target
         if(location=="^~") {prefix=path; route=target; strip=sub(/\/$/,"",route)}
       }
       /^    root "/ {root=quoted($0)}
       /try_files \$uri \$uri\/ \/index\.html;/ {spa="true"}
       /^    ssl_certificate "/ {cert=quoted($0)}
       /^    ssl_certificate_key "/ {key=quoted($0)}
       END {print port; print proxy; print root; print spa; print cert; print key; print state; print prefix; print route; print (strip?"strip":"keep")}'
}

cached_hit=false
case "$mode" in
  site|preview|logs|probe)
    if [ "$#" -ge 2 ] && [ -n "$1" ] && [ -d "$1" ] && [ -n "$2" ]; then
      sites=$1
      logdir=$2
      issue=''
      cached_hit=true
    fi;;
esac

if [ "$cached_hit" = false ]; then
if ! binary=$(command -v nginx); then
  [ "$mode" = status ] || fail '当前主机未安装 Nginx。'
  prefix=''
  if [ "$(id -u)" != 0 ]; then prefix='sudo '; fi
  install=''
  if command -v brew >/dev/null; then install='brew install nginx'
  elif [ -z "$prefix" ] || command -v sudo >/dev/null; then
    if command -v apt-get >/dev/null; then install="$prefix"'apt-get update && '"$prefix"'apt-get install -y nginx'
    elif command -v apk >/dev/null; then install="$prefix"'apk add nginx'
    elif command -v dnf >/dev/null; then install="$prefix"'dnf install -y nginx'
    elif command -v yum >/dev/null; then install="$prefix"'yum install -y nginx'; fi
  fi
  printf 'missing\0%s' "$install"
  exit
fi

build=$("$binary" -V 2>&1)
flag() { printf '%s\n' "$build" | sed -n "s#.* --$1=\([^ ]*\).*#\1#p"; }
base=$(flag prefix)
[ -n "$base" ] || base=/usr/local/nginx
config=$(flag conf-path)
[ -n "$config" ] || config=conf/nginx.conf
case "$config" in /*) ;; *) config="$base/$config";; esac
version=$(printf '%s\n' "$build" | sed -n 's/^nginx version: //p')
nginx_processes() {
  if ps -A -o pid=,ppid=,uid=,args= 2>/dev/null; then return; fi
  [ -d /proc/self ] || fail '无法读取 Nginx 进程状态。'
  for entry in /proc/[0-9]*; do
    read -r comm < "$entry/comm" 2>/dev/null || continue
    [ "$comm" = nginx ] || continue
    meta=$(awk '/^PPid:/{p=$2} /^Uid:/{u=$2} END{print p,u}' "$entry/status" 2>/dev/null) || continue
    args=$(tr '\000' ' ' < "$entry/cmdline" 2>/dev/null) || continue
    printf '%s %s %s\n' "$(basename "$entry")" "$meta" "$args"
  done
}
processes=$(nginx_processes)
masters=$(printf '%s\n' "$processes" | awk '$4=="nginx:" && $5=="master" && $6=="process"')
workers() {
  awk -v parent="$1" '$2==parent && $4=="nginx:" && $5=="worker" && $6=="process" {print $1}'
}
running=false
[ -z "$masters" ] || running=true
# A custom prefix or config, or more than one master, makes the compiled defaults
# ambiguous. Display the detected binary but don't change an unrelated instance.
issue=''
unit=''
invocation=$masters
if [ "$running" = false ] && [ -d /run/systemd/system ] && command -v systemctl >/dev/null \
    && [ "$(systemctl show nginx.service -p LoadState --value 2>/dev/null)" = loaded ]; then
  unit=nginx.service
  invocation=$(systemctl show nginx.service -p ExecStart --value)
  case "$invocation" in *'argv[]='*/nginx' '*) ;; *) issue='nginx.service 使用自定义启动程序，无法确定活动配置。';; esac
fi
if [ "$(printf '%s\n' "$masters" | awk 'NF{n++} END{print n+0}')" -gt 1 ]; then
  issue='检测到多个 Nginx 主进程，无法确定要管理的实例。'
  config='多个实例'
else
  option() { printf '%s\n' "$invocation" | awk -v flag="$1" '{for(i=1;i<=NF;i++){if($i==flag){print $(i+1);exit} if(index($i,flag)==1 && length($i)>2){print substr($i,3);exit}}}'; }
  active_prefix=$(option -p)
  active_config=$(option -c)
  if [ -n "$active_prefix" ] && [ "$active_prefix" != "$base" ]; then
    issue='当前实例使用自定义 Nginx 前缀，无法通过标准站点目录管理。'
  fi
  if [ -n "$active_config" ]; then
    case "$active_config" in /*) ;; *) active_config="$(if [ -n "$active_prefix" ]; then printf %s "$active_prefix"; else printf %s "$base"; fi)/$active_config";; esac
    if [ "$config" != "$active_config" ]; then
      issue='当前实例使用自定义启动配置，无法通过标准站点目录管理。'
      config=$active_config
    fi
  fi
fi

# Recognize standard wildcard includes directly inside http, not stream/server.
# Tracking braces by line handles the stock Alpine, Debian, RHEL and brew layouts.
sites=''
if [ -r "$config" ] && [ -z "$issue" ]; then
  includes=$(awk '
    {sub(/#.*/,""); line=$0; sub(/^[ \t]+/,"",line)}
    depth==0 && line ~ /^http([ \t]*\{|[ \t]*$)/ {http=1}
    http && depth==1 && line ~ /^include[ \t]+/ {
      sub(/^include[ \t]+/,"",line); sub(/;.*/,"",line); gsub(/["\047]/,"",line); print line
    }
    {s=$0; depth+=gsub(/\{/,"",s)-gsub(/\}/,"",s); if(depth==0 && $0 ~ /}/)http=0}
  ' "$config")
  while IFS= read -r inc; do
    case "$inc" in */conf.d/'*.conf'|conf.d/'*.conf'|*/http.d/'*.conf'|http.d/'*.conf'|*/servers/'*'|servers/'*'|*/sites-enabled/'*'|sites-enabled/'*') ;; *) continue;; esac
    dir=$(dirname "$inc")
    case "$dir" in /*) ;; *) dir="$(dirname "$config")/$dir";; esac
    if [ -d "$dir" ]; then sites=$dir; break; fi
  done <<INCLUDES
$includes
INCLUDES
fi

if [ -z "$issue" ] && [ -z "$sites" ]; then
  issue="无法在 $config 的 http 块中找到可读的标准站点 include 目录。"
fi
logpath=$(flag http-log-path)
case "$logpath" in ''|/dev/*) if [ -d /var/log/nginx ]; then logpath=/var/log/nginx/access.log; else logpath=logs/access.log; fi;; esac
case "$logpath" in /*) ;; *) logpath="$base/$logpath";; esac
logdir=$(dirname "$logpath")
fi

if [ "$mode" = status ]; then
  printf 'installed\0%s\0%s\0%s\0%s\0' "$running" "$version" "$config" "$issue"
  first_file=''
  if [ -n "$sites" ]; then
    for file in "$sites"/reipanel-*.conf; do
      [ -f "$file" ] && [ ! -L "$file" ] && [ "$(head -n 1 "$file" 2>/dev/null)" = "$marker" ] || continue
      [ -n "$first_file" ] || first_file=$file
      name=$(basename "$file" .conf | sed 's/^reipanel-//')
      if is_disabled; then printf '%s\tdisabled\n' "$name"; else printf '%s\n' "$name"; fi
    done
  fi
  printf '\0%s\0%s\0' "$sites" "$logdir"
  if [ -z "$issue" ] && [ -n "$first_file" ]; then parse_site_file "$first_file"; fi
  exit
fi

[ -z "$issue" ] || fail "$issue"
file="$sites/reipanel-$domain.conf"
logbase="$logdir/reipanel-$domain"

check_owned() {
  [ ! -L "$file" ] || fail "站点文件是符号链接：$file"
  if [ -e "$file" ]; then
    [ -f "$file" ] && [ "$(head -n 1 "$file")" = "$marker" ] || fail "已有同名文件由其他工具管理：$file"
  fi
}
ca=''
case "$availability:$upstream:$route_upstream" in :https://*|::https://*)
  for candidate in /etc/ssl/certs/ca-certificates.crt /etc/ssl/cert.pem /etc/pki/tls/certs/ca-bundle.crt; do
    if [ -r "$candidate" ]; then ca=$candidate; break; fi
  done
  [ -n "$ca" ] || fail '当前主机缺少系统 CA 证书包，无法校验 HTTPS 上游证书。';;
esac
render_challenge() {
  printf '%s\n' '    location ^~ /.well-known/acme-challenge/ {' '        root /var/lib/reipanel/acme;' '        try_files $uri =404;' '    }'
}
render_proxy() {
  printf '%s\n' "    location $1 {" "        proxy_pass $2;" '        proxy_set_header Host $host;' \
    '        proxy_set_header X-Real-IP $remote_addr;' '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;' \
    '        proxy_set_header X-Forwarded-Proto $scheme;'
  if [ "$1" != / ]; then printf '%s\n' '        proxy_intercept_errors off;'; fi
  if [ -n "$ca" ]; then
    printf '%s\n' '        proxy_ssl_server_name on;' '        proxy_ssl_verify on;' \
      "        proxy_ssl_trusted_certificate $ca;" '        proxy_ssl_verify_depth 5;'
  fi
  printf '%s\n' '    }'
}
render_active() {
  listen=$port
  [ -z "$certificate" ] || listen="$port ssl"
  printf '%s\n' "$marker" 'server {' "    listen $listen;" "    server_name $domain;" \
    "    access_log \"$logbase.access.log\";" "    error_log \"$logbase.error.log\";"
  if [ -n "$certificate" ]; then
    printf '%s\n' "    ssl_certificate \"$certificate\";" "    ssl_certificate_key \"$key\";"
  fi
  if [ -z "$certificate" ]; then render_challenge; fi
  if [ -n "$root" ]; then
    printf '%s\n' "    root \"$root\";" '    index index.html;'
    if [ "$spa" = true ]; then
      printf '%s\n' '    location ~* \.(?:js|mjs|cjs|map|css|json|wasm|png|jpe?g|gif|ico|svg|webp|avif|woff2?|ttf|otf|eot|pdf|txt|xml|webmanifest|mp[34]|webm)$ {' \
        '        try_files $uri =404;' '    }' '    location / {' '        try_files $uri $uri/ /index.html;' '    }'
    else
      printf '%s\n' '    location / {' '        try_files $uri $uri/ =404;' '    }'
    fi
    if [ -n "$route_prefix" ]; then
      target=$route_upstream
      if [ "$route_mode" = strip ]; then target="$target/"; fi
      bare_prefix=$(printf %s "$route_prefix" | sed 's:/$::')
      render_proxy "= $bare_prefix" "$target"
      render_proxy "^~ $route_prefix" "$target"
    fi
  else render_proxy / "$upstream"; fi
  printf '%s\n' '}'
  if [ -n "$certificate" ]; then
    https_host=$domain
    [ "$port" = 443 ] || https_host="$domain:$port"
    printf '%s\n' '' 'server {' '    listen 80;' "    server_name $domain;"
    render_challenge
    printf '%s\n' '    location / {' "        return 308 https://$https_host\$request_uri;" '    }' '}'
  fi
}
# Keep the original snippet inside the same atomic file as the disabled vhosts.
# Only listener identity, logs and HTTP-01 stay live. No upstream is resolved.
disable_config() {
  awk -v marker="$marker" -v disabled="$disabled_marker" -v domain="$domain" '
    BEGIN { print marker; print disabled }
    { print "#| " $0 }
    /^server \{$/ { block=1; named=0; listener=0; servers++; stub=stub "server {\n"; next }
    block && $1=="server_name" && $2==domain ";" { named=1 }
    block && $1=="listen" { listener=1 }
    block && /^[ \t]+(listen|server_name|ssl_certificate|ssl_certificate_key|access_log|error_log)[ \t]+/ { stub=stub $0 "\n"; next }
    block && /^    location \^~ \/\.well-known\/acme-challenge\/ \{$/ { challenge=1 }
    challenge { stub=stub $0 "\n"; if ($0=="    }") challenge=0; next }
    block && /^}$/ { if (!named || !listener) exit 1; stub=stub "    location / { return 503; }\n}\n"; block=0 }
    END { if (!servers || block || challenge) exit 1; printf "%s", stub }
  '
}
saved_config() {
  if is_disabled; then sed -n 's/^#| //p' "$file"; else cat "$file"; fi
}
render() {
  case "$availability" in
    disable)
      [ -f "$file" ] && ! is_disabled || fail '站点状态已变化，请刷新。'
      disable_config < "$file" || fail '无法读取原站点配置。';;
    enable)
      is_disabled || fail '站点状态已变化，请刷新。'
      saved_config;;
    '')
      if is_disabled; then render_active | disable_config; else render_active; fi;;
    *) fail '未知站点状态。';;
  esac
}
check_owned
case "$mode" in
  preview)
    if [ -f "$file" ]; then cat "$file"; fi
    printf '\0'; render; exit;;
  site)
    [ -f "$file" ] || fail '站点已不存在，请刷新。'
    parse_site_file "$file"
    exit;;
  logs)
    [ -f "$file" ] || fail '站点已不存在，请刷新。'
    channel=$port
    logfile="$logbase.$channel.log"
    if [ -x "$(dirname "$logfile")" ] && [ ! -e "$logfile" ]; then fail '当前站点尚未生成此日志。'; fi
    if [ -r "$logfile" ]; then
      lines=$(tail -c 65536 "$logfile")
    else
      command -v sudo >/dev/null || fail '当前账号没有日志读取权限，主机未安装 sudo。'
      if [ "$elevation" = password ]; then lines=$(sudo -S -p '' -- tail -c 65536 "$logfile")
      else lines=$(sudo -n -- tail -c 65536 "$logfile"); fi
    fi
    printf '%s' "$lines" | tail -n 100
    exit;;
  probe)
    [ -f "$file" ] || fail '请先应用站点配置。'
    scheme=http
    if grep -q '^    ssl_certificate ' "$file"; then scheme=https; fi
    if command -v curl >/dev/null; then
      result=$(curl --noproxy '*' --max-time 8 -isS --resolve "$domain:$port:127.0.0.1" "$scheme://$domain:$port/" | head -c 4096)
    elif [ "$scheme" = https ]; then fail '测试 HTTPS 站点需要主机安装 curl。'
    elif command -v busybox >/dev/null && busybox nc --help 2>&1 | grep -q -- '-e PROG'; then
      # BusyBox attaches the connected socket to this fixed client's stdin and
      # stdout. The HTTP request is sent once and the bounded reply comes out on
      # stderr (the parent pipe). The peer cannot supply or select a command.
      result=$(busybox timeout 8 busybox nc -w 8 127.0.0.1 "$port" -e sh -c '
        printf "GET / HTTP/1.0\r\nHost: %s\r\nConnection: close\r\n\r\n" "$1"
        head -c 4096 >&2
      ' -- "$domain" 2>&1) || fail '请求未在 8 秒内完成，或目标端口无法连接。'
    else fail '测试请求需要 curl 或带 nc 的 BusyBox。'; fi
    [ -n "$result" ] || fail '未收到 HTTP 响应。请检查站点的监听端口。'
    printf '%s\n' "$result"; exit;;
  apply) ;;
  *) fail '未知操作。';;
esac

user=$(id -u)
owner=$(printf '%s\n' "$masters" | awk 'NF {print $3; exit}')
privileged=false
if [ "$(id -u)" != 0 ] && { [ ! -w "$sites" ] || [ -n "$unit" ] || { [ -n "$owner" ] && [ "$user" != "$owner" ]; }; }; then privileged=true; fi
if [ "$privileged" = true ]; then
  command -v sudo >/dev/null || fail '需要管理员权限，但当前主机没有 sudo。'
  if [ "$elevation" = tty ]; then sudo -v || exit 1
  elif ! sudo -n true 2>/dev/null; then printf 'sudoRequired\0'; exit; fi
  # Run validation and rollback under the same elevated process; if the user
  # closes the PTY, restoring the file cannot depend on a surviving sudo ticket.
  exec sudo -n /bin/sh -c "$1" -- apply "$domain" "$port" "$upstream" "$expected" "$elevation" "$root" "$spa" "$certificate" "$key" "$availability" "$route_prefix" "$route_upstream" "$route_mode" '' "$binary" "$config"
fi
if [ "$#" -gt 1 ]; then
  [ "$binary" -ef "$2" ] && [ "$config" = "$3" ] || fail '提权后 Nginx 配置入口已变化，请刷新。'
fi
# A single transaction owns the sequence of replacing, testing, activating and
# restoring a snippet. It must exclude writers for other sites in this same config.
lock="$sites/.reipanel-nginx-lock"
if ! mkdir -m 700 "$lock"; then
  [ -d "$lock" ] || fail "无法创建配置锁，请检查目录权限：$sites"
  owner=$(cat "$lock/owner" 2>/dev/null || true)
  fail "站点配置已锁定：$lock（操作进程与站点：$owner）。请先确认进程是否已结束，并检查 previous 备份后再处理残留锁。"
fi
restore=false
reloading=false
existed=false
cleanup() {
  code=$?
  trap - EXIT
  trap '' HUP INT TERM
  if [ "$restore" = true ]; then
    if [ "$existed" = true ]; then mv -f "$lock/previous" "$file" || fail "恢复配置失败，原文件备份保留在 $lock/previous，请先恢复 $file 再处理锁目录。"
    else rm -f "$file" || fail "撤销新站点失败，请核对 $file 后再处理锁目录 $lock。"; fi
    if [ "$reloading" = true ] && nginx_processes | awk -v pid="$master" '$1==pid && $4=="nginx:" && $5=="master" {found=1} END{exit !found}'; then
      kill -HUP "$master" || { echo '已恢复原文件，但未能通知 Nginx 重载。' >&2; code=1; }
    fi
  fi
  rm -f "$lock/previous" "$lock/candidate" "$lock/expected" "$lock/owner"
  rmdir "$lock"
  exit "$code"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
printf '%s %s\n' "$$" "$domain" > "$lock/owner"
check_owned
printf '%s' "$expected" | tee "$lock/expected" >/dev/null
if [ -f "$file" ]; then
  cmp -s "$file" "$lock/expected" || fail '配置在预览后已变化，请重新预览。'
  cp -p "$file" "$lock/previous"
  existed=true
else
  [ -z "$expected" ] || fail '站点在预览后已移除，请重新预览。'
fi
# Enabling restores the stored site, even if another panel has edited its root.
if [ "$availability" = enable ] && is_disabled; then
  root=$(saved_config | sed -n 's/^    root "\(.*\)";$/\1/p')
fi
if [ -n "$root" ] && [ "$availability" != disable ]; then
  [ -d "$root" ] || fail "站点根目录不存在：$root"
  [ -f "$root/index.html" ] || fail "站点根目录缺少 index.html：$root"
fi
render > "$lock/candidate"
chmod 644 "$lock/candidate"
restore=true
mv -f "$lock/candidate" "$file"
diagnostics=$("$binary" -t -c "$config" 2>&1) || fail "$diagnostics"
if printf '%s' "$diagnostics" | grep -F "conflicting server name \"$domain\"" >/dev/null; then fail "$diagnostics"; fi
if [ "$running" = true ]; then
  master=$(printf '%s\n' "$masters" | awk '{print $1}')
  previous=$(printf '%s\n' "$processes" | workers "$master")
  reloading=true
  kill -HUP "$master"
  # nginx -s reload only confirms signal delivery; a busy listen port can still
  # prevent the master from starting new workers even after a successful -t.
  accepted=false
  attempt=0
  while [ "$attempt" -lt 25 ]; do
    current=$(nginx_processes | workers "$master")
    for pid in $current; do
      if ! printf '%s\n' "$previous" | grep -Fx "$pid" >/dev/null; then accepted=true; break; fi
    done
    [ "$accepted" = false ] || break
    attempt=$((attempt+1)); sleep 0.2
  done
  [ "$accepted" = true ] || fail '配置检查通过，但 Nginx 主进程未启动新工作进程，已取消本次修改。请检查监听端口占用和错误日志。'
elif [ -n "$unit" ]; then systemctl start "$unit"
else "$binary"; fi
restore=false
if [ "$elevation" = tty ]; then printf '%s\n' "$diagnostics"
else printf 'ok\0%s' "$diagnostics"; fi
`;
