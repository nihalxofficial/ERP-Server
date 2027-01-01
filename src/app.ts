import express from "express";
import cors from "cors";
import helmet from "helmet";
import errorHandler from "./middlewares/errorHandler";
import routes from "./routes";

const app = express();

app.set("trust proxy", 1);
app.use(helmet());

app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  }),
);

const jsonDefaultParser = express.json({
  limit: "1mb",
  verify: (req, _res, buf) => {
    (req as express.Request & { rawBody?: string }).rawBody =
      buf.toString("utf8");
  },
});

app.use((req, res, next) => {
  // Large restore-file payloads are parsed ONLY after auth + admin check.
  if (req.method === "POST" && req.path === "/api/backups/restore-file") {
    next();
    return;
  }
  jsonDefaultParser(req, res, next);
});
app.use(express.urlencoded({ limit: "1mb", extended: true }));

app.get("/", (_req, res) => {
  res.json({ success: true, message: "ERP Server is running" });
});

app.use("/api", routes);
app.use(errorHandler);

export default app;
