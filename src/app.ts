import express from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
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

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: (req) => req.path === "/health",
  message: {
    success: false,
    message: "Too many requests, please try again later.",
  },
});

app.use("/api", apiLimiter);

app.use(
  express.json({
    limit: "500mb",
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: string }).rawBody =
        buf.toString("utf8");
    },
  }),
);
app.use(express.urlencoded({ limit: "500mb", extended: true }));

app.get("/", (_req, res) => {
  res.json({ success: true, message: "ERP Server is running" });
});

app.use("/api", routes);
app.use(errorHandler);

export default app;
