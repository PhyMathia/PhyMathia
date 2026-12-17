#!/usr/bin/env bash
# PhyMathia 一键启动脚本（Linux / macOS）
# 双击运行（需文件管理器允许执行），或在终端里 ./start.sh
# 首次运行会自动创建虚拟环境并安装依赖（需联网）
# 换端口：PHYMATHIA_PORT=5060 ./start.sh

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
cd "$SCRIPT_DIR" || exit 1
PORT="${PHYMATHIA_PORT:-5050}"
VENV_DIR=".venv-linux"
PY="$VENV_DIR/bin/python"
DEPS_MARKER="$VENV_DIR/.deps_installed"
URL="http://127.0.0.1:$PORT"

open_url() {
    if command -v open >/dev/null 2>&1; then
        open "$1" >/dev/null 2>&1 || true
    elif command -v xdg-open >/dev/null 2>&1; then
        xdg-open "$1" >/dev/null 2>&1 || true
    fi
}

port_busy() {
    "$PY" -c "import socket;s=socket.socket();s.settimeout(0.5);exit(0 if s.connect_ex(('127.0.0.1',$PORT))==0 else 1)" 2>/dev/null
}

# 依赖指纹标记：requirements.txt 未变则跳过安装（离线可启动）；变更后自动重装
req_hash() {
    "$PY" -c "import hashlib;print(hashlib.sha256(open('requirements.txt','rb').read()).hexdigest())" 2>/dev/null || true
}
NEED_INSTALL=1
if [ -x "$PY" ] && [ -f "$DEPS_MARKER" ] && [ "$(cat "$DEPS_MARKER" 2>/dev/null || true)" = "$(req_hash)" ]; then
    NEED_INSTALL=0
fi

if [ "$NEED_INSTALL" -eq 1 ]; then
    echo "正在准备 Python 依赖（首次运行需联网，可能需要几分钟）..."
    if [ ! -x "$PY" ]; then
        python3 -m venv --copies "$VENV_DIR" || { echo "创建虚拟环境失败：请先安装 python3-venv"; exit 1; }
    fi
    "$PY" -m pip install --upgrade pip
    "$PY" -m pip install -r requirements.txt || { echo "依赖安装失败，请检查网络后重试"; exit 1; }
    printf '%s' "$(req_hash)" > "$DEPS_MARKER"
fi

if port_busy; then
    echo "端口 $PORT 已被占用：可能已经有一个 PhyMathia 正在运行，直接为你打开页面。"
    echo "如需重启服务，请先关闭原来的 PhyMathia 窗口。"
    open_url "$URL"
    exit 0
fi

"$PY" src/main.py -p "$PORT" &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null' EXIT INT TERM

echo "正在启动 PhyMathia..."
READY=0
for _ in $(seq 1 30); do
    kill -0 "$SERVER_PID" 2>/dev/null || { echo "服务启动失败，请查看上方报错信息"; exit 1; }
    if "$PY" -c "import urllib.request;urllib.request.urlopen('$URL/health',timeout=1)" 2>/dev/null; then
        READY=1
        break
    fi
    sleep 1
done
if [ "$READY" -ne 1 ]; then
    kill -0 "$SERVER_PID" 2>/dev/null || { echo "服务启动失败，请查看上方报错信息"; exit 1; }
    echo "警告：服务在 30 秒内尚未就绪，请检查日志。"
fi

echo "PhyMathia 已启动: $URL"
echo "关闭本窗口或按 Ctrl+C 即停止服务"
open_url "$URL"
wait "$SERVER_PID"
