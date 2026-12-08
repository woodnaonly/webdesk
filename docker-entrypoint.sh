#!/bin/sh
set -eu

# 当以默认 root (UID 0) 启动时，按需初始化并修复宿主机 Bind Mount 数据目录与 SQLite 数据库文件属主：
# 兼容 cap_drop: ALL + cap_add: [CHOWN, SETUID, SETGID]（无 DAC_OVERRIDE），且全程防符号链接穿透：
# 1. 先单独检查并 chown -h webdesk:webdesk /app/data 顶层目录；
# 2. 创建 /app/data/uploads（无 DAC_OVERRIDE 时回退以 webdesk 身份创建），先修正顶层目录属主，
#    再以容错方式递归修正非 1000:1000 条目；若因宿主机目录模式过严（如 0700 且无 DAC_OVERRIDE）导致
#    root 无法遍历，则改用 webdesk 身份探测可读/可写/属主状态并输出明确排障命令；
# 3. 逐个检查 /app/data/webdesk.db*（含 -wal / -shm / -journal）非软链文件属主，解决宿主机 root 恢复备份后的 SQLITE_READONLY 盲区；
# 4. 随后通过 setpriv (--inh-caps=-all) 彻底降权并清空继承能力集，以非特权账号 webdesk (1000:1000) 运行业务主进程。

print_permission_remediation() {
  echo "[docker-entrypoint] 建议在宿主机数据目录执行以下命令修复权限基线后重试：" >&2
  echo "  find ./data -type d -exec chmod 755 {} + && find ./data -type f -exec chmod 644 {} + && chown -R 1000:1000 ./data" >&2
}

if [ "$(id -u)" = "0" ]; then
  if [ ! -d /app/data ]; then
    if ! mkdir -p /app/data; then
      echo "[docker-entrypoint] ERROR: 无法创建数据目录 /app/data，请检查挂载卷权限或是否误设为只读。" >&2
      print_permission_remediation
      exit 1
    fi
  fi

  if [ ! -L /app/data ]; then
    DATA_OWNER="$(stat -c '%u:%g' /app/data 2>/dev/null || echo 'unknown')"
    if [ "$DATA_OWNER" != "1000:1000" ]; then
      if ! chown -h webdesk:webdesk /app/data; then
        echo "[docker-entrypoint] ERROR: 无法将 /app/data 属主从 ${DATA_OWNER} 修正为 1000:1000（容器可能缺少 CHOWN 能力或挂载卷为只读/不支持 chown）。" >&2
        print_permission_remediation
        exit 1
      fi
    fi
  fi

  if [ ! -d /app/data/uploads ]; then
    if ! mkdir -p /app/data/uploads 2>/dev/null; then
      if ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- mkdir -p /app/data/uploads; then
        echo "[docker-entrypoint] ERROR: 无法创建上传目录 /app/data/uploads（root 与 webdesk 身份均失败，请检查 /app/data 权限位与挂载卷可写性）。" >&2
        print_permission_remediation
        exit 1
      fi
    fi
  fi

  if [ -d /app/data/uploads ] && [ ! -L /app/data/uploads ]; then
    UPLOADS_OWNER="$(stat -c '%u:%g' /app/data/uploads 2>/dev/null || echo 'unknown')"
    if [ "$UPLOADS_OWNER" != "1000:1000" ]; then
      if ! chown -h webdesk:webdesk /app/data/uploads; then
        echo "[docker-entrypoint] ERROR: 无法将 /app/data/uploads 属主从 ${UPLOADS_OWNER} 修正为 1000:1000。" >&2
        print_permission_remediation
        exit 1
      fi
    fi

    # 在无 DAC_OVERRIDE 容器中，若子目录为 1000:1000 且权限位为 0700，root 遍历会报 Permission denied。
    # 因此将 find 置于显式错误处理块中：优先修正可见条目，若遍历受限则切换 webdesk 身份验证实际可用性与属主一致性。
    if ! find /app/data/uploads -mindepth 1 \( ! -uid 1000 -o ! -gid 1000 \) -exec chown -h webdesk:webdesk {} +; then
      echo "[docker-entrypoint] WARN: root（无 DAC_OVERRIDE）遍历 /app/data/uploads 遇到受限目录权限，正在以 webdesk (1000:1000) 身份复检可访问性..." >&2
      if ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- test -r /app/data/uploads -a -w /app/data/uploads -a -x /app/data/uploads; then
        echo "[docker-entrypoint] ERROR: webdesk (1000:1000) 无法读写或进入 /app/data/uploads（常见原因：宿主机目录权限过严如 0700 或属主仍为 root）。" >&2
        print_permission_remediation
        exit 1
      fi

      NON_WEBDESK_ENTRY="$(setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- find /app/data/uploads \( ! -uid 1000 -o ! -gid 1000 \) -print -quit 2>/dev/null || echo '__FIND_FAILED__')"
      if [ "$NON_WEBDESK_ENTRY" = "__FIND_FAILED__" ]; then
        echo "[docker-entrypoint] ERROR: webdesk (1000:1000) 无法完整遍历 /app/data/uploads 子目录，存在不可访问的受限子目录。" >&2
        print_permission_remediation
        exit 1
      elif [ -n "$NON_WEBDESK_ENTRY" ]; then
        echo "[docker-entrypoint] ERROR: /app/data/uploads 下仍存在非 1000:1000 条目（例如: ${NON_WEBDESK_ENTRY}），但无 DAC_OVERRIDE 无法由容器内修正。" >&2
        print_permission_remediation
        exit 1
      fi
      echo "[docker-entrypoint] WARN: webdesk (1000:1000) 对 /app/data/uploads 及全部子条目均具备正常访问权限且属主一致，继续启动（建议将宿主机目录权限调整为 0755 以消除此警告）。" >&2
    fi
  fi

  for db_file in /app/data/webdesk.db*; do
    if [ -e "$db_file" ] && [ ! -L "$db_file" ]; then
      DB_OWNER="$(stat -c '%u:%g' "$db_file" 2>/dev/null || echo 'unknown')"
      if [ "$DB_OWNER" != "1000:1000" ]; then
        if ! chown -h webdesk:webdesk "$db_file"; then
          echo "[docker-entrypoint] ERROR: 无法将 SQLite 文件 ${db_file} 属主从 ${DB_OWNER} 修正为 1000:1000。" >&2
          print_permission_remediation
          exit 1
        fi
      fi
    fi
  done

  if ! setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- test -r /app/data -a -w /app/data -a -x /app/data; then
    echo "[docker-entrypoint] ERROR: 降权预检失败：webdesk (1000:1000) 对 /app/data 缺少读写执行权限。" >&2
    print_permission_remediation
    exit 1
  fi

  exec setpriv --reuid=webdesk --regid=webdesk --init-groups --inh-caps=-all -- "$@"
fi

exec "$@"
