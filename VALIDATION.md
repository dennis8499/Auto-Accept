# 驗證紀錄

## 2026-12-16 v0.2.13 Codex Chat 啟動復原

- 實際設定檔的 `chatgpt.cliExecutable` 指向已遺失的 Auto-Accept 啟動器，且未安裝 Auto-Accept；官方 Codex `26.1212.42035` 因此無法啟動受覆寫的 App Server。已安裝 v0.2.13 並確認自動重建啟動器與 `bridge.json`，新版轉接器改用目前官方擴充套件內的 App Server `0.178.0-alpha.5`。
- `npm test` 通過 234 項。新增復原選單測試確認「修復 Auto-Accept」與「還原官方 Codex Chat」需由使用者選取，取消不改設定。
- 官方 Codex `26.1212.42035` 的隔離 Chat 整合通過 11 項，涵蓋遺失轉接器修復、核准、重新載入、多視窗、更新及還原。
- `npm run package`、`npm run verify:package`、`npm run test:vsix` 通過。v0.2.13 VSIX 為 60,832 bytes，SHA-256：`8EBB5B6317F898F9D28D886C15C4BFDF9A9B9368184ADC382F0496F594B8F18B`。已安裝至目前 VS Code 設定檔。
- 目前設定已指向存在且驗證通過的啟動器；橋接清單與官方 v26.1212 執行檔一致。仍需重新載入原有 VS Code 視窗，讓官方 Chat App Server 以修復後路徑啟動；尚未在日常設定檔完成側邊欄連線冒煙驗收。

## 2026-12-15 v0.2.11 Chat 與 CLI 核准對齊

- `npm test` 通過 228 項，無略過。包含五類核准、單次同意預設值、本人確認、自動審查、工作區隔離及 MCP 手動處理。
- 官方 Codex Chat `26.1209.41427` 使用本機模擬 Responses 服務，在隔離 VS Code 設定檔通過 7 項整合檢查，包括保留舊 MCP 設定但手動核准工具、雙視窗隔離與轉接器還原。
- PowerShell 與 CMD 模擬提示，以及使用本機模擬 Responses 服務的實際 Codex CLI `0.177.4`，共通過 49 項整合檢查。
- `npm run package`、`npm run verify:package` 與 `npm run test:vsix` 通過。`codex-auto-accept-0.2.11.vsix` 為 59,028 bytes，SHA-256 為 `a77f82c1115e1772844b266dfd3d4328f2fa6265ee24896b5658171d9eee6edd`。

上述 Chat 與 CLI 整合測試使用隔離工作區與本機測試服務；本人確認與自動審查的請求格式由單元測試驗證，沒有在正式服務執行這兩項情境。

## 2026-12-14 v0.2.10 跨版本相容與安裝修復

在 Windows x64、VS Code `1.150.0` 的隔離設定檔驗證。Chat 與 CLI 都使用本機模擬 Responses 服務及獨立的 `CODEX_HOME`，沒有使用日常帳號或修改日常 VS Code 設定。

- `npm test` 通過 241 項，無略過。涵蓋缺少及未知版本資訊、官方套件移動、遺失轉接器、設定還原、非標準欄位、回合審核者、工作區隔離及略過原因。
- 官方 Codex Chat `26.1209.41427` 的側邊欄通過 9 項整合檢查。由只剩失效 `chatgpt.cliExecutable` 的狀態重建轉接器，重新載入並驗證 OFF → ON、MCP 清單、雙視窗隔離、啟動器中斷、設定還原及單次送出。Audit Log 有 2 筆指令、1 筆 MCP 核准。
- PowerShell 與 CMD 的模擬提示通過 48 項整合檢查。另以已安裝的實際 Codex CLI `0.177.4` 在 VS Code 終端通過 4 項檢查，驗證 OFF 保留指令核准、ON 後工具輸出回到測試服務、原生 Output 與單筆核准紀錄。首次啟動的模型選擇由測試程式在 OFF 時處理。
- `npm run package`、`npm run verify:package` 與 `npm run test:vsix` 通過。最終 VSIX 在隔離 VS Code 中安裝並啟動，PATH 未提供 Node.js 與 .NET SDK，確認命令註冊及終端核准辨識。打包前後的 20 個模組、執行檔、資源與來源說明檔雜湊一致。
- `codex-auto-accept-0.2.10.vsix` 為 70,342 bytes，SHA-256 為 `2ad2853b3d577e29ade6d0dc311a8409c719d216c9b35aef35bb7f5cb7dd2760`。

此輪實測為上述安裝版本。其他版本相容性以測試資料驗證，未執行登入正式服務的雲端測試。結果位於 `.cache/integration/runs/` 的 `chat`、`cli`、`all` 和 `vsix` 成功紀錄。

## 2026-12-11 v0.2.9 發行前驗證

- `npm test` 通過 228 項；`npm run package` 與 `npm run verify:package` 通過。VSIX 已在 VS Code `1.150.0` 的隔離設定檔安裝並確認登錄；此項僅驗證安裝，未重新執行隔離視窗中的核准操作。
- 發行套件中的 19 個執行檔、JavaScript 模組及資源檔，其 SHA-256 均與下方實機驗證使用的 `0.2.8` 候選建置一致。
- `codex-auto-accept-0.2.9.vsix` 為 67,820 bytes，SHA-256：`554375cc4f0b6a600826efb0db6bd25218f6b3b5153323f9ed152176be963b56`。

## 2026-12-11 實際 Codex CLI 與 Chat 核准

使用版本號調整前的 `0.2.8` 候選建置，在 Windows x64、VS Code `1.150.0` 的隔離設定檔與工作區，透過已登入的實際 Codex 服務驗證；之後為發布將套件版本更新為 `0.2.9`。

- Codex CLI `0.175.0` 使用唯讀沙箱、`on-request` 與 `user` 審核。OFF 時核准保持待答，切換 ON 後送出一次同意，測試檔內容正確，接著切回 OFF。
- 官方 Codex 擴充套件 `26.1209.21055`、內附 App Server `0.177.0-alpha.2.1` 使用 `workspace-write`、`on-request` 與 `user` 審核。單筆請求在 OFF 時保持待答，切換 ON 後送出一次同意，測試檔內容正確。Chat 的唯讀沙箱未在此輪實測。
- 另一輪同一視窗有兩個不同對話的待答請求，切換 Chat ON 後兩筆各收到一次核准；這反映 Chat 開關的視窗範圍，不是同一請求重複核准。本輪僅實測指令核准。
- 隔離視窗與暫存工作區已清理，日常 VS Code 設定未變；本機結果與 Audit Log 摘錄保留於 `.cache/live-validation/20261211-203356-615313ca/`。

## 2026-12-11 TypeScript 終端核心與 dotnet Chat 啟動器

以 `d1969e8` 為基準，在 Windows x64 驗證目前工作目錄的候選建置。建置及本次測試未執行本專案的 Rust 工具鏈或 WASM 核心。

- `npm test` 通過 228 項。VS Code 1.150.0 和 1.93.0 均以隔離設定檔通過 PowerShell、CMD 終端整合；未執行需登入及額度的實際 Codex CLI 測試。
- `npm run package`、`npm run verify:package` 與 `npm run test:vsix` 通過。隔離安裝測試使用 67,664 bytes 的 VSIX；其後更新 README 並重新建置，產物為 67,821 bytes，包裝驗證通過。安裝測試在 PATH 不含 Node.js 與 .NET SDK 時啟動擴充套件及辨識核准；這不是完全未安裝 SDK 的獨立 Windows 機器測試。
- `net472` Chat 啟動器由 dotnet 建置；兩次獨立建置的執行檔 SHA-256 一致。啟動器測試確認參數、標準輸入輸出、程序識別及無 SDK PATH 的執行；舊版轉接器與缺少設定檔的修復測試通過。
- 官方 Codex 擴充套件 `26.1209.21055` 與最終啟動器在隔離 VS Code 設定檔中通過 9 項 Chat 整合測試，包含 MCP、重新載入、多視窗、程序清理及還原設定；測試使用本機模擬 Responses 服務。結果記錄於 `.cache/integration/runs/chat/1796988002676-codex-auto-accept-Yp9GCG-passed`。
- 在 VS Code 內建 Node.js 24.22.3、七輪同機交錯合成量測中，舊版 TypeScript 與新版的一般輸出中位數為 550.55 → 246.46 ms／8,400 個區塊；密集更新 p95 為 5.82 → 0.83 ms。八個測試畫面的 GC 後堆積增量為 6.59 → 2.23 MiB。這些數值依機器與負載而異，不代表所有場景的效能。
- Unicode 16 Mark 分類逐一比對 1,114,112 個碼位，結果與既有資料一致。獨立審查另以 16,000 次混合畫面操作比較陣列儲存／ASCII 快速路徑與逐字元 Map 對照版，未發現畫面或核准辨識差異。
- 尚未在未安裝 .NET SDK 的獨立 Windows 機器或非 Windows 開發環境實測交叉建置。
- 尚未在 Windows 10 1803 實機驗證。VS Code 1.109 起的整合式終端不支援 1809 之前的 Windows 10 版本；Chat 及舊版 VS Code 的相容性仍須分別驗證。

## 2026-12-11 終端與 Chat 狀態精簡

以 v0.2.8（`36bce81`）為基準，在 Windows x64 驗證候選建置。

- Node 的 220 項測試全數通過，包含兩條 Chat 連線重新盤點後的 MCP 選單順序。終端使用模擬 CLI，在 VS Code `1.150.0` 通過 48 項，在 `1.93.0` 分別通過 PowerShell 23 項和 CMD 28 項。
- 官方 Codex `26.1201.41126`、`26.1204.51411`、`26.1209.21055` 各通過 9 項隔離 Chat 整合檢查。v0.2.8 搭配 `26.1209.21055` 也通過相同檢查。另在同一隔離設定檔依序安裝 v0.2.8 和候選 VSIX，驗證舊轉接器沿用、WASM 載入、命令註冊、單次核准與設定還原。
- 4,343 筆終端畫面觀察與 19 筆工作階段事件和基準相同。同機交錯量測的一般輸入中位數為 139.25 → 138.22 ms，密集輸出的 p95 為 0.254 → 0.210 ms。
- WASM 由 136,043 降至 131,671 bytes，VSIX 由 183,154 降至 179,926 bytes，通過 `npm run verify:package`。套件中的 16 份授權與上游聲明逐檔核對相符。
- 清除 126 份與保留 VSIX 的 SHA-256 相符的舊打包副本，共 8,297,335 bytes。含本次新增的候選套件與報告，快取檔案大小合計由 4,386,588,718 降至 4,379,004,017 bytes。候選套件和各輪報告位於 `.cache/slimming-candidate-b850142b/`。

## 2026-12-10 Codex Chat 舊轉接器修復

在 Windows x64 的預設設定檔使用 VS Code `1.150.0`、官方 Codex `26.1204.51411` 與 Auto-Accept `0.2.7` 實測。

- 重設指向缺少 `bridge.json` 的舊轉接器路徑後，安裝 VSIX 並從擴充套件命令重建轉接器。在受信任的暫存工作區切換 `OFF → ON`，重新載入後回到 `OFF`，接著可再次開啟。
- 同一組 VS Code 和官方 Codex 通過 9 項隔離 Chat 整合測試，涵蓋原生單次核准、MCP 管理、多視窗隔離與設定還原。開關測試與整合紀錄分別保留於 `.cache/chat-live-profile-47poRI/events.jsonl` 和 `.cache/integration/runs/chat/1796905067229-codex-auto-accept-q4Xgbh-passed/results.txt`。
- `0.2.8` 發布建置通過 220 項測試及 VSIX 內容校驗。VSIX 在 VS Code `1.150.0` 的隔離設定檔成功安裝、啟用並載入 WASM。相同建置搭配官方 Codex `26.1204.51411` 再次通過 9 項 Chat 整合測試。

## 2026-12-10 開發環境、測試暫存與 VSIX 瘦身

以 `v0.2.6`（`f87b2c3`）為基準，在 Windows x64 驗證本機候選套件。

- `npm test` 通過 220 項，新增案例驗證並行暫存回收、啟動失敗、Ctrl+C、檔案鎖定及報告發佈失敗。
- 終端整合在 VS Code `1.149.0` 通過 48 項。`1.93.0` 的 PowerShell 與 CMD 並行執行，分別通過 23 與 28 項。
- 官方 Codex `26.1204.51411` 與 `26.1201.41126` 各通過 9 項 Chat 整合驗收。舊版在單獨重跑後完成多視窗隔離與設定復原。
- 與基準重播比對的 4,343 筆畫面觀察及 19 筆工作階段事件全部一致。WASM 由 168,900 bytes 降至 136,043 bytes。
- npm 鎖定檔由 173 筆降至 140 筆。候選 VSIX 由 193,808 bytes 降至 182,962 bytes，通過 `npm run verify:package`，並於隔離的 VS Code `1.149.0` 安裝、啟用及載入 WASM。
- 既有 `.cache` 由 48.56 GiB 降至 4.40 GiB，依檔案大小合計減少約 44.16 GiB。已保留離線工具、發佈與回退檔、測試結果及重播資料。

候選套件、測試報告、重播與清理紀錄位於 `.cache/slimming-validation/`，回退套件位於 `.cache/release-v0.2.6/`。

## 2026-12-10 Chat 跨版本相容與 MCP 管理

版本 `0.2.6`。驗收平台為 Windows x64，Chat 整合使用 VS Code `1.149.0` 的隔離設定檔和本機測試服務。

- `npm test` 通過 215 項，涵蓋終端同步畫面、核准去重、MCP 盤點與跨版本相容。
- 本機登錄的官方 Codex 和另一份現有官方套件各通過 9 項 Chat 整合測試，涵蓋單次核准、MCP 管理、重新載入、多視窗隔離、程序清理及設定還原。
- 同一個轉接器連接兩個官方 App Server 並在套件更新後從 OFF 開始。真實 `binlog` Plugin 的隔離測試確認回合連線可驗證，並對合成查詢送出一次核准。
- VSIX 驗證核對編譯後的 JavaScript、Rust/Wasm 和 Windows 轉接器。Chat 整合測試使用相同的執行檔案。

## 2026-12-08 Codex Chat MCP 略過診斷

版本 `0.2.5`。驗收平台為 Windows x64，建置使用 Node.js `24.21.0`、Rust `1.100.1` 與 wasm-bindgen `0.2.130`。

- `npm test` 共 183 項通過，涵蓋 MCP 略過原因、手動回覆、IPC 診斷超限及舊轉接器修復。
- 官方擴充 `26.1201.41126` 的 Chat 整合使用 VS Code `1.149.0` 的隔離設定檔與本機測試服務。MCP 案例確認清單外工具保留原生核准卡與略過紀錄，加入完整工具名稱並重新啟用 Chat 後，核對實際工具呼叫及單次核准紀錄。

## 2026-12-08 終端核心 Rust + WASM

版本 `0.2.4`。建置使用 Rust `1.100.1`、wasm-bindgen `0.2.130` 與 Node.js `24.21.0`，驗收平台為 Windows x64。

- `npm test` 共 181 項通過，包含分段畫面中的 Unicode 日誌內容、WASM 載入失敗、確認計時器執行時的 WASM 錯誤與解析上限。
- PowerShell 與 CMD 整合測試在 VS Code `1.149.0` 通過 48 項，在 `1.93.0` 分別通過 23 項與 28 項。終端整合使用現有的模擬 CLI。
- 官方擴充 `26.1201.41126` 的 Chat 整合在 VS Code `1.149.0` 通過 7 項，包含設定、單次核准、多視窗隔離、程序清理及設定還原。測試使用隔離的 VS Code 設定檔及本機 Responses 測試服務。
- `npm run package` 與 `npm run verify:package` 通過。候選 VSIX 已在隔離的 VS Code `1.149.0` 設定檔安裝並載入 WASM。回退套件為 `codex-auto-accept-0.2.3.vsix`。
- 以相同終端資料比對遷移前後 4,683 次畫面快照及辨識，結果一致。每輪處理 8,400 個輸出區塊，7 輪的解析時間中位數由 253.9 ms 降至 173.5 ms。VSIX 由約 52 KiB 增至約 175 KiB。

重播、終端整合及套件安裝結果收錄於 `.cache/wasm-migration`。

## 2026-12-04 官方 Codex Chat 單次核准

版本 `0.2.0`，核准計畫 v2，Git 基準 `be91fd2`。兩輪獨立的程式碼與執行審查均完成，最終驗收通過 3／3 項。驗收環境使用 Windows x64、VS Code 1.149.0、官方擴充 26.1123.101703 及內附 App Server 0.173.0-alpha.4.1。

| 需求與驗收 | 通過證據 |
| --- | --- |
| REQ-01／AC-01 設定及還原 | `chat-configure-application-setting` 確認啟動器路徑和同步排除項。 `chat-killed-launcher-stops-its-relay-and-app-server` 確認三個測試程序皆退出。 `chat-restore-and-one-native-audit-entry-per-auto-approval` 確認移除覆寫、保留既有同步排除項，並在重載後透過原側邊欄完成手動核准。 |
| REQ-02／AC-02 作用範圍 | `chat-two-windows-sharing-workspace-keep-separate-approval-state`、`chat-reload-of-enabled-window-starts-off` 和 `Chat rejects a sibling workspace path and leaves its pending request available for manual approval` 通過。終端整合在 VS Code 1.149.0 通過 48 項，在 1.93.0 分開通過 PowerShell 23 項與 CMD 28 項。 |
| REQ-03／AC-03 協定及套件 | `chat-off-to-on-answers-native-pending-approval` 通過。 `Chat classifies each supported approval and retains its actual operation` 涵蓋五種核准。 `Chat revokes delayed permits on OFF and considers still pending requests on ON` 驗證撤銷與待核准。 `npm test` 共 163 項通過，VSIX 建置、內容檢查和隔離安裝均以退出碼 0 完成。 |

官方側邊欄在隔離的 VS Code 與 Codex 資料目錄，使用內附的真實 App Server 和本機 Responses 測試服務。 `node scripts/run-chat-integration.cjs` 的六項檢查通過，證據位於 `.cache/chat-integration-55UR42`。該次使用的啟動器與六個 Chat 模組和發行建置逐一比對相符。

終端驗收使用模擬 CLI 提示。測試的非 Codex 啟動案例沿用測試環境的 PowerShell 7，CMD 隔離案例在第二個終端完成後輸入手動回覆。手動關閉案例置於 CMD 群組最後，避免 VS Code 1.93.0 的 ptyHost 終止影響後續案例。結果保存在 `.cache/integration/chat-release-final-*-results.txt`。

審查修正涵蓋回合變更後的手動回覆、重建啟動器時的同步排除歸屬、超出紀錄管線大小的手動核准，以及重載與工作目錄邊界的驗收。最終套件 SHA-256 為 `9F1077B1DC7EE1FC34318AF93EA89BB34FB9F2F895ECB76C984405567B105645`。

## 2026-10-19：CMD 專用啟動指令

版本：0.1.4。Node.js 24.21.0、Windows x64、可攜式 PowerShell 7.6.7；使用 VS Code 1.93 API 型別編譯。

- 138 項 Node 測試與 TypeScript 嚴格模式編譯通過。新增 CMD 預設 OFF、啟動與工作目錄、啟動逾時、逾時後關閉只回報一次、讀取／送出失敗及清理驗證；既有五種核准與去重測試保留。
- CMD 啟動器測試涵蓋 `.exe`／`.cmd`、中文／空白／`%`／`!`／`&`／`^`／括號路徑、零參數、工作目錄、尾端接管、正常與非零退出碼，以及缺少或不支援的啟動器。
- VS Code 1.142.0 與最低支援的 1.93.0 各完成 48 項隔離整合檢查，涵蓋既有 PowerShell 回歸及 CMD 的五種核准、手動回答界線、去重、終端隔離、關閉、Ctrl+C、缺少 Codex、原生日誌 JSON、Output 顯示與宿主退出後日誌保存。
- VS Code 1.93 的 ConPTY 可能將過快的中間畫面合併到下一個畫面。產生的終端 fixture 將 `Working...` 與下一張核准分開寫入並間隔 250 ms，等待可觀察的結束畫面；原始 fixture 與合併 frame 的單元案例未修改。舊版若未提供可辨識的過場，下一次相同操作會保留手動回答。
- 套件驗證指令 `npm run verify:package` 檢查 0.1.4 版本、兩個命令、CMD 啟動器資源、六個已編譯模組與本機檔案一致、開發檔案排除及原始 MIT 授權。
- 本次使用隔離測試 fixture，未重跑已登入的實際 Codex CLI。一般 Windows 程序權限下執行相同測試，未修改 VS Code 安裝目錄 ACL、日常使用者設定或 Codex 全域設定。

## 2026-10-19：指令核准標題空白修正

版本：0.1.3。

- Node.js 24.21.0；TypeScript 嚴格模式編譯，使用 VS Code 1.93 API 型別。
- 124 項 Node 測試通過，新增完整 `Environment: local`／`Set-Content` 案例，以及問號前空白、Tab、換行、標題指紋一致性、完整選單檢查、重繪去重與原始 Audit Log 內容驗證。
- 23 項隔離 VS Code 開發宿主整合檢查通過，包含五種核准、連續與相同操作、手動回答界線、原生日誌 JSON、Output 顯示及宿主退出後日誌保存。
- 0.1.3 VSIX 套件版本、六個已編譯模組與本機建置一致、開發檔案排除及原始 MIT 授權檢查通過。
- 本次使用隔離測試 fixture；實際 Codex CLI 的先前驗證保留於下方紀錄。
- 受限程序無法讀取 VS Code 安裝目錄時，以一般 Windows 程序權限執行相同隔離測試，未變更安裝目錄 ACL 或日常設定。

## 2026-10-15：Audit Log

版本：0.1.2。

- Node.js 24.21.0、VS Code 1.141.2（Windows x64）、可攜式 PowerShell 7.6.7；使用 VS Code 1.93 API 型別編譯。
- 114 項 Node 測試通過，包含原有 100 項及五種核准的格式化內容、歷史／選單邊界、JSON 單行跳脫、同名終端／工作階段識別、最新確認畫面、核准與診斷去重、失效 sender 及日誌寫入失敗隔離。
- 23 項開發宿主整合檢查通過：原有 20 項 PowerShell 情境，加上原生日誌 JSON、Output 文字模型顯示，以及宿主退出後檔案仍可讀取。
- 原生日誌確認保存 13 筆 `approval.sent`，涵蓋五種核准；每筆保留 VS Code 時間／等級前綴及可解析 JSON，操作內容已清除 ANSI，未支援提示使用警告等級。
- 0.1.2 VSIX 套件內容、版本、既有命令、六個已編譯模組與本機建置一致、開發檔案排除及原始 MIT 授權檢查通過。
- 完整結果在 `.cache/integration/results.txt`；原生日誌實際路徑在 `.cache/integration/audit-log-path.txt`。
- 本次使用隔離測試 fixture，未重跑消耗額度的實際 Codex CLI 測試；下方保留先前的實際 CLI 驗證紀錄。受限程序無法讀取 VS Code 安裝目錄時，以一般 Windows 程序權限執行相同隔離測試，未變更安裝目錄 ACL 或日常設定。

## 2026-10-14：初次驗證

日期：2026-10-14。版本：0.1.1。

- Node.js 24.21.0。
- VS Code 1.141.1（Windows x64）。
- PowerShell 7.6.7，可攜式版本，放在專案測試快取。
- 本機 Codex CLI 0.162.0-alpha.17.2。

## 已通過

- TypeScript 嚴格模式編譯，使用 VS Code 1.93 的 API 型別。
- 100 項 Node 內建測試：原有 79 項，以及理由／指令中的核准、表單與反引號文字、合併重繪後連續相同核准、歷史核准與一般選單隔離、診斷穩定與去重、OFF／等待 Codex／ON、重複開始事件、舊工作階段的結束／錯誤、讀取／送出失敗及關閉時取消輸入。
- PowerShell 終端的 20 項整合情境：原有 13 項，加上理由、程式與 Git 漏判回歸、同一工作階段中四次連續核准（包含後續相同操作）、不完整選單、核准歷史後的選擇題及共用確認提示的一般選單。
- 本機 Codex CLI 的實際核准：以單次啟動參數指定 read-only sandbox、on-request 與 user reviewer，核准理由明確包含 `This command needs your approval to validate the extension.`。擴充套件自動送出 y，成功建立內容為 codex-auto-accept-ok 的測試檔。
- 最終辨識器重播上述實際 CLI 終端紀錄，成功辨識包含回歸理由的 5 個核准畫面；一般選單隔離的最後修改仍可辨識實際核准。
- 0.1.1 VSIX ZIP 結構、套件名稱／版本／publisher、既有切換命令、五個已編譯模組與本機編譯內容一致、繁體中文說明與原始 MIT 授權內容檢查。

## 驗證結果位置

- `.cache/integration/results.txt`：最近一次隔離開發宿主整合結果。
- `.cache/integration/current-all-results.txt`：VS Code 1.142.0 的完整整合結果。
- `.cache/integration/vscode-1.93-all-results.txt`：VS Code 1.93.0 的完整整合結果；同名前綴另存執行事件與原生日誌路徑。
- `.cache/integration/live-results.txt`：包含實際 CLI 核准成功的測試結果。
- `.cache/integration/live-codex-regression-trace.txt`：用於最後辨識器重播的實際 CLI 紀錄。
- `codex-auto-accept-0.1.4.vsix`：CMD 專用啟動指令的本機安裝套件。

## 界線

實際 CLI 測試使用英文介面與預設 y 快捷鍵。終端必須完整顯示核准選項；選項遭裁切時保留手動核准，並提示放大終端。

ON 表示已接上可辨識的 Codex 工作階段；開關已開啟但尚未接上、或輸出串流／工作階段已結束時顯示「等待 Codex」。擴充套件啟動前已執行的 Codex 仍需重新啟動，以取得新的終端輸出串流。

本次已重現並修正 `command ?` 問號前空白造成的漏判；同一核准切換標題空白或換行時只送出一次輸入，並保留確認當下的原始可見內容。

測試使用獨立 VS Code 使用者資料目錄；可攜式 PowerShell、終端紀錄與測試檔均留在 .cache，沒有修改日常使用的 VS Code 設定。受限環境的 Electron 啟動失敗後，以一般 Windows 程序權限執行隔離測試；沒有變更 VS Code 安裝目錄 ACL 或 Codex 的全域沙箱／核准設定。
