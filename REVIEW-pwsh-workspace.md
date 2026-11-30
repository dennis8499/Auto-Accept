# 工作區 PowerShell 7 恢復方案交付審查

**PASS。** 修訂 1 的必要需求 1/1、任務 2/2、驗收 1/1 均通過。一輪獨立履約審查與缺陷審查確認，阻擋項目為 0，非阻擋項目為 1。 [核准計畫](PLAN-pwsh-workspace.md) · [本輪驗收結果](.cache/pwsh-workspace-ac05-pUgdYH/results.json)

## 核准基準與審查範圍

- Git 分支為 `main`，基準及 HEAD 均為 `950f4d56a614bf2e0eed2916763eca77ad56f9b7`。範圍是修訂 1 的工作區設定、隔離驗收腳本與兩版驗收證據。
- 以現有 v2 候選套件重跑。VSIX SHA-256 為 `50948f8851a7ec2d57a06fbada6642c6597f823c9c89f47c9ae64e385abbac15`，產品差異 SHA-256 為 `7ccebeef1d342e8176e2307bb19944cc328d17b332ec9b968093293cb817814b`，均與前案紀錄相符。兩版隔離環境載入的 manifest 和六個編譯模組均與 VSIX 逐位元相符。 [候選套件](.cache/release/pwsh-recovery-v2/codex-auto-accept-0.1.4.vsix) · [前案基準](REVIEW-v2.md)
- 核准計畫 SHA-256 為 `294212f851b4419c283f215073d397301c0e86133fa8467866e1130bbb88ab1f`，驗收腳本為 `42a665a879c5d77d4a6668564faaee3112c390adc7e4871de68f8d133e963964`。可用技能沒有 `$review-agent`，由第二位獨立審查者依 `delivery-review` 的缺陷規則審查。 [驗收腳本](.cache/verify-pwsh-workspace.cjs)

## 需求與計畫完成度

| 項目 | 結果 | 驗證證據 |
| --- | --- | --- |
| `REQ-01` | PASS | VS Code 1.93.0 與 1.148.0 均從空白視窗開啟自建受信任資料夾，並從工作區預設終端偵測到 Codex 測試工作階段。 [本輪驗收結果](.cache/pwsh-workspace-ac05-pUgdYH/results.json) |
| `TASK-07` | PASS | 已交付先設 Info、選 PowerShell 7、保持 OFF 並確認同一終端兩筆事件的步驟。既有 v2 原生驗收也確認，經設定檔選擇器建立的替換終端在手動開啟自動核准前已偵測到工作階段。 [操作步驟](PLAN-pwsh-workspace.md) · [原生選擇器驗收](.cache/pwsh-recovery-v2-Zj1SY3/results.json) |
| `TASK-08` | PASS | 實際設定保留既有 `-NoProfile` 項，新增 `source: "PowerShell"`、`-NoLogo` 的設定檔並設為工作區預設。兩版實際啟動參數皆為 `-NoLogo`，PowerShell 版本皆為 7.7.0。 [1.93.0 工作區設定](.cache/pwsh-workspace-ac05-pUgdYH/1.93.0/source/fixture-folder/.vscode/settings.json) · [1.148.0 工作區設定](.cache/pwsh-workspace-ac05-pUgdYH/1.148.0/source/fixture-folder/.vscode/settings.json) |
| `AC-05` | PASS | 兩版的 Workspace Trust 都啟用，隔離信任記錄均只包含自建資料夾。透過終端 `+` 對應的 `workbench.action.terminal.new` 建立預設終端。原生日誌依序寫入 Info 的 `extension.started`、`shellIntegration.ready` 與 `session.started`。最後兩筆共用 `runId` 和 `terminalId`。兩版均產生測試標記檔，自動核准為 `OFF`，核准輸入均為 0。 [1.93.0 原生日誌](<.cache/pwsh-workspace-ac05-pUgdYH/1.93.0/source/user-data/logs/20261130T222124/window1/exthost/local-codex.codex-auto-accept/Codex Auto-Accept.log>) · [1.148.0 原生日誌](<.cache/pwsh-workspace-ac05-pUgdYH/1.148.0/source/user-data/logs/20261130T222125/window1/exthost/local-codex.codex-auto-accept/Codex Auto-Accept.log>) |

## 發現與處理

| ID | 等級與關聯 | 首次及最近輪次 | 狀態 | 根因、影響與處理 |
| --- | --- | --- | --- | --- |
| `CR-002` | P3 · `TASK-08`、`AC-05` | 第 1 輪 | DEFERRED，非阻擋 | 驗收腳本讀取視窗層級設定時傳入 `folder.uri`，兩版擴充宿主各多 4 則設定範圍警告。實際工作區設定、終端參數、測試標記與原生日誌皆已核對，AC-05 通過。最小修正是省略讀取設定時的 `folder.uri`。 [驗收腳本](.cache/verify-pwsh-workspace.cjs) · [1.93.0 擴充宿主日誌](.cache/pwsh-workspace-ac05-pUgdYH/1.93.0/source/user-data/logs/20261130T222124/window1/exthost/exthost.log) · [1.148.0 擴充宿主日誌](.cache/pwsh-workspace-ac05-pUgdYH/1.148.0/source/user-data/logs/20261130T222125/window1/exthost/exthost.log) |

計畫審查的 `PC-001`、`PC-002` 均已落實。兩版在建立終端前使用 Info 日誌，並在受信任的隔離資料夾執行。履約審查新增缺陷為 0。

## 驗證命令與結果

| 命令或檢查 | 實際結果 |
| --- | --- |
| `node --check .cache/verify-pwsh-workspace.cjs` | 退出碼 0 |
| `node .cache/verify-pwsh-workspace.cjs <1.93.0 Code.exe> <1.148.0 Code.exe>` | 退出碼 0，2/2 通過。兩版均以 `source` 解析 PowerShell 7。 [重跑報告](.cache/pwsh-workspace-ac05-pUgdYH/results.json) |
| `git diff --check 950f4d56a614bf2e0eed2916763eca77ad56f9b7` | 退出碼 0 |
| v2 產品建置、單元與整合測試 | 沿用相同產品候選的前案證據，單元 146 項、兩版整合各 48 項通過。 [前案測試結果](REVIEW-v2.md) |

兩版均成功使用自動偵測，完整路徑備援的觸發條件未出現。本案驗收使用 Codex 測試程式。前案原資料夾 `AC-03`／`TASK-06` 仍缺現場證據。 [原資料夾驗收](REVIEW-v2.md)
