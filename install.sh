#!/usr/bin/env bash
# 菜菜子云盘一键安装：克隆仓库并安装依赖
set -e

REPO="zerog666/caicaizi-cloud"
DIR="${1:-caicaizi-cloud}"

if [ -d "$DIR/.git" ]; then
  echo "目录 $DIR 已存在，更新代码..."
  git -C "$DIR" pull
else
  if command -v gh >/dev/null 2>&1; then
    gh repo clone "$REPO" "$DIR"
  else
    git clone "https://github.com/$REPO.git" "$DIR"
  fi
fi

cd "$DIR"

if ! command -v bun >/dev/null 2>&1; then
  echo "未检测到 bun，正在安装..."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi

bun install
echo ""
echo "✅ 菜菜子云盘安装完成：$(pwd)"
echo "在 Muse Space 环境中打开该目录即可构建运行（依赖 @hatch/space-sdk 运行时）。"
