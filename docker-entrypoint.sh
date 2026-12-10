#!/bin/sh
set -eu

# 容器启动入口脚本：
# 0. 当首参数以 '-' 开头时自动补全执行 `/app/webdesk-backend "$@"`；
#    对于 `--init-env` / `--help` / `--version` / `--healthcheck` 等无需访问 `/app/data` 的离线 CLI 子命令，
#    跳过 `/app/data` 初始化与权限检查并直接执行；其中 root 执行 `--init-env` 时自动对齐输出目录属主 UID:GID
#    （避免 `0600` 的 `.env` 归属 root:root 导致非 root 宿主机用户无权读取），
#    root 执行 `--healthcheck` 时同样通过 `setpriv` 降权至 `webdesk (1000:1000)`；
# 1. 根据 UPLOAD_DIR（默认 /app/data/uploads）与 DATABASE_URL 动态推导数据目录、SQLite DB 文件前缀
#    以及同级上传暂存目录 .<basename>_tmp（例如 /app/data/.uploads_tmp）；
# 2. 当以默认 root (UID 0) 启动时，兼容 cap_drop: ALL + cap_add: [CHOWN, SETUID, SETGID]（无 DAC_OVERRIDE），
#    防符号链接穿透初始化并修复上述全部目录与 SQLite 数据库文件（含 -wal / -shm / -journal）属主为 1000:1000，
#    随后通过 setpriv (--inh-caps=-all) 彻底降权并清空继承能力集，以非特权账号 webdesk (1000:1000) 运行主进程；
# 3. 当直接以非 root 身份（如 user: "1000:1000" 或 runtime-rootless 镜像）启动时，
#    自动预检数据目录、上传目录、暂存目录与数据库文件的读写执行权限，失败时输出明确修复指令并退出。

init_env_target_path() {
  shift 2
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --out=*)
        printf '%s' "${1#--out=}"
        return 0
        ;;
      --out)
        if [ "$#" -ge 2 ]; then
          printf '%s' "$2"
          return 0
        fi
        ;;
      --port|--origin)
        if [ "$#" -ge 2 ]; then
          shift
        fi
        ;;
      -*) ;;
      *)
        printf '%s' "$1"
        return 0
        ;;
    esac
    shift
  done
  printf '%s' ".env"
}

if [ "$#" -gt 0 ] && [ "${1#-}" != "$1" ]; then
  set -- /app/webdesk-backend "$@"
fi

case "${1:-}" in
  /app/webdesk-backend|webdesk-backend)
    case "${2:-}" in
      --init-env)
        if [ "$(id -u)" = "0" ]; then
          _init_env_out="$(init_env_target_path "$@")"
          if [ -e "$_init_env_out" ]; then
            _probe="$_init_env_out"
          else
            _probe="$(dirname -- "$_init_env_out")"
            while [ ! -e "$_probe" ]; do
              _next="$(dirname -- "$_probe")"
              if [ "$_next" = "$_probe" ]; then
                break
              fi
              _probe="$_next"
            done
          fi
          _owner="$(stat -c '%u:%g' -- "$_probe" 2>/dev/null || echo '0:0')"
          _uid="${_owner%%:*}"
          _gid="${_owner#*:}"
          case "$_uid" in
            ""|*[!0-9]*) _uid="" ;;
          esac
          case "$_gid" in
            ""|*[!0-9]*) _gid="" ;;
          esac
          if [ -n "$_uid" ] && [ -n "$_gid" ]; then
            if [ "$_uid" != "0" ]; then
              exec setpriv --reuid="$_uid" --regid="$_gid" --clear-groups --inh-caps=-all -- "$@"
            elif [ "$_gid" != "0" ]; then
              _probe_mode="$(stat -c '%A' -- "$_probe" 2>/dev/null || echo '')"
              _keep_group_read="0"
              case "$_probe_mode" in
                ?????w*) _keep_group_read="1" ;;
                ????r*)
                  if [ -f "$_probe" ]; then
                    _keep_group_read="1"
                  fi
                  ;;
              esac
              if [ "$_keep_group_read" = "1" ]; then
                _rc=0
                setpriv --reuid=0 --regid="$_gid" --clear-groups --inh-caps=-all -- "$@" || _rc=$?
                if [ "$_rc" -eq 0 ] && [ -f "$_init_env_out" ] && [ ! -L "$_init_env_out" ]; then
                  chmod 0640 -- "$_init_env_out" 2>/dev/null || true
                fi
                exit "$_rc"
              fi
              exec setpriv --reuid=0 --regid="$_gid" --clear-groups --inh-caps=-all -- "$@"
            fi
          fi
        fi
        exec "$@"
        ;;
      --healthcheck)
        if [ "$(id -u)" = "0" ]; then
          exec setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- "$@"
        fi
        exec "$@"
        ;;
      --help|-h|--version|-V)
        exec "$@"
        ;;
    esac
    ;;
esac

strip_trailing_slashes() {
  _val="$1"
  while [ "${#_val}" -gt 1 ] && [ "${_val%/}" != "$_val" ]; do
    _val="${_val%/}"
  done
  printf '%s' "$_val"
}

safe_find_path() {
  case "$1" in
    -*) printf './%s' "$1" ;;
    *)  printf '%s' "$1" ;;
  esac
}

derive_db_path() {
  _url="${1:-sqlite:/app/data/webdesk.db?mode=rwc}"
  case "$_url" in
    sqlite://*) _raw="${_url#sqlite://}" ;;
    sqlite:*)   _raw="${_url#sqlite:}" ;;
    *)          _raw="$_url" ;;
  esac
  # 必须在剥离 ? 查询串前识别 mode=memory 与 file::memory:，否则 ?mode=memory 分支会变成死代码
  case "$_raw" in
    ""|":memory:"|":memory:"\?*|file::memory:*|*"?mode=memory"*|*"&mode=memory"*)
      printf '%s' ""
      return 0
      ;;
  esac
  # 剥离 SQLite URI 风格的 file: 前缀（例如 sqlite:file:/app/data/webdesk.db?mode=rwc）
  case "$_raw" in
    file://*) _raw="${_raw#file://}" ;;
    file:*)   _raw="${_raw#file:}" ;;
  esac
  # 剥离 ?mode=rwc 等查询串
  _raw="${_raw%%\?*}"
  case "$_raw" in
    ""|":memory:"|file::memory:*)
      printf '%s' ""
      ;;
    *)
      printf '%s' "$_raw"
      ;;
  esac
}

UPLOAD_DIR_EFF="$(strip_trailing_slashes "${UPLOAD_DIR:-/app/data/uploads}")"
UPLOAD_PARENT_DIR="$(dirname -- "$UPLOAD_DIR_EFF")"
UPLOAD_BASENAME="$(basename -- "$UPLOAD_DIR_EFF")"
if [ -z "$UPLOAD_BASENAME" ] || [ "$UPLOAD_BASENAME" = "/" ] || [ "$UPLOAD_BASENAME" = "." ]; then
  UPLOAD_BASENAME="uploads"
fi
if [ "$UPLOAD_PARENT_DIR" = "/" ]; then
  UPLOAD_TMP_DIR="/.${UPLOAD_BASENAME}_tmp"
else
  UPLOAD_TMP_DIR="${UPLOAD_PARENT_DIR}/.${UPLOAD_BASENAME}_tmp"
fi

DB_FILE_PATH="$(derive_db_path "${DATABASE_URL:-sqlite:/app/data/webdesk.db?mode=rwc}")"
if [ -n "$DB_FILE_PATH" ]; then
  DATA_DIR_EFF="$(strip_trailing_slashes "$(dirname -- "$DB_FILE_PATH")")"
else
  DATA_DIR_EFF="$(strip_trailing_slashes "$UPLOAD_PARENT_DIR")"
fi

print_permission_remediation() {
  echo "[docker-entrypoint] 建议在宿主机数据目录执行以下命令修复权限基线后重试：" >&2
  echo "  find ./data -type d -exec chmod 755 {} + && find ./data -type f -exec chmod 644 {} + && chown -R 1000:1000 ./data" >&2
  echo "[docker-entrypoint] 当前容器推导路径：DATA_DIR=${DATA_DIR_EFF} UPLOAD_DIR=${UPLOAD_DIR_EFF} UPLOAD_TMP_DIR=${UPLOAD_TMP_DIR} DB_FILE=${DB_FILE_PATH:-<memory>}" >&2
}

ensure_dir_root() {
  _dir="$1"
  _label="$2"
  if [ ! -d "$_dir" ]; then
    if ! mkdir -p -- "$_dir" 2>/dev/null; then
      if ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- mkdir -p -- "$_dir"; then
        echo "[docker-entrypoint] ERROR: 无法创建${_label} ${_dir}（root 与 webdesk 身份均失败，请检查挂载卷权限或是否误设为只读）。" >&2
        print_permission_remediation
        exit 1
      fi
    fi
  fi

  if [ -d "$_dir" ] && [ ! -L "$_dir" ]; then
    _owner="$(stat -c '%u:%g' -- "$_dir" 2>/dev/null || echo 'unknown')"
    if [ "$_owner" != "1000:1000" ]; then
      if ! chown -h webdesk:webdesk -- "$_dir"; then
        echo "[docker-entrypoint] ERROR: 无法将${_label} ${_dir} 属主从 ${_owner} 修正为 1000:1000（容器可能缺少 CHOWN 能力或挂载卷为只读/不支持 chown）。" >&2
        print_permission_remediation
        exit 1
      fi
    fi
  fi
}

verify_tree_as_webdesk() {
  _dir="$1"
  _label="$2"
  _find_dir="$(safe_find_path "$_dir")"
  # shellcheck disable=SC2016
  if ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- sh -c '[ -r "$1" ] && [ -w "$1" ] && [ -x "$1" ]' _ "$_dir"; then
    echo "[docker-entrypoint] ERROR: webdesk (1000:1000) 无法读写或进入${_label} ${_dir}（常见原因：宿主机目录权限过严如 0700 或属主仍为 root）。" >&2
    print_permission_remediation
    exit 1
  fi

  if ! _non_webdesk="$(setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- find "$_find_dir" \( ! -uid 1000 -o ! -gid 1000 \) -print -quit 2>&1)"; then
    _err_line="$(printf '%s\n' "$_non_webdesk" | head -n 1)"
    echo "[docker-entrypoint] ERROR: webdesk (1000:1000) 无法完整遍历${_label} ${_dir} 子目录，存在不可访问的受限子目录（首条错误: ${_err_line:-unknown}）。" >&2
    print_permission_remediation
    exit 1
  elif [ -n "$_non_webdesk" ]; then
    _err_line="$(printf '%s\n' "$_non_webdesk" | head -n 1)"
    echo "[docker-entrypoint] ERROR: ${_label} ${_dir} 下仍存在非 1000:1000 条目（例如: ${_err_line}），但无 DAC_OVERRIDE 无法由容器内修正。" >&2
    print_permission_remediation
    exit 1
  fi

  if ! _inaccessible="$(setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- find "$_find_dir" \( -type d \( ! -readable -o ! -writable -o ! -executable \) -o -type f ! -readable \) -print -quit 2>&1)"; then
    _err_line="$(printf '%s\n' "$_inaccessible" | head -n 1)"
    echo "[docker-entrypoint] ERROR: webdesk (1000:1000) 校验${_label} ${_dir} 目录与文件访问权限时遍历失败（首条错误: ${_err_line:-unknown}）。" >&2
    print_permission_remediation
    exit 1
  elif [ -n "$_inaccessible" ]; then
    _err_line="$(printf '%s\n' "$_inaccessible" | head -n 1)"
    echo "[docker-entrypoint] ERROR: webdesk (1000:1000) 对${_label} 下条目缺少必要访问权限（例如: ${_err_line}）。" >&2
    print_permission_remediation
    exit 1
  fi
}

fix_tree_ownership_root() {
  _dir="$1"
  _label="$2"
  if [ -L "$_dir" ]; then
    return 0
  fi

  if [ ! -d "$_dir" ]; then
    # 在无 DAC_OVERRIDE 且父数据目录为 0700 (1000:1000) 时，root 侧 `[ ! -d "$_dir" ]` 会为真；
    # 不可直接静默跳过，需以 webdesk (1000:1000) 身份复查该目录是否存在并验证其目录树与文件可访问性。
    if setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- test -d "$_dir"; then
      if setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- test -L "$_dir"; then
        return 0
      fi
      echo "[docker-entrypoint] WARN: root（无 DAC_OVERRIDE）无法直接查看${_label} ${_dir}（父目录可能为 0700），正在以 webdesk (1000:1000) 身份校验目录与文件可访问性..." >&2
      verify_tree_as_webdesk "$_dir" "$_label"
      echo "[docker-entrypoint] WARN: webdesk (1000:1000) 对${_label} ${_dir} 及全部子条目均具备正常访问权限且属主一致，继续启动（建议将宿主机目录权限调整为 0755 以消除此警告）。" >&2
    fi
    return 0
  fi

  _find_dir="$(safe_find_path "$_dir")"
  # 在无 DAC_OVERRIDE 容器中，若子目录为 1000:1000 且权限位为 0700，root 遍历会报 Permission denied。
  # 因此将 find 置于显式错误处理块中：优先修正可见条目，若遍历受限则切换 webdesk 身份验证实际可用性与属主一致性。
  if ! find "$_find_dir" -mindepth 1 \( ! -uid 1000 -o ! -gid 1000 \) -exec chown -h webdesk:webdesk -- {} +; then
    echo "[docker-entrypoint] WARN: root（无 DAC_OVERRIDE）遍历${_label} ${_dir} 遇到受限目录权限，正在以 webdesk (1000:1000) 身份复检可访问性..." >&2
    verify_tree_as_webdesk "$_dir" "$_label"
    echo "[docker-entrypoint] WARN: webdesk (1000:1000) 对${_label} ${_dir} 及全部子条目均具备正常访问权限且属主一致，继续启动（建议将宿主机目录权限调整为 0755 以消除此警告）。" >&2
  fi
}

check_dir_writable_as_webdesk() {
  _dir="$1"
  _label="$2"
  # shellcheck disable=SC2016
  if ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- sh -c '[ -r "$1" ] && [ -w "$1" ] && [ -x "$1" ]' _ "$_dir"; then
    echo "[docker-entrypoint] ERROR: 降权预检失败：webdesk (1000:1000) 对${_label} ${_dir} 缺少读写执行权限。" >&2
    print_permission_remediation
    exit 1
  fi
}

ensure_dir_nonroot() {
  _dir="$1"
  _label="$2"
  if [ ! -d "$_dir" ]; then
    if ! mkdir -p -- "$_dir" 2>/dev/null; then
      echo "[docker-entrypoint] ERROR: 当前非 root 用户 ($(id -u):$(id -g)) 无法创建${_label} ${_dir}。" >&2
      print_permission_remediation
      exit 1
    fi
  fi
  if ! [ -r "$_dir" ] || ! [ -w "$_dir" ] || ! [ -x "$_dir" ]; then
    echo "[docker-entrypoint] ERROR: 当前非 root 用户 ($(id -u):$(id -g)) 对${_label} ${_dir} 缺少读写执行权限（[ -r ] && [ -w ] && [ -x ] 失败）。" >&2
    print_permission_remediation
    exit 1
  fi
}

if [ "$(id -u)" = "0" ]; then
  ensure_dir_root "$DATA_DIR_EFF" "数据目录"
  if [ "$UPLOAD_PARENT_DIR" != "$DATA_DIR_EFF" ]; then
    ensure_dir_root "$UPLOAD_PARENT_DIR" "上传父目录"
  fi
  ensure_dir_root "$UPLOAD_DIR_EFF" "上传目录"
  ensure_dir_root "$UPLOAD_TMP_DIR" "上传暂存目录"

  fix_tree_ownership_root "$UPLOAD_DIR_EFF" "上传目录"
  fix_tree_ownership_root "$UPLOAD_TMP_DIR" "上传暂存目录"

  if [ -n "$DB_FILE_PATH" ]; then
    for db_file in "$DB_FILE_PATH" "${DB_FILE_PATH}-wal" "${DB_FILE_PATH}-shm" "${DB_FILE_PATH}-journal"; do
      if [ -e "$db_file" ] && [ ! -L "$db_file" ]; then
        DB_OWNER="$(stat -c '%u:%g' -- "$db_file" 2>/dev/null || echo 'unknown')"
        if [ "$DB_OWNER" != "1000:1000" ]; then
          if ! chown -h webdesk:webdesk -- "$db_file"; then
            echo "[docker-entrypoint] ERROR: 无法将 SQLite 文件 ${db_file} 属主从 ${DB_OWNER} 修正为 1000:1000。" >&2
            print_permission_remediation
            exit 1
          fi
        fi
      fi
      if setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- test -e "$db_file" && \
         ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- test -L "$db_file"; then
        # shellcheck disable=SC2016
        if ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- sh -c '[ -r "$1" ] && [ -w "$1" ]' _ "$db_file"; then
          echo "[docker-entrypoint] ERROR: 降权预检失败：webdesk (1000:1000) 对 SQLite 文件 ${db_file} 缺少读写权限。" >&2
          print_permission_remediation
          exit 1
        fi
      fi
    done
  fi

  check_dir_writable_as_webdesk "$DATA_DIR_EFF" "数据目录"
  if [ "$UPLOAD_PARENT_DIR" != "$DATA_DIR_EFF" ]; then
    check_dir_writable_as_webdesk "$UPLOAD_PARENT_DIR" "上传父目录"
  fi
  check_dir_writable_as_webdesk "$UPLOAD_DIR_EFF" "上传目录"
  check_dir_writable_as_webdesk "$UPLOAD_TMP_DIR" "上传暂存目录"

  exec setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- "$@"
fi

# 非 root 直接启动分支（如 compose user: "1000:1000" 或 runtime-rootless 镜像）
ensure_dir_nonroot "$DATA_DIR_EFF" "数据目录"
if [ "$UPLOAD_PARENT_DIR" != "$DATA_DIR_EFF" ]; then
  ensure_dir_nonroot "$UPLOAD_PARENT_DIR" "上传父目录"
fi
ensure_dir_nonroot "$UPLOAD_DIR_EFF" "上传目录"
ensure_dir_nonroot "$UPLOAD_TMP_DIR" "上传暂存目录"

if [ -n "$DB_FILE_PATH" ]; then
  for db_file in "$DB_FILE_PATH" "${DB_FILE_PATH}-wal" "${DB_FILE_PATH}-shm" "${DB_FILE_PATH}-journal"; do
    if [ -e "$db_file" ] && [ ! -L "$db_file" ]; then
      if ! [ -r "$db_file" ] || ! [ -w "$db_file" ]; then
        echo "[docker-entrypoint] ERROR: 当前非 root 用户 ($(id -u):$(id -g)) 对 SQLite 文件 ${db_file} 缺少读写权限。" >&2
        print_permission_remediation
        exit 1
      fi
    fi
  done
fi

exec "$@"
