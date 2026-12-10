# Codex Auto-Accept

在 **VS Code 終端**與 **官方 Codex Chat 側邊欄**自動接受支援的單次操作核准。終端按個別終端控制，Chat 按 VS Code 視窗控制。兩者預設 OFF，一般提問與方案選擇由使用者回答。

## 安裝

終端模式需要 VS Code 1.93 以上，以及已安裝並登入的 Codex CLI。一般終端必須啟用 [Shell Integration](https://code.visualstudio.com/docs/terminal/shell-integration)。Windows 可使用 **PowerShell 7（pwsh）**、Git Bash，或下方的 **CMD 專用啟動指令**；Windows PowerShell 5 不支援自動注入 Shell Integration。

使用本機建置的 `codex-auto-accept-0.2.8.vsix`，或從 [GitHub Releases](https://github.com/dennis8499/Auto-Accept/releases/latest) 下載已發布的版本，再於 VS Code 的擴充套件頁面選擇「… → Install from VSIX…」開啟它。也可以在這個專案目錄執行：

```powershell
code --install-extension .\codex-auto-accept-0.2.8.vsix
```

安裝後重新開啟受支援的終端並執行 `codex`；使用 CMD 時，請從命令選單執行專用啟動指令。

## 使用

點擊右下角的 **Codex Auto-Accept**，或從命令選單執行 `codexAutoAccept.openMenu`。同一個選單顯示 **Codex CLI** 與 **Codex Chat** 的狀態和操作。

### 使用 Codex CLI

1. 在 VS Code 的終端執行 `codex`。
2. 開啟 **Codex Auto-Accept** 選單，選取 **Codex CLI** 開啟目前終端的自動核准。
3. 狀態變為 **ON** 表示已接上 Codex 輸出，支援的操作核准會自動送出單次同意 `y`。出現 **等待** 時，可從選單或工具提示查看原因。
4. 從同一個選單再次選取 **Codex CLI** 即可關閉。切換到其他終端時，開關顯示該終端的狀態。

也可以從命令選單執行 **Codex Auto-Accept: 切換目前終端的自動核准**，命令 ID 為 `codexAutoAccept.toggle`。

可以先執行 Codex 再開啟開關；擴充套件已觀察到、正在等待回答的核准也會處理。開關在同一終端的後續 Codex 工作階段中保留，工作階段之間顯示 **等待 Codex**；關閉終端或重新啟動 VS Code 後回到 OFF。

| 狀態 | 意義 |
| --- | --- |
| OFF | 自動核准已關閉 |
| 等待 Shell Integration | 開關已開啟，目前終端的 Shell Integration 尚未就緒。請等整合就緒後再執行 `codex` |
| 等待 Codex | 開關已開啟，等待可監看的 Codex 指令或 CMD 啟動器接上輸出 |
| ON | 正在監看 Codex，完整且支援的核准選單會自動接受 |

### 使用 CMD（Windows）

1. 在狀態列選單選取 **以 CMD 啟動 Codex**，或執行 `codexAutoAccept.startCmd`。
2. 擴充套件開啟專用 CMD 終端，直接執行 PATH 中的 `codex`，不另外詢問啟動參數。
3. 從狀態列選單選取 **Codex CLI** 開啟自動核准。這個終端同樣預設 OFF。

工作目錄優先使用目前編輯檔案所屬的工作區，其次為第一個工作區；沒有工作區時使用使用者目錄。專用終端在 Codex 結束時一併關閉，重新載入 VS Code 後不會復原。

按 Ctrl+C 時，CMD 若詢問是否終止批次工作（`Terminate batch job (Y/N)?`），仍需手動回答；也可以直接關閉終端。

此指令需要擴充套件執行於 Windows。它只監看由此指令啟動的 Codex；既有 CMD 終端、已經執行中的 Codex，以及 VS Code 外的 CMD 視窗不會被接管。要使用 `resume`、`fork` 或自訂啟動參數，請使用上方受支援的一般終端。

### 使用官方 Codex Chat（Windows x64）

Chat 功能使用目前 VS Code 視窗內的官方擴充套件 `openai.chatgpt` 及其內附 Codex。轉接器會核對本機執行檔與 App Server 握手，再依各筆請求的核准格式處理。官方擴充套件在同一個安裝目錄更新後，可沿用轉接器。新連線會從 **OFF** 開始。

1. 開啟受信任的本機資料夾。從狀態列選單選取 **Codex Chat · 未設定**（或 **需修復**），再重新載入 VS Code。也可執行 `codexAutoAccept.configureChat`。
2. 開啟官方 Codex 側邊欄。從狀態列選單選取 **Codex Chat · OFF**，或執行 `codexAutoAccept.toggleChat`。ON 表示目前視窗所開工作區的本機對話可自動送出單次同意。
3. 從同一個選單再次選取 **Codex Chat** 即可關閉。視窗重新載入、轉接器斷線或工作區變動時會關閉自動核准。
4. 要復原啟動方式，從狀態列選單選取 **還原 Codex Chat 設定**（`codexAutoAccept.restoreChat`），再重新載入 VS Code。

**找不到**時，選取 **Codex Chat** 可開啟 Extensions 並查看官方 Codex 的安裝或啟用狀態。**來源待確認**或**協定待確認**時，可在官方側邊欄處理核准。升級 Auto-Accept 後如顯示 **需修復**，請選取該項更新本機轉接器。

若 Auto-Accept 狀態列顯示 **版本不相容**，請更新至 `0.2.6` 以上。從該版本起，官方 Codex 版本號只用於顯示，相容性依 App Server 握手與核准請求格式判斷。

若升級後顯示 **設定衝突**，且 `chatgpt.cliExecutable` 指向 `local-codex.codex-auto-accept` 儲存目錄中的舊 `chat-launcher.exe`，請檢查同目錄是否有 `bridge.json`。若該檔案遺失，在 VS Code 使用者設定重設這筆 CLI 路徑，再執行 **設定 Codex Chat 自動核准** 並重新載入視窗。

設定指令會將本機轉接器裝到 VS Code 的擴充儲存目錄，寫入應用程式層的開發用設定 `chatgpt.cliExecutable`，並在 `settingsSync.ignoredSettings` 排除該鍵，以免同步本機檔案路徑。若該設定已有自訂的執行檔路徑，狀態會保留 OFF 並顯示衝突。解除安裝前可用還原指令恢復。若已移除擴充套件，可在 VS Code 使用者設定移除指向 `local-codex.codex-auto-accept` 的 `chatgpt.cliExecutable`，再重新載入。

Chat 自動核准適用於指令、檔案修改、網路、終端輸入，以及可明確辨識的本回合權限請求。一般提問、MCP 資料填寫表單、自動審查和指定本人確認的要求由官方 Codex 處理。視窗之外、遠端、WSL 對話與無法辨識的核准格式走官方流程。

開啟狀態列選單的 **管理 MCP 自動核准**，可查看 Codex 已設定的伺服器與 Chat 回報的可用工具。擴充套件啟用時會在受信任的本機工作區盤點設定，包括 Plugin 提供的 MCP。Chat 連線後可重新掃描或勾選合格的唯讀工具。工具盤點介面不可用時，其他可辨識的 Chat 核准仍可運作。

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

只有完整核准畫面明確顯示單次同意 `(y)`、拒絕選項及確認提示時才會動作。使用 `y` 快捷鍵，所以即使游標移到其他選項，也不會選取「之後不再詢問」。重繪同一個核准不會再次送出輸入。

指令、程式與 Git 操作使用相同的核准辨識。理由或指令內的 `needs your approval`、表單文字與反引號屬於操作內容，不會被當成一般提問。每個完成的重繪畫面都會處理，因此終端合併輸出時，已結束核准後的下一次相同操作也能接受。

一般選擇題、MCP 資料填寫表單、帳號登入、專案信任設定與未知提示保留手動回答。若你要手動處理某次操作核准，先關閉該終端的開關。

在受支援的一般終端中，可直接執行 `codex`、`codex.exe`、`codex.cmd`、`codex.ps1`、完整路徑、PowerShell 的 `&` 啟動方式，以及 `npx @openai/codex`，包含 `resume`、`fork`。非互動子命令、管線、複合 shell 指令及自訂包裝程式不啟用自動輸入。CMD 專用終端只啟動 PATH 中的 `codex`。

## 排除問題

開啟 **View → Output → Codex Auto-Accept** 查看 Audit Log，或將滑鼠移到狀態列查看目前原因。頻道使用 VS Code 原生 `LogOutputChannel`，每筆訊息是單行 JSON，外層由 VS Code 加上時間與日誌等級。請將頻道等級設為 **Info、Debug 或 Trace** 查看完整事件；Warning 或 Error 會省略一般操作紀錄。

日誌記錄擴充套件啟停、終端開關、Shell Integration 就緒、監看開始／結束、核准送出、未支援提示與錯誤。共用欄位為 `timestamp`（UTC ISO 8601）、`event` 與 `runId`；終端事件另有 `terminalId`、`terminalName`，工作階段事件另有 `sessionId`。識別碼可區分同名終端及連續執行；結束原因與當時取得的 `exitCode` 也會記錄。

`approval.sent` 表示已送出單次核准輸入，包含 `kind` 與 `content`，不代表操作已成功執行。`content` 保留確認當下可見的核准標題、理由、指令、檔案差異或其他操作內容，排除核准選單及歷史畫面；換行、引號及控制字元以 JSON 跳脫保存。內容不自動摘要或遮罩，CLI 省略或畫面未顯示的資訊不補推。

Chat 核准使用同一個 Output 頻道，`approval.sent` 另帶 `source: "chat"`、`threadId`、`turnId` 與 `requestId`。`content` 依 App Server 提供的操作欄位記錄理由、指令、檔案差異或請求的權限。MCP 工具核准記錄 `kind: "mcp"`，`content` 包含伺服器及工具名稱。

**Chat ON** 時，如果轉接器略過原生 MCP 請求，查看 `source: "chat"`、`kind: "mcp"` 的 `approval.skipped`。`reason` 和 `reasonCode` 會指出原因，`mcpTool` 會在可驗證此視窗工作區及工具名稱時提供完整的 `伺服器/工具`。若原因是 `tool_not_allowlisted`，可從 **管理 MCP 自動核准** 選取工具，或在使用者設定中使用實測紀錄中的 `mcpTool` 值，再重新開啟 Chat 自動核准。

日誌檔案由 VS Code 保存及清理。可在命令選單執行 **Developer: Open Logs Folder**，於目前或過去工作階段的 `window*/exthost` 下尋找 `Codex Auto-Accept.log`（檔名前可能有編號）。重新開啟 VS Code 後，Output 顯示新的工作階段；舊紀錄從日誌資料夾查看，保存期限依 VS Code 原生清理規則。同一提示重繪不會重複記錄核准或相同診斷；一般重繪途中短暫不完整的畫面會等穩定後才記錄。

- **等待 Shell Integration** 時，將滑鼠移到終端分頁查看整合狀態。確認目前資料夾已啟用 `terminal.integrated.shellIntegration.enabled`，再建立受支援的終端。
- **Windows 開啟資料夾後持續等待 Shell Integration** 時，在工作區與使用者設定比對 `terminal.integrated.defaultProfile.windows` 和 `terminal.integrated.profiles.windows`。即使自動注入已啟用，`-NoProfile` 等自訂啟動參數仍可能使 VS Code 略過注入。按通知中的 **選擇終端設定檔**，或從終端下拉選單選擇標準的 PowerShell 7（`pwsh.exe`）。新終端的整合就緒後，重新執行 `codex`，再開啟該終端的自動核准。
- **CMD 找不到 Codex 或啟動失敗：**確認 `codex` 已加入擴充套件所在 Windows 環境的 PATH，重新開啟 VS Code 後再執行 CMD 專用指令。啟動失敗時會顯示原因，該工作階段不會自動送出輸入。
- **CMD 啟動逾時：**啟動器在 15 秒內未接上 Codex 輸出時會顯示原因並關閉自動核准。可繼續手動操作，或關閉終端後重新執行 CMD 專用指令。
- **VS Code 1.93 的快速相同核准：**舊版終端可能合併兩次核准之間的過場畫面。無法確認前次已結束時，下一次相同操作會保留手動回答。
- **找不到目前的 Codex 指令：**擴充套件無法接管在它啟動前就已執行的指令；請重新執行 `codex`。
- **等待 Codex 或監看中斷：**開關仍已開啟，但尚未接上輸出或原工作階段已被其他指令取代。查看工具提示，結束目前工作階段後重新執行 `codex`；CMD 請重新執行專用啟動指令。
- **未知格式或快捷鍵：**目前支援英文核准介面與預設 `y` 快捷鍵；保留手動回答。
- **選項未完整顯示：**若終端太小，Codex 可能裁掉拒絕選項。放大終端以顯示完整核准選單，或手動核准。
- **輸出讀取或送出失敗：**該終端會自動切換 OFF。修正問題、重新執行 Codex 後再開啟。
- **終端 WASM 載入或執行失敗**時，該終端會切換 OFF，可手動處理核准。從 Audit Log 查看原因，並重新安裝完整的 VSIX 或重新建置開發版本。

## 開發與測試

開發需要 Node.js 22 以上、rustup 與 PATH 上的 `wasm-bindgen` CLI `0.2.130`。`rust-toolchain.toml` 指定 Rust `1.100.1` 與 `wasm32-unknown-unknown`，Cargo 依 `Cargo.lock` 建置。可下載預編譯的 CLI，或在 Rust 的原生建置工具就緒後執行 `cargo install wasm-bindgen-cli --version 0.2.130 --locked`。 [rustup 安裝](https://rustup.rs/) · [wasm-bindgen 0.2.130 下載](https://github.com/wasm-bindgen/wasm-bindgen/releases/tag/0.2.130)

```powershell
npm ci --ignore-scripts
npm test
npm run package
npm run verify:package
```

`npm test` 使用 Node 內建測試器。F5 會建置 WASM 並啟動擴充套件開發宿主。`npm run watch` 會先建置 WASM，再持續編譯 TypeScript。修改 Rust 後可執行 `npm run build:wasm` 並重新載入開發宿主。VSIX 內含 WASM 核心、Node.js 載入程式與授權聲明。

Windows x64 的建置會使用系統內附的 .NET Framework C# 編譯器建立 Chat 啟動器。可執行 `npm run test:chat-integration`，在隔離的 VS Code 和 Codex 資料目錄以本機 Responses 測試服務驗證官方側邊欄。預設會尋找本機 VS Code 已登錄的官方擴充套件。可用 `CODEX_AUTO_ACCEPT_VSCODE` 和 `CODEX_AUTO_ACCEPT_CODEX_IDE` 分別指定 VS Code 執行檔和要測試的官方擴充目錄。

終端整合測試使用本機已安裝的 VS Code，並在系統暫存目錄建立獨立的使用者資料、工作區與擴充套件目錄。在 Windows 上執行 CMD 與 PowerShell 驗證的方式如下。

```powershell
$env:CODEX_AUTO_ACCEPT_PWSH = (Get-Command pwsh).Source
npm run test:integration
```

若 PowerShell 尚未加入 PATH，將 `CODEX_AUTO_ACCEPT_PWSH` 設為 `pwsh.exe` 的完整路徑。`CODEX_AUTO_ACCEPT_VSCODE` 可指定 VS Code 執行檔，Windows 預設使用使用者的安裝路徑。其他平台請指定本機 VS Code 執行檔的完整路徑。

`CODEX_AUTO_ACCEPT_SUITE` 預設為 `all`，也可設為 `cmd` 或 `powershell` 單獨執行對應整合測試。CMD 測試會產生模擬 CLI，驗證專用啟動指令及含中文、空白與特殊字元的路徑。

可另外設定 `CODEX_AUTO_ACCEPT_LIVE_CLI` 為已登入的 `codex.exe` 完整路徑，執行實際 CLI 核准測試。此測試會使用 Codex 額度，並在當次測試的隔離工作區建立 `codex-live-smoke.txt`。

終端及 Chat 測試結束後會回收暫存目錄。每組最近一次成功與失敗的結果、主機輸出及原生 Audit Log 保留在 `.cache/integration/runs/` 下，執行時會印出該次結果的路徑。

## 來源與授權

改編自 [varfmx/claude-code-auto-accept](https://github.com/varfmx/claude-code-auto-accept)，原作者為 Fernando Valderrábano。原始 MIT 授權與著作權聲明保留於 [LICENSE](LICENSE)，來源紀錄見 [UPSTREAM.md](UPSTREAM.md)。

核准格式參考 [官方 Codex 原始碼](https://github.com/openai/codex/blob/main/codex-rs/tui/src/bottom_pane/approval_overlay.rs)。套件使用本地 publisher `local-codex`，供本機安裝。
