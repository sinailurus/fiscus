# Fiscus · 自部署信用卡卡包工作台

Manage credit card billing cycles, due dates and annual fee waivers, with reminders.
卡面墙 · 账单与还款提醒 · 年费管理 · 权益记录。
记录和提醒还款是核心；数据全部保存在本地容器卷，不上传任何第三方。

零预置规则、零推算：不内置任何银行规则，所有数据均为手动录入，
应用只做「每月 X 号」「每年 X 月 X 日」这类通用日历滚动（月末自动夹缩）。

## 功能

- **卡包**：列表 / 卡包双视图；卡面图上传或色块模板；临期卡置顶
- **还款**：按月记账单金额、一键标记已还（当期立即停止提醒）、账单历史
- **年费**：金额、免年费政策、目标笔数与已刷计数、下次年费日
- **权益**：总量 / 已用计数，固定日期失效或周期刷新（每天~每年）
- **提醒**：页内概览条与徽章（逾期红 / 3 天内橙 / 7 天内深）、待办页打卡、每日邮件（SMTP，QQ / 163 / Outlook / Gmail 授权码教程内置）
- **自定义**：应用名、Logo、主题色、背景图、深浅色、登录页
- **安全**：可选密码保护（环境变量）、登录限速、CSP 安全头

## 部署

### 方式一：Docker Compose（推荐）

```bash
mkdir fiscus && cd fiscus
curl -fsSL https://raw.githubusercontent.com/sinailurus/fiscus/main/docker-compose.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/sinailurus/fiscus/main/.env.example -o .env
nano .env    # 修改 AUTH_PASSWORD
docker compose up -d
```

访问 `http://NAS_IP:8310` 即可使用。

### 方式二：docker run 单命令

```bash
docker run -d --name fiscus -p 8310:8310 \
  -e AUTH_PASSWORD=你的密码 \
  -v ./data:/app/data \
  sinailurus/fiscus:latest
```

### 方式三：Windows / macOS 一键部署包

到 [GitHub Releases](https://github.com/sinailurus/fiscus/releases) 下载对应系统的 zip，解压双击即可运行（Windows 双击 `Fiscus.exe`；macOS 首次打开需在「系统设置 → 隐私与安全性」放行，详见包内说明文件）。

### 镜像说明

- 镜像发布在 Docker Hub：`sinailurus/fiscus`
- 标签：`latest` 跟随 main 分支；正式版另有版本号标签（如 `1.2.5`）
- 架构：amd64（x86 服务器 / 大部分 NAS）与 arm64 双架构
- 升级：拉新镜像重建容器即可，数据全部在 `/app/data` 容器卷，重建不丢数据

默认端口 8310，数据目录 `./data`。

Ubuntu / Linux 服务器同理：`curl -fsSL https://get.docker.com | sudo sh` 装好 Docker 后，按上面方式一启动即可。

## 环境变量

| 变量 | 说明 |
|---|---|
| `AUTH_PASSWORD` | 访问密码，留空 = 关闭鉴权（纯内网可用） |
| `TZ` | 时区，默认 Asia/Shanghai（影响每日邮件扫描时刻） |
| `DATA_DIR` | 数据目录，容器内固定 /data |

## 开发

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload
```

技术栈：FastAPI + SQLite + 原生 JS，与 SubDeck 同构。
