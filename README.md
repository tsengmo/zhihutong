# 智護通 AI 長照照護系統

員工在 LINE／Discord 工作群組回報，機構主機上的本地模型自動彙總成當日報告草稿，主管在後台審閱核稿後匯出 Excel。**資料不出機構內網**，不需雲端 AI 服務。

> 產品名「智護通」，文件全名「智護通 AI 長照照護系統」，repo slug `zhihutong`。

## 架構

```
員工手機（LINE 群組 / Discord / 手動匯入）
        │  訊息
        ▼
┌─ 機構主機 ─────────────────────────────────────┐
│  adapters/   LINE webhook・Discord 輪詢・手動匯入 │
│  core/       去識別化 → 分類 → 彙總管線           │
│  ai/         Ollama client（本地模型，失敗退回規則版）│
│  profiles/   系統設定檔（名稱/角色/分類/提示詞）    │
│  server      後台審閱面板 + REST API + 每日排程     │
│  report/     Excel 匯出                          │
│  Ollama + Llama-3.2-Taiwan-3B-Instruct (GGUF)   │
└────────────────────────────────────────────────┘
        │  AI 草稿（待人工核稿）
        ▼
主管後台審閱 → 核稿 → Excel 入檔
```

- Node.js 零外部依賴（`node:http` 等內建模組），不需 `npm install`。
- 所有 AI 產出標示「AI 草稿（待人工核稿）」，核稿後才入檔；長照版非醫療診斷。
- 訊息進系統先去識別化（電話／身分證遮蔽、個案代號標準化），才進模型與報表。

## 部署（機構主機）

1. 安裝 Node.js 18+ 與 [Ollama](https://ollama.com)。
2. 拉模型（雙級距，`OLLAMA_MODEL` 切換）：
   - **推薦級距：Llama-3-Taiwan-8B-Instruct-128k**（Q4_K_M 約 4.92GB、約需 6.5GB 記憶體；品質與長群組紀錄較好。主機建議 16GB RAM 或 8GB 顯卡）
   - **低規級距：Llama-3.2-Taiwan-3B-Instruct**（Q4_K_M 約 2.2GB；一般文書機 CPU 可跑，8GB RAM 即可）
   - 下載對應 GGUF 後建 Modelfile（`FROM ./<模型檔>.gguf`），`ollama create <模型名> -f Modelfile`，模型名與 `.env` 的 `OLLAMA_MODEL` 一致（預設 `llama-3-taiwan-8b-instruct-128k`，低規改 `llama-3.2-taiwan-3b-instruct`）
3. 複製 `.env.example` 為 `.env`，設定需要的 token。
4. `npm start`，後台開 `http://主機IP:3080`。
5. 沒裝模型也能跑：自動退回規則版彙總（展示／離線模式）。

## 訊息串接

| 來源 | 方式 | 限制 |
|---|---|---|
| LINE | 官方帳號 bot 加入群組，Webhook 打 `/webhook/line`（需主機可被外網連到或用 tunnel，HMAC 簽章驗證） | **只能收到 bot 加入之後的訊息，讀不到歷史** |
| Discord | Bot token + 頻道 ID，後台按「同步 Discord」或 API 輪詢 | 需給 bot 讀取訊息權限；可讀歷史 |
| 手動匯入 | 後台貼上群組對話或 LINE 匯出 txt，每行一則 | 零串接成本，實際部署最容易落地 |

## API

- `GET /api/status` 系統／模型狀態
- `GET/POST /api/messages` 查／新增回報
- `POST /api/import` 手動匯入（逐行）
- `POST /api/report/generate` 產出當日報告草稿（模型優先，失敗退回規則版）
- `GET /api/report`、`POST /api/report/approve` 查報告／核稿
- `GET /api/report/excel` 下載 Excel
- `POST /webhook/line`、`POST /api/discord/sync`

## 操作手冊（後台）

1. 開後台 `http://主機IP:3080`（有設 `ADMIN_PASS` 先登入）。
2. 第一次使用按「載入示範資料」，立即看到群組對話＋感測＋遊戲成績合併的完整日報。
3. 日常：員工在 LINE/Discord 群組回報，或後台手動匯入；感測/遊戲模組自動接入（模組總覽看狀態）。
4. 每日定時（預設 17:00）自動彙整，或手動按「產出報告草稿」。
5. 主管審閱草稿後按「核稿確認」，報告列表下載 Excel 入檔。
6. 後台主選單五項：總覽／日報報告／模組狀態／審閱核稿／設定（手機版底部導航列、桌機側邊欄）；總覽首頁看今日異常、待核稿、模組狀態與最新日報。

## Windows 一鍵啟動

雙擊 `啟動智護通.bat`：檢查 Node/Ollama、自動建立 `.env`、啟動 server 並開瀏覽器。

## 開發

```bash
npm test     # 單元測試（含 mock Ollama 重產/退回驗證）
npm run demo # 示範資料跑通管線
```

## 模組接入（115 全部 18 模組）

通用接入 API：`POST /api/ingest/:module`（JSON），模組註冊表 `modules.json` 定義名稱／類型（sensor 感測、game 遊戲復健、report 報告、chat 群組）／欄位。後台有模組總覽（今日筆數／異常／最近數據）。每日報告自動合併：群組回報＋感測異常＋遊戲復健成績＋報告模組摘要，一份日報。

| 模組 | 類型 | 接入方式 |
|---|---|---|
| T1 照顧紀錄助理 | report | HTTP POST |
| T2 活動教案產生器 | report | HTTP POST |
| T3 照片篩選臉部模糊 | report | 手動匯入 |
| T4 照顧計畫評估知識庫 | report | HTTP POST |
| T5 SBAR 交班助理 | report | HTTP POST |
| T6 多語照顧助理 | report | HTTP POST |
| T7 智慧水杯 | sensor | MQTT 轉發 |
| T8 一鍵事件紀錄 | sensor | HTTP POST |
| T9 RFID 出席與跌倒警示 | sensor | MQTT 轉發 |
| T10 姿勢提醒 | sensor | MQTT 轉發 |
| T11 踏階復健遊戲 | game | MQTT 轉發 |
| T12 社區獨居活動感測 | sensor | MQTT 轉發 |
| T13 量測儀表板報告 | sensor | HTTP POST |
| A組 照顧紀錄與交班整合 | chat | HTTP POST（LINE/Discord 見上） |
| B組 飲水如廁追蹤 | sensor | HTTP POST |
| C組 踏階復健報告 | game | HTTP POST |
| D組 評估知識教案整合 | report | HTTP POST |
| E組 社區活動感測整合 | sensor | MQTT 轉發 |

MQTT 轉發：裝置維持原 topic，機構主機跑一支訂閱轉發程式把 payload POST 到 ingest（後續階段逐模組接；第一階段 ingest API 與合併日報已通）。

### 設備管理

後台「模組狀態」頁含設備管理：18 模組在線狀態（依最後 ingest 時間，10 分鐘內=在線、1 小時內=待確認、更久/無=離線）、最後回報時間、今日筆數、異常數（`GET /api/devices`）。

感測類模組可遠端管理 Wi-Fi（指令格式與 SleepCare 韌體一致）：`POST /api/devices/:module/wifi-scan` 送 `CMD_SCAN_WIFI`、`POST /api/devices/:module/wifi-set`（`{ssid, password}`）送 `CMD_SET_WIFI:<ssid>|<pass>`，設備回覆 `WIFI_LIST:<清單>`／`WIFI_SWITCH_OK:<ssid>`／`WIFI_SWITCH_FAIL`。指令佇列與紀錄存在 `data/device-commands.json`（不存密碼）。

MQTT 連線以環境變數設定：`MQTT_BROKER_URL`（如 `mqtt://127.0.0.1:1883`，支援 `mqtts://`）、`MQTT_USERNAME`／`MQTT_PASSWORD`，topic 樣板 `MQTT_CMD_TOPIC_TEMPLATE`（預設 `zhihutong/{module}/cmd`）與 `MQTT_REPLY_TOPIC_TEMPLATE`（預設 `zhihutong/{module}/reply`）。**未設定 broker 時指令僅記錄、不送出**，後台會明示。注意 Wi-Fi 密碼經 MQTT 傳輸，正式部署請用機構內部 broker 並設帳密，勿用公開 broker。

## AI 共用服務（不只 SBAR）

各模組共用同一本地模型（Ollama 台灣 3B），差異在提示詞範本 `profiles/templates/*.json`（含結構化輸出 schema 與驗證；不合格重產一次，失敗退回規則版）。API：`POST /api/ai/:template`、`GET /api/ai/templates`。

| 範本 | 模組 | 用途 | 狀態 |
|---|---|---|---|
| sbar | T5/A組 | SBAR 交班報告 | 已實作 |
| t1-three-way | T1 | 三方紀錄草稿＋家屬訊息 | 已實作 |
| t6-translate | T6 | 母語轉中文紀錄 | 已實作（見下註） |
| t2-activity | T2 | 活動教案／團體紀錄 | 已實作 |
| t4-care-plan | T4 | 照顧計畫草稿／評鑑歸檔建議 | 已實作 |
| t6-sop-qa | T6 | 三語 SOP 問答 | 已實作 |
| t13-measurement | T13 | 量測報告解讀 | 已實作 |
| group-b-incident | B組 | 突發事件草稿 | 已實作 |
| group-d-eval | D組 | 評鑑知識／教案 | 已實作 |
| group-e-visit | E組 | 訪視紀錄草稿＋轉介風險標示 | 已實作 |

> T6 注意：3B 模型印尼語／越南語能力有限，轉譯產出為草稿，務必人工審閱後才入檔；重要照護指令不可只依賴轉譯。
