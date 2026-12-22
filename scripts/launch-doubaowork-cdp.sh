#!/bin/sh
set -eu
# 以本地 CDP 调试端口 (127.0.0.1:9222) 启动豆包工作，供 Co_Agents Hub 零 Token 双向桥接
osascript -e 'tell application "DoubaoWork" to quit' 2>/dev/null || true
sleep 1
open -a "/Applications/DoubaoWork.app" --args --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1
echo "DoubaoWork launched with local CDP bridge on 127.0.0.1:9222"
