# Codex Auto-Accept

在 VS Code 終端與官方 Codex Chat 自動核准指令執行、檔案修改、網路存取和終端輸入。**兩者預設關閉**，請只在信任的工作階段開啟。一般操作逐次核准，額外權限可能持續到本回合結束。一般提問、MCP 工具核准、表單與無法辨識的提示仍需手動處理。

## 安裝與使用

使用 VS Code 1.93 以上，在擴充套件頁面選擇 **… → Install from VSIX…**，開啟本機建置或從 [GitHub Releases](https://github.com/dennis8499/Auto-Accept/releases/latest) 下載的 VSIX。點擊右下角 **Codex Auto-Accept** 開啟控制選單（`codexAutoAccept.openMenu`）。

### 終端

安裝並登入 Codex CLI。開啟支援 [Shell Integration](https://code.visualstudio.com/docs/terminal/shell-integration) 的新終端（如 PowerShell 7 或 Git Bash），執行 `codex`，在選單點選 **Codex CLI**（`codexAutoAccept.toggle`）。Windows CMD 請先選 **以 CMD 啟動 Codex**（`codexAutoAccept.startCmd`），再開啟該終端的開關。

- **等待 Shell Integration** 時，確認終端整合已啟用。**等待 Codex** 時，請在整合就緒後重新執行 `codex`。
- **ON** 時，完整的英文核准選單會收到單次同意 `y`。開啟時也會處理已偵測到的待答核准。開關延續至同一終端的後續工作階段，關閉終端或重啟 VS Code 即重設。

### Codex Chat（Windows x64）

需要官方 Codex 擴充套件（`openai.chatgpt`）、.NET Framework 4.7.2 以上和受信任的本機工作區。只處理工作目錄位於該工作區內的本機回合。

1. 選擇 **Codex Chat · 未設定**（`codexAutoAccept.configureChat`）並重新載入視窗。設定會將 `chatgpt.cliExecutable` 指向本機轉接器，並將此鍵排除於 Settings Sync 之外。
2. 開啟官方側邊欄，從選單切換此視窗的 Chat 開關（`codexAutoAccept.toggleChat`）。重新載入、斷線或變更工作區後會回到 OFF。
3. 無法啟動時，用 `codexAutoAccept.recoverChat` 修復或還原。**解除安裝前**請用 `codexAutoAccept.restoreChat` 還原設定並重新載入。若已移除擴充套件，請確認 `chatgpt.cliExecutable` 仍指向本套件的轉接器後再重設該鍵。

在 **檢視 → 輸出 → Codex Auto-Accept** 查看核准與略過紀錄。日誌可能包含未遮罩的指令、路徑與檔案差異，分享前請檢查內容。

## 建置與測試

需要 Node.js 22 以上、.NET SDK 和 .NET Framework 4.7.2 參考組件（可透過 NuGet 還原）。以下指令會編譯、執行核心測試，並在 `out` 產生及驗證安裝檔。

```powershell
npm ci --ignore-scripts
npm test
npm run package -- --out out/codex-auto-accept.vsix
npm run verify:package -- out/codex-auto-accept.vsix
```

## 來源與授權

改編自 Fernando Valderrábano 的 [claude-code-auto-accept](https://github.com/varfmx/claude-code-auto-accept)（原始入口 `6aa1f387417f42be87aa9c3f4e6d3f9508f0d4e6`），保留 [MIT 授權與著作權聲明](LICENSE)。本機發布者為 `local-codex`。

英文核准格式參考 [OpenAI Codex](https://github.com/openai/codex/blob/7eed30ad1beaebc20b7d848ce9ee887525a379b0/codex-rs/tui/src/bottom_pane/approval_overlay.rs)。Unicode 16.0 資料來源及授權見 [UNICODE-NOTICES.txt](resources/UNICODE-NOTICES.txt)。
