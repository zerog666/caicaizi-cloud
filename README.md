# 菜菜子云盘

谷歌云盘风格的文件管理系统，运行在 Muse Space 中。

## 功能

- 我的文件 / 最近 / 已加星标 / 回收站
- 上传文件与文件夹（拖拽上传，单个上限 25MB）
- 新建文件夹、可在线编辑的文本文件
- 图标模式一行四个，支持列表模式切换与排序
- 单击打开文件夹，长按进入多选，批量星标 / 下载 / 复制 / 移动 / 移至回收站
- 批量重命名：前缀 + 起始序号、保留扩展名、预览新名、重名标红、手动调整顺序
- 协作者权限：全局全读写 / 只读 / 关闭，每个文件可单独设置，服务端生效
- 图标模式图片显示缩略图，加载失败回退图标
- 图片连续预览：左右滑动 / 上一张下一张按钮 / 键盘左右键切换，序号显示，相邻图片预加载
- 预览图片、PDF、音视频与文本
- 重命名、移动到、制作副本、加星标、详情备注
- 搜索文件名 / 备注
- 回收站还原、永久删除、清空
- 存储空间用量显示
- 返回箭头在搜索框前，逐级返回
- 手机端底部导航与底部弹出菜单；电脑端紧凑布局，大屏多列网格

## 截图

![图标模式与文件菜单](screenshots/grid-menu.jpg)

![底部弹出菜单](screenshots/bottom-menu.jpg)

## 技术栈

- React 19 + TypeScript + Tailwind CSS
- 服务端 Actions（TypeScript）+ Drizzle ORM + SQLite
- Bun 构建

## 目录结构

- `client/` 前端界面
- `server/` 服务端 actions 与数据模型
- `drizzle/` 数据库迁移
- `space.json` Space 配置
- `screenshots/` 界面截图

## 说明

本仓库为 Muse Space 的完整源码导出。`@hatch/space-sdk` 为 Muse Space 运行时依赖，在 Muse 环境中构建运行；用户文件数据（app.db、blobs）未包含在仓库中。

## 一键安装

一条命令克隆并安装依赖（私有仓库需先 `gh auth login`）：

```bash
gh repo clone zerog666/caicaizi-cloud && cd caicaizi-cloud && bash install.sh
```

或直接运行仓库里的 `install.sh`，它会自动克隆代码、检测并安装 bun、安装依赖。
