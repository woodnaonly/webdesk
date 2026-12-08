#!/bin/sh
set -eu

# 当以默认 root (UID 0) 启动时，按需初始化并修复宿主机 Bind Mount 数据目录与 SQLite 数据库文件属主：
# 兼容 cap_drop: ALL + cap_add: [CHOWN, SETUID, SETGID]（无 DAC_OVERRIDE），且全程防符号链接穿透：
# 1. 先单独检查并 chown -h webdesk:webdesk /app/data 顶层目录；
# 2. 创建 /app/data/uploads（无 DAC_OVERRIDE 时回退以 webdesk 身份创建），并用 find + chown -h 仅修复非 1000:1000 属主条目
#    （覆盖管理员手动拷贝进子目录的 root 属主文件，同时不跟随任何符号链接，且正常重启零全量写 I/O 风暴）；
# 3. 逐个检查 /app/data/webdesk.db*（含 -wal / -shm / -journal）非软链文件属主，解决宿主机 root 恢复备份后的 SQLITE_READONLY 盲区；
# 4. 随后通过 setpriv (--inh-caps=-all) 彻底降权并清空继承能力集，以非特权账号 webdesk (1000:1000) 运行业务主进程。
if [ "$(id -u)" = "0" ]; then
  if [ ! -d /app/data ]; then
    mkdir -p /app/data
  fi

  if [ ! -L /app/data ] && [ "$(stat -c '%u:%g' /app/data)" != "1000:1000" ]; then
    chown -h webdesk:webdesk /app/data
  fi

  if [ ! -d /app/data/uploads ]; then
    mkdir -p /app/data/uploads 2>/dev/null \
      || setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- mkdir -p /app/data/uploads
  fi

  if [ -d /app/data/uploads ] && [ ! -L /app/data/uploads ]; then
    find /app/data/uploads -mindepth 0 \( ! -uid 1000 -o ! -gid 1000 \) -exec chown -h webdesk:webdesk {} +
  fi

  for db_file in /app/data/webdesk.db*; do
    if [ -e "$db_file" ] && [ ! -L "$db_file" ]; then
      if [ "$(stat -c '%u:%g' "$db_file")" != "1000:1000" ]; then
        chown -h webdesk:webdesk "$db_file"
      fi
    fi
  done

  exec setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- "$@"
fi

exec "$@"
