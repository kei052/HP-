履修ガチ勢 — Neon（PostgreSQL）対応パッチ

これは既にGitHubへアップロードした「履修ガチ勢」のバックエンド差分です。
ファイルは２つだけ。画面のHTML/CSS/JSは変更しません。

【GitHubで差し替える場所】
1. リポジトリ rishu-gachizei の backend/app_server.py を開き、右上の鉛筆(Edit)で
   このZIP内の backend/app_server.py の全文に置き換え、Commit changes。
2. 同じく backend/requirements.txt を開き、このZIP内の内容に置き換えて Commit changes。
   またはローカルで2ファイルを上書きして、Gitでコミットしてください。

【動作】
DATABASE_URL が存在する場合、NeonのPostgreSQLにユーザーと時間割・診断等の状態を保存。
未設定の場合、これまでどおりローカルのSQLiteを使用。
Neonにまだテーブルがない場合は初回起動時に自動作成。

【Renderの設定例（GitHubのファイルには絶対に追加しない）】
Language: Python
Region: Singapore
Build Command: pip install -r backend/requirements.txt
Start Command: python backend/app_server.py
Instance Type: Free（検証用）
Environment Variables:
  DATABASE_URL = NeonのConnect画面でコピーしたConnection string（全文）
  GOOGLE_CLIENT_ID = Google Cloudで発行されたWebアプリのクライアントID
  PUBLIC_ORIGIN = https://＜Renderで発行されたドメイン＞
  HOST = 0.0.0.0
Renderの PORT はサービスが渡す値をそのまま使用。

【セキュリティと制限】
NeonのConnection stringにはDBパスワードが含まれます。
GitHub、コード、チャット、スクリーンショットに貼らないでください。
必ずRenderのEnvironmentにのみ保存。
GitHubをPrivateにしても、Renderで公開したURLは誰でもアクセスできます。
大学アカウントによるログイン制限は実装済みですが、全学生の公開運用前に
権限・バックアップ・負荷・プライバシーの確認が必要です。
SQLiteの履修履歴はNeonに自動移行されません。必要に応じて別途移行してください。
Render Freeは休止・容量などの制限があり、1000人の本番利用を保証しません。

【テスト状況】
Pythonの構文テストとSQLite後方互換テストは確認します。
Neonへの実接続にはあなたのDB接続URLが必要なので、こちらでは実接続テストしていません。
