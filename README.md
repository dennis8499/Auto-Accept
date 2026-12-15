# Codex Auto-Accept

在 **VS Code 終端**與 **官方 Codex Chat 側邊欄**自動接受支援的單次操作核准。終端按個別終端控制，Chat 按 VS Code 視窗控制。兩者預設 OFF，一般提問與方案選擇由使用者回答。

## 安裝

終端模式需要 VS Code 1.93 以上，以及已安裝並登入的 Codex CLI。一般終端必須啟用 [Shell Integration](https://code.visualstudio.com/docs/terminal/shell-integration)。Windows 可使用 **PowerShell 7（pwsh）**、Git Bash，或下方的 **CMD 專用啟動指令**；Windows PowerShell 5 不支援自動注入 Shell Integration。

VS Code 1.109 起的整合式終端需要 Windows 10 1809 或更新版本；更早版本的 VS Code 在舊系統上的可用性需另行確認。詳見 [VS Code 終端說明](https://code.visualstudio.com/docs/terminal/advanced)。

使用本機建置的 `codex-auto-accept-0.2.10.vsix`，或從 [GitHub Releases](https://github.com/dennis8499/Auto-Accept/releases/latest) 下載已發布的版本，再於 VS Code 的擴充套件頁面選擇「… → Install from VSIX…」開啟它。也可以在這個專案目錄執行：

```powershell
code --install-extension .\codex-auto-accept-0.2.10.vsix --force
```

## 使用

點擊右下角的 **Codex Auto-Accept**，或從命令選單執行 `codexAutoAccept.openMenu`。同一個選單顯示 **Codex CLI** 與 **Codex Chat** 的狀態和操作。

### 使用 Codex CLI

在新終端執行 `codex`，從控制選單選取 **Codex CLI** 或執行 `codexAutoAccept.toggle`，即可切換目前終端的開關。開啟時也會處理已觀察到的待答核准。

開關會延續到同一終端的後續 Codex 工作階段。關閉終端或重啟 VS Code 後回到 OFF。等待原因可在選單或狀態列工具提示查看。

| 狀態 | 意義 |
| --- | --- |
| OFF | 自動核准已關閉 |
| 等待 Shell Integration | 開關已開啟，目前終端的 Shell Integration 尚未就緒。請等整合就緒後再執行 `codex` |
| 等待 Codex | 開關已開啟，等待可監看的 Codex 指令或 CMD 啟動器接上輸出 |
| ON | 正在監看 Codex，支援的核准會送出單次同意 `y` |

### 使用 CMD（Windows）

選取 **以 CMD 啟動 Codex** 或執行 `codexAutoAccept.startCmd`，會在專用終端執行 Windows PATH 中的 `codex`。從控制選單選取 **Codex CLI** 開啟自動核准。既有 CMD 終端與 VS Code 外的視窗由使用者操作。要使用 `resume`、`fork` 或自訂參數，請用一般終端。

工作目錄依序採用目前編輯檔案所屬工作區、第一個工作區或使用者目錄。Codex 結束時專用終端會關閉，重新載入視窗後需重新啟動。按 Ctrl+C 後若出現 `Terminate batch job (Y/N)?`，請手動回答或關閉終端。

### 使用官方 Codex Chat（Windows x64）

Chat 啟動器的執行環境目標為 Windows 10 1803 以上或 Windows 11，並使用系統的 .NET Framework 4.7.2 或更新版本。這些 Windows 版本通常已內建相容的 .NET Framework；安裝 VSIX 的使用者不需要另外安裝 Node.js、npm 或 .NET SDK。完整 Chat 功能也取決於 VS Code 與官方 Codex 擴充套件的系統需求；目前尚未在 Windows 10 1803 實機驗證。

**不限制 Codex Chat 或 CLI 的版本號。** CLI 依互動式指令和畫面上的核准選項判斷。Chat 核對官方擴充套件 `openai.chatgpt` 內附的執行檔、App Server 握手與每筆核准內容，版本資訊僅供診斷。更新後會重新尋找官方執行檔，必要時使用 VS Code 登錄的唯一官方套件。核准增加顯示標題、說明或時間等欄位仍可辨識。若單次同意選項消失或官方更改授權語意，請先手動處理。

1. 開啟受信任的本機資料夾。從狀態列選單選取 **Codex Chat · 未設定**（或 **需修復**），再重新載入 VS Code。也可執行 `codexAutoAccept.configureChat`。
2. 開啟官方 Codex 側邊欄後，從狀態列選單或 `codexAutoAccept.toggleChat` 切換此視窗的 Chat 開關。視窗重新載入、轉接器斷線或工作區變動時回到 OFF。
3. 要復原啟動方式，請執行 **還原 Codex Chat 設定**（`codexAutoAccept.restoreChat`），再重新載入 VS Code。

**找不到**時，選取 **Codex Chat** 可開啟 Extensions 並查看官方 Codex 的安裝或啟用狀態。**來源待確認**或**協定待確認**時，可在官方側邊欄處理核准。升級 Auto-Accept 後如顯示 **需修復**，請選取該項更新本機轉接器。

**重新安裝後無法開啟 Chat 或日誌顯示 `chat-launcher.exe ENOENT`** 時，選擇 **Codex Chat · 需修復 → 修復設定**，再重新載入視窗。即使整個轉接器目錄遺失，也能重建目前設定檔內由此外掛產生的路徑。若要先恢復官方 Chat，選擇 **還原 Codex Chat 設定**。原始 `bridge.json` 已遺失時，還原會重設失效路徑並保留原有的 Settings Sync 排除清單。無法辨識的自訂路徑或損壞的設定檔仍會顯示 **設定衝突**，請在 VS Code 使用者設定檢查 `chatgpt.cliExecutable`。

設定指令會將本機轉接器裝到 VS Code 的擴充儲存目錄，寫入應用程式層的開發用設定 `chatgpt.cliExecutable`，並在 `settingsSync.ignoredSettings` 排除該鍵，以免同步本機檔案路徑。若該設定已有自訂的執行檔路徑，狀態會保留 OFF 並顯示衝突。解除安裝前可用還原指令恢復。若已移除擴充套件，可在 VS Code 使用者設定移除指向 `local-codex.codex-auto-accept` 的 `chatgpt.cliExecutable`，再重新載入。

Chat 自動核准適用於指令、檔案修改、網路、終端輸入，以及可明確辨識的本回合權限請求。一般提問、MCP 資料填寫表單、自動審查和指定本人確認的要求由官方 Codex 處理。視窗之外、遠端、WSL 對話與無法辨識的核准格式走官方流程。

**ON（官方審查中）** 表示此視窗有回合使用 Codex 的自動審查。外掛只接手該視窗中交給使用者的合格核准，不變更 `config.toml` 或官方審查結果。若官方審查未向外掛發出核准請求，就不會產生該筆請求的送出或略過紀錄。

從 **管理 MCP 自動核准** 查看設定的伺服器（含 Plugin）及 Chat 回報的工具。連線後可重新掃描並勾選合格的唯讀工具。工具盤點不可用時，其他可辨識的 Chat 核准仍可運作。

尚未儲存使用者清單的受信任工作區，預設涵蓋七項 `binlog` 唯讀查詢，包括概覽、錯誤、警告、評估、專案、屬性和診斷。每次核准時都會核對官方 Plugin 來源和目前回合的本機連線。可用 `codexAutoAccept.chat.allowedMcpTools` 指定自己的清單，格式為 `伺服器/工具`，例如 `["binlog/binlog_evaluations"]`。已儲存的清單優先。可在選單選擇 **所有 MCP 工具改為手動核准**，儲存空清單。**Chat ON** 時，符合現有核准條件的工具可收到單次 **Allow**。變更清單後請從狀態列重新開啟 Chat 自動核准。

## 接受的提示

| 操作 | 支援的英文標題 | 同意範圍 |
| --- | --- | --- |
| 指令執行 | Would you like to run the following command? | 單次 |
| 檔案修改 | Would you like to make the following edits? | 單次 |
| 網路存取 | Do you want to approve network access to "…"? | 單次 |
| 終端輸入 | Would you like to send input to terminal …? | 單次 |
| 額外權限 | Would you like to grant these permissions? | 本回合 |

指令執行標題也支援 `Would you like to run the following command ?`，問號前可有空白或換行。同一核准的標題空白或換行改變時，不會重複送出輸入；Audit Log 保留當下可見的原始標題、Environment、理由與指令格式。

核准須完整顯示單次同意 `(y)`、拒絕選項及確認提示。擴充套件以 `y` 選擇單次同意，與游標所在選項無關。同一核准重繪只會送出一次，結束後再次出現的同樣操作可另行核准。

指令、程式與 Git 操作使用相同的辨識規則。理由或指令內的 `needs your approval`、表單文字與反引號皆屬操作內容。

一般選擇題、MCP 資料填寫表單、帳號登入、專案信任設定與未知提示保留手動回答。若你要手動處理某次操作核准，先關閉該終端的開關。

在受支援的一般終端中，可直接執行 `codex`、`codex.exe`、`codex.cmd`、`codex.ps1`、完整路徑、PowerShell 的 `&` 啟動方式，以及 `npx @openai/codex`，包含 `resume`、`fork`。非互動子命令、管線、複合 shell 指令及自訂包裝程式不啟用自動輸入。CMD 專用終端只啟動 PATH 中的 `codex`。

## 排除問題

開啟 **View → Output → Codex Auto-Accept** 查看 Audit Log，或將滑鼠移到狀態列查看目前原因。頻道使用 VS Code 原生 `LogOutputChannel`，每筆訊息是單行 JSON，外層由 VS Code 加上時間與日誌等級。請將頻道等級設為 **Info、Debug 或 Trace** 查看完整事件；Warning 或 Error 會省略一般操作紀錄。

共用欄位為 `timestamp`（UTC ISO 8601）、`event` 與 `runId`。終端用 `terminalId`、`terminalName` 識別，工作階段用 `sessionId` 識別。結束原因與當時取得的 `exitCode` 也會記錄。

`approval.sent` 表示已送出單次核准輸入，包含 `kind` 與 `content`，不代表操作已成功執行。`content` 保留確認當下可見的核准標題、理由、指令、檔案差異或其他操作內容，排除核准選單及歷史畫面；換行、引號及控制字元以 JSON 跳脫保存。內容不自動摘要或遮罩，CLI 省略或畫面未顯示的資訊不補推。

Chat 核准使用同一個 Output 頻道，`approval.sent` 另帶 `source: "chat"`、`threadId`、`turnId` 與 `requestId`。`content` 依 App Server 提供的操作欄位記錄理由、指令、檔案差異或請求的權限。MCP 工具核准記錄 `kind: "mcp"`，`content` 包含伺服器及工具名稱。

**Chat ON** 時，將滑鼠停在狀態列可查看上次略過的原因。Output 頻道中 `source: "chat"` 的 `approval.skipped` 會列出核准類型、`reason` 和 `reasonCode`，不記錄略過的指令、差異或工具參數。

| 原因代碼 | 處理方式 |
| --- | --- |
| `reviewer_not_user` | 核對目前回合的審核者，官方自動審查仍由 Codex 處理 |
| `turn_unverified`、`nonlocal_environment`、`workspace_unverified` | 確認對話在本機、此視窗的受信任工作區內，必要時另開新回合 |
| `requires_user_confirmation`、`missing_single_accept` | 由本人處理，外掛不會改選整個工作階段的同意 |
| `unsupported_request`、`unsupported_permissions`、`unsupported_mcp_request` | 請在側邊欄手動確認格式或權限範圍 |
| `audit_too_large` | 操作內容太大，請手動確認 |
| `tool_not_allowlisted`、`preset_unverified` | 在 **管理 MCP 自動核准** 重新掃描並核對工具，儲存後再開啟 Chat |

對於 `kind: "mcp"`，只有在能驗證此視窗工作區及工具名稱時才會提供 `mcpTool`，格式為 `伺服器/工具`。

執行 **Developer: Open Logs Folder**，可在目前與過去工作階段的 `window*/exthost` 找到 `Codex Auto-Accept.log`（檔名前可能有編號）。VS Code 負責保存及清理。同一提示重繪會合併重複診斷，短暫不完整的畫面會等穩定後才記錄。

- **等待 Shell Integration** 時，將滑鼠移到終端分頁查看整合狀態。確認目前資料夾已啟用 `terminal.integrated.shellIntegration.enabled`，再建立受支援的終端。
- **Windows 開啟資料夾後持續等待 Shell Integration** 時，在工作區與使用者設定比對 `terminal.integrated.defaultProfile.windows` 和 `terminal.integrated.profiles.windows`。即使自動注入已啟用，`-NoProfile` 等自訂啟動參數仍可能使 VS Code 略過注入。按通知中的 **選擇終端設定檔**，或從終端下拉選單選擇標準的 PowerShell 7（`pwsh.exe`）。新終端的整合就緒後，重新執行 `codex`，再開啟該終端的自動核准。
- **CMD 啟動失敗或逾時**時，確認 Windows PATH 中有 `codex`，再重開 VS Code 並執行專用指令。15 秒內未接上 Codex 輸出時，該終端回到 OFF，可繼續手動操作。
- **VS Code 1.93 的快速相同核准：**舊版終端可能合併兩次核准之間的過場畫面。無法確認前次已結束時，下一次相同操作會保留手動回答。
- **等待 Codex 或監看中斷**時，先查看工具提示。若 Codex 早於擴充套件啟動，或監看已被其他指令取代，請結束目前工作階段再執行 `codex`。CMD 請重新執行專用啟動指令。
- **未知格式或快捷鍵**請手動回答。目前支援英文核准介面與預設 `y` 快捷鍵。
- **選項未完整顯示：**若終端太小，Codex 可能裁掉拒絕選項。放大終端以顯示完整核准選單，或手動核准。
- **輸出讀取或送出失敗：**該終端會自動切換 OFF。修正問題、重新執行 Codex 後再開啟。
- **終端解析或初始化失敗**時，該終端會切換 OFF，可手動處理核准。從 Audit Log 查看原因，並重新安裝完整的 VSIX 或重新建置開發版本。

## 開發與測試

開發需要 Node.js 22 以上、.NET SDK 和 .NET Framework 4.7.2 參考組件。參考組件可由已安裝的 targeting pack 提供，或在 `dotnet build` 時透過 NuGet 還原；各開發平台都會編譯 Windows x64 Chat 啟動器，讓發行的 VSIX 包含完整檔案。使用者安裝 VSIX 時不需要這些開發工具。

```powershell
npm ci --ignore-scripts
npm test
npm run package
npm run verify:package
npm run test:vsix
```

`npm test` 使用 Node 內建測試器。F5 會編譯 TypeScript 和 Chat 啟動器，然後啟動擴充套件開發宿主。`npm run watch` 會先建置啟動器，再持續編譯 TypeScript；修改啟動器後請重新執行建置。

建置透過 `dotnet build` 產生 Windows x64 Chat 啟動器及其設定檔，兩者會一併放進 VSIX。`npm run test:chat-integration` 使用本機 Responses 測試服務及 VS Code 已登錄的官方擴充套件，可用 `CODEX_AUTO_ACCEPT_CODEX_IDE` 指定其他安裝目錄。

Windows 的 `npm run test:vsix` 會將已打包的 VSIX 安裝到隔離的 VS Code 設定檔，並在 PATH 不含 Node.js 與 .NET SDK 時驗證擴充套件啟動及終端核准辨識。

`npm run benchmark` 量測終端解析的一般輸出、密集更新、計時器延遲和多終端記憶體。若有舊版 TypeScript 的 `terminalScreen.js` 與 `approvalPrompt.js`，可執行 `npm run benchmark -- <舊版檔案目錄>`，在同機交錯比較並檢查效能基準。這些量測是合成工作負載，結果因機器而異。

兩種整合測試都在系統暫存目錄使用獨立資料與工作區。`CODEX_AUTO_ACCEPT_VSCODE` 可指定 VS Code 執行檔，Windows 預設尋找使用者的安裝路徑。在 Windows 測試 CMD 與 PowerShell 可執行下列指令。

```powershell
$env:CODEX_AUTO_ACCEPT_PWSH = (Get-Command pwsh).Source
npm run test:integration
```

若 PowerShell 尚未加入 PATH，直接將 `CODEX_AUTO_ACCEPT_PWSH` 設為 `pwsh.exe` 的完整路徑。

`CODEX_AUTO_ACCEPT_SUITE` 預設為 `all`，也可設為 `cmd` 或 `powershell` 單獨執行對應整合測試。CMD 測試會產生模擬 CLI，驗證專用啟動指令及含中文、空白與特殊字元的路徑。設為 `cli` 並指定下方的 `CODEX_AUTO_ACCEPT_LOCAL_CLI` 可只測實際 CLI。

可設定 `CODEX_AUTO_ACCEPT_LOCAL_CLI` 為實際 `codex.exe` 的完整路徑，在隔離的 Codex 設定檔用本機 Responses 測試服務驗證終端的 OFF → ON、實際命令輸出及核准紀錄。若要測試已登入的遠端服務，改用 `CODEX_AUTO_ACCEPT_LIVE_CLI`，這項測試會使用 Codex 額度，並在隔離工作區建立 `codex-live-smoke.txt`。兩個選項請擇一使用。

終端及 Chat 測試結束後會回收暫存目錄。每組最近一次成功與失敗的結果、主機輸出及原生 Audit Log 保留在 `.cache/integration/runs/` 下，執行時會印出該次結果的路徑。

## 來源與授權

改編自 [varfmx/claude-code-auto-accept](https://github.com/varfmx/claude-code-auto-accept)，原作者為 Fernando Valderrábano。原始 MIT 授權與著作權聲明保留於 [LICENSE](LICENSE)，來源紀錄見 [UPSTREAM.md](UPSTREAM.md)。

核准格式參考 [官方 Codex 原始碼](https://github.com/openai/codex/blob/main/codex-rs/tui/src/bottom_pane/approval_overlay.rs)。套件使用本地 publisher `local-codex`，供本機安裝。

終端組合字元分類使用 Unicode 16.0 資料；其來源與授權聲明見 [UNICODE-NOTICES.txt](resources/UNICODE-NOTICES.txt)。
