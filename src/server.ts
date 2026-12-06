import "dotenv/config";
import app from "./app";
import { runScheduledBackupIfDue } from "./modules/backups/backups.service";

const port = Number(process.env.PORT) || 5000;

app.listen(port, () => {
  console.log(`ERP server listening on http://localhost:${port}`);

  // Lightweight hourly check for daily/weekly scheduled backups (Localhost / ExonHost).
  const timer = setInterval(() => {
    runScheduledBackupIfDue().catch((err) => {
      console.error("Scheduled backup check failed:", err);
    });
  }, 60 * 60 * 1000);
  timer.unref();
});
